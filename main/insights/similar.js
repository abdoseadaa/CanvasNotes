'use strict';

// Finds notes that say the same thing, and notes that talk about the same
// thing (which might disagree). Plain functions with no app state, no AI and
// no network; main/features/insights.js feeds them.
//
// A note here is { key, text, context, type, style, board, heading }.

// Scripts written without spaces are compared character by character.
const JOINED = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}';
const TOKEN = new RegExp(`[${JOINED}]|(?:(?![${JOINED}])[\\p{L}\\p{N}\\p{M}])+`, 'gu');
const MAX_CHARS = 4000; // compared per note
const STOP = new Set(('a an and are as at be been but by can do for from had has have he her his i if in into is it its just me my no '
  + 'not of on or our she so some than that the their them then there they this to up us was we were what when which who will with '
  + 'would you your').split(' '));

const tokensOf = (s) => String(s || '').slice(0, MAX_CHARS).normalize('NFKC').toLowerCase().match(TOKEN) || [];
const tick = () => new Promise((r) => { setImmediate(r); });

/** Enough words to be worth comparing (so "To do" twice is not a duplicate). */
function comparable(tokens, norm, style) {
  if (style === 'h1' || style === 'h2') return tokens.length >= 5;
  return tokens.length >= 3 && norm.length >= 12;
}

function prepare(notes) {
  const out = [];
  for (const n of notes) {
    const tokens = tokensOf(n.text);
    const norm = tokens.join(' ');
    if (comparable(tokens, norm, n.style)) out.push({ note: n, tokens, norm });
  }
  return out;
}

/** Set of 3-character pieces of a normalized note. */
function trigrams(p) {
  if (!p.tri) {
    p.tri = new Set();
    const s = ` ${p.norm} `;
    for (let i = 0; i + 3 <= s.length; i++) p.tri.add(s.slice(i, i + 3));
  }
  return p.tri;
}

function jaccard(a, b) {
  const [s, l] = a.size < b.size ? [a, b] : [b, a];
  let same = 0;
  for (const x of s) if (l.has(x)) same++;
  return same / (a.size + b.size - same || 1);
}

const NEAR = 0.7;

/**
 * Groups of notes with the same words, and pairs with almost the same words.
 * Compares only notes that share an uncommon pair of words, so the work grows
 * with the number of similar notes, not with the square of all notes.
 */
async function findDuplicates(prepared, { maxGroups = 200, maxPairs = 200 } = {}) {
  const byNorm = new Map();
  for (const p of prepared) {
    const list = byNorm.get(p.norm);
    if (list) list.push(p); else byNorm.set(p.norm, [p]);
  }
  const exact = [...byNorm.values()].filter((l) => l.length > 1);
  const reps = [...byNorm.values()].map((l) => l[0]);

  const post = new Map(); // word pair -> indexes in reps
  for (let i = 0; i < reps.length; i++) {
    const t = reps[i].tokens;
    const seen = new Set();
    for (let k = 0; k + 1 < t.length; k++) seen.add(`${t[k]} ${t[k + 1]}`);
    reps[i].pairs = seen;
    for (const s of seen) { const l = post.get(s); if (l) l.push(i); else post.set(s, [i]); }
  }
  const near = [];
  for (let i = 0; i < reps.length; i++) {
    if (i % 250 === 249) await tick();
    const a = reps[i];
    const shared = new Map();
    for (const s of a.pairs) {
      const l = post.get(s);
      if (l.length < 2 || l.length > 80) continue;
      for (const j of l) if (j > i) shared.set(j, (shared.get(j) || 0) + 1);
    }
    const cand = [...shared].sort((x, y) => y[1] - x[1]).slice(0, 25);
    for (const [j] of cand) {
      const b = reps[j];
      const ratio = a.norm.length / b.norm.length;
      if (ratio < NEAR || ratio > 1 / NEAR) continue;
      const score = jaccard(trigrams(a), trigrams(b));
      if (score >= NEAR) near.push({ a: a.note, b: b.note, score });
    }
  }
  near.sort((x, y) => y.score - x.score);
  return {
    exact: exact.slice(0, maxGroups).map((l) => l.map((p) => p.note)),
    near: near.slice(0, maxPairs),
    more: Math.max(0, exact.length - maxGroups) + Math.max(0, near.length - maxPairs),
  };
}

// ---------- notes about the same thing ----------

/** Weekday and month names, in English and the user's language. */
function dateWords(locale) {
  const out = new Set();
  for (const loc of ['en', locale]) {
    for (const style of ['long', 'short']) {
      try {
        const wd = new Intl.DateTimeFormat(loc, { weekday: style, timeZone: 'UTC' });
        const mo = new Intl.DateTimeFormat(loc, { month: style, timeZone: 'UTC' });
        for (let i = 0; i < 7; i++) tokensOf(wd.format(Date.UTC(2024, 0, 1 + i))).forEach((t) => out.add(t));
        for (let i = 0; i < 12; i++) tokensOf(mo.format(Date.UTC(2024, i, 1))).forEach((t) => out.add(t));
      } catch { /* unknown locale */ }
    }
  }
  ['today', 'tomorrow', 'yes', 'no', 'not', 'never', 'cancelled', 'canceled'].forEach((t) => out.add(t));
  return out;
}

const sameSet = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));

/**
 * Pairs of notes that seem to be about the same thing, best first, for AI to
 * check whether they disagree. Notes that differ in a number or date come first.
 */
async function conflictCandidates(prepared, { max = 40, locale = 'en', skip = () => false } = {}) {
  const facts = dateWords(locale);
  const seenNorm = new Set();
  const docs = [];
  for (const p of prepared) {
    if (seenNorm.has(p.norm)) continue; // copies agree with each other
    seenNorm.add(p.norm);
    const w = new Map();
    for (const t of p.tokens.slice(0, 500)) if (!STOP.has(t)) w.set(t, 1);
    for (const t of tokensOf(p.note.context)) if (!STOP.has(t) && !w.has(t)) w.set(t, 0.5);
    docs.push({ note: p.note, w, own: new Set(p.tokens), facts: new Set(p.tokens.filter((t) => /\p{N}/u.test(t) || facts.has(t))) });
  }
  const df = new Map();
  for (const d of docs) for (const t of d.w.keys()) df.set(t, (df.get(t) || 0) + 1);
  const cap = Math.max(20, Math.min(120, Math.round(docs.length * 0.05)));
  const post = new Map(); // word -> [index, weight, is in the note itself, ...]
  docs.forEach((d, i) => {
    let n = 0;
    for (const [t, v] of d.w) { const x = v * Math.log(1 + docs.length / df.get(t)); d.w.set(t, x); n += x * x; }
    d.norm = Math.sqrt(n) || 1;
    for (const [t, x] of d.w) {
      if (df.get(t) < 2 || df.get(t) > cap) continue;
      let l = post.get(t);
      if (!l) post.set(t, l = []);
      l.push(i, x, d.own.has(t) ? 1 : 0);
    }
  });
  const out = [];
  const dot = new Float64Array(docs.length);
  const shared = new Uint16Array(docs.length); // words in both notes themselves
  for (let i = 0; i < docs.length; i++) {
    if (i % 250 === 249) await tick();
    const a = docs[i];
    const hits = [];
    for (const [t, x] of a.w) {
      const l = post.get(t);
      if (!l) continue;
      const mine = a.own.has(t);
      for (let k = l.length - 3; k >= 0 && l[k] > i; k -= 3) {
        const j = l[k];
        if (!dot[j]) hits.push(j);
        dot[j] += x * l[k + 1];
        if (mine && l[k + 2]) shared[j]++;
      }
    }
    const best = [];
    for (const j of hits) {
      const b = docs[j];
      const cos = dot[j] / (a.norm * b.norm);
      const n = shared[j];
      dot[j] = 0;
      shared[j] = 0;
      if (cos < 0.15 || !n) continue;
      let score = cos;
      if (a.facts.size && b.facts.size) score *= sameSet(a.facts, b.facts) ? 0.8 : 1.6;
      if (a.note.board === b.note.board && a.note.heading === b.note.heading) score *= 0.75; // lines of one list
      best.push({ a: a.note, b: b.note, score });
    }
    best.sort((x, y) => y.score - x.score);
    out.push(...best.slice(0, 8));
  }
  return out.filter((c) => !skip(c.a, c.b)).sort((x, y) => y.score - x.score).slice(0, max);
}

module.exports = { tokensOf, prepare, findDuplicates, conflictCandidates };
