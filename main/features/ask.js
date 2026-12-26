'use strict';

// Ask my notes, and Ask past you. The search index (search.js) finds the notes
// that match a question; only those excerpts go to the AI provider, and the
// answer may cite nothing else. Locked boards are never read.
//
// Channel:
//   x:ask:ask ({ mode, question, board, before, history })
//     mode     'notes' | 'past'
//     board    a board id to look in, or null for all boards
//     before   'YYYY-MM-DD': only notes from before that day ('past' only)
//     history  [{ q, a }] earlier turns, oldest first
//   -> { ok, found, blocks: [{ kind, text, sources: [n] }], sources: [{ n, board, title, item, type, text, date, dateIs }], read, of }
//   or { ok: false, error, code }

const { ipcMain } = require('electron');
const path = require('path');
const { shared: search } = require('./search');
const { isDay, dayOf } = require('../lib/notes');
const { readForeign } = require('../lib/shared-boards');

const MAX_EXCERPTS = 30;
const MAX_CHARS = 32000;
const CHUNK = 900; // neighbouring lines are read together up to this length
const LONG = 1200; // longer items are split

const fail = (message, code = 'error') => Object.assign(new Error(message), { code });

// ---------- excerpts ----------

const chunkCache = new WeakMap(); // index record -> chunks

/** Cuts long text into pieces, at line or sentence ends where possible. */
function pieces(text) {
  const out = [];
  let rest = text;
  while (rest.length > LONG) {
    const head = rest.slice(0, LONG);
    let cut = Math.max(head.lastIndexOf('\n'), head.lastIndexOf('. '), head.lastIndexOf('? '), head.lastIndexOf('。'));
    if (cut < LONG * 0.4) cut = head.lastIndexOf(' ');
    if (cut < LONG * 0.4) cut = LONG - 1;
    out.push(rest.slice(0, cut + 1));
    rest = rest.slice(cut + 1);
  }
  if (rest.trim()) out.push(rest);
  return out;
}

/**
 * A board as excerpts: { rec, order, section, parts: [{ id, type, text, whole }], text, n, at }.
 * On a page, neighbouring lines under one heading go together, since a lone
 * bullet says little. On a canvas every card stands alone.
 */
function chunksOf(rec) {
  const known = chunkCache.get(rec);
  if (known) return known;
  const out = [];
  let h1 = '';
  let h2 = '';
  let cur = null;
  const flush = () => { if (cur) out.push(cur); cur = null; };
  const section = () => [h1, h2].filter(Boolean).join(' › ').slice(0, 160);
  const add = (e, text, whole) => {
    if (!cur) cur = { rec, order: out.length, section: section(), parts: [], text: '', at: 0 };
    cur.parts.push({ id: e.id, type: e.type, style: e.style, text, whole });
    cur.text += `${cur.text ? '\n' : ''}${text}`;
    cur.at = Math.max(cur.at, e.at || 0);
  };
  for (const e of rec.entries) {
    const page = rec.mode === 'tidy' && e.type === 'text';
    const heading = page && (e.style === 'h1' || e.style === 'h2');
    if (heading) {
      flush();
      if (e.style === 'h1') { h1 = e.text.trim(); h2 = ''; } else h2 = e.text.trim();
    }
    if (!page) flush();
    if (e.text.length > LONG) {
      flush();
      for (const p of pieces(e.text)) { add(e, p, false); flush(); }
      continue;
    }
    if (cur && cur.text.length + e.text.length > CHUNK) flush();
    add(e, e.text, true);
    if (!page) flush();
  }
  flush();
  for (const c of out) { c.n = search.normQ(c.text); c.sectionN = search.normQ(c.section); }
  chunkCache.set(rec, out);
  return out;
}

let foreign = new Map(); // board id -> true when it's someone else's
/** The day a daily note is for. A board of someone else never counts as one. */
const dailyOf = (rec) => (rec.daily && !foreign.get(rec.id) ? rec.daily : null);

/** The day an excerpt is from and what that is based on. */
function dateOf(c) {
  const { rec } = c;
  if (dailyOf(rec)) return { day: rec.daily, is: 'daily' };
  if (c.at) return { day: dayOf(c.at), is: 'item' };
  return { day: rec.updatedAt ? dayOf(rec.updatedAt) : '', is: 'edited' };
}

/**
 * Keeps an excerpt from before `before`. Notes carry no time of their own, so
 * a board that was made before the day but edited since is kept with a mark:
 * nobody can tell which lines are the old ones.
 */
function datedBefore(c, before) {
  const d = dateOf(c);
  if (d.day && d.day < before) return { ...c, date: d };
  if (d.is === 'edited' && c.rec.createdAt) {
    const made = dayOf(c.rec.createdAt);
    if (made < before) return { ...c, date: { day: made, is: 'created' } };
  }
  return null;
}

// ---------- matching ----------

// Common words that say nothing about the topic, including question words.
const STOP = new Set((
  'a an the and or but if of in on at to for from by with about into over is are was were be been being am do does did done have has had having can could '
  + 'should would will shall may might must i me my mine we us our you your he she it its they them their this that these those there here what which who '
  + 'whom whose when where why how much many any some all no not so than then too very just also as up out own notes note board boards write wrote written '
  + 'say said says tell find show know remember think thought '
  + 'der die das den dem des ein eine einen einem einer und oder aber wenn von im in am an auf zu zum zur mit über ist sind war waren sein haben hat hatte '
  + 'ich mich mir mein meine wir uns unser du dein er sie es ihr was welche welcher welches wer wen wem wann wo warum wieso wie viel viele nicht kein keine '
  + 'le la les un une des du de et ou mais si dans sur au aux pour par avec est sont était être avoir a ai avait je moi mon ma mes nous notre vous votre il '
  + 'elle ils ce cette ces que quel quelle quels quelles qui quand où pourquoi comment combien ne pas '
  + 'el los las uno una unos unas del y o pero en con por para es son era fue ser estar tener tiene yo mi mis nosotros tu su sus lo esto esta este qué que '
  + 'cuál cual quién quien cuándo cuando dónde donde cómo como cuánto cuanto no '
  + 'il gli uno della dello dei e ma nel nella che chi quando dove perché come quanto non sono '
  + 'o os as um uma do da dos das em no na com qual quem onde porque não '
  + 'ما ماذا من متى اين أين كيف كم لماذا هل في على عن الى إلى مع هذا هذه ذلك التي الذي كان كانت انا أنا هو هي و او أو لا'
).split(/\s+/).map((w) => search.normQ(w)));

const LATIN = /^[a-z0-9]+$/;
const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });

/** Rough word stem, so "meetings" finds "meeting" and "decided" finds "deciding". */
function stem(w) {
  if (LATIN.test(w)) {
    if (w.length < 5 || /\d/.test(w)) return w;
    const s = w.replace(/(?:ings?|ies|ied|ed|es|en|s|y|e)$/, '');
    if (s.length < 4) return w.replace(/s$/, '');
    return s.length > 4 && s[s.length - 1] === s[s.length - 2] && /[bdgmnprt]$/.test(s) ? s.slice(0, -1) : s;
  }
  // Arabic: the article and joined prefixes.
  const ar = w.replace(/^(?:وال|بال|كال|فال|لل|ال)/, '');
  return ar.length >= 3 ? ar : w;
}

function termsOf(text) {
  const out = new Set();
  for (const s of segmenter.segment(search.normQ(String(text || '')))) {
    if (!s.isWordLike) continue;
    const w = s.segment.replace(/['’].*$/, '');
    if (!w || STOP.has(w) || (LATIN.test(w) && w.length < 2)) continue;
    out.add(stem(w));
  }
  return [...out].slice(0, 40);
}

/** How strongly `t` occurs in normalized text: word starts count fully, inside a word less. */
function hits(n, t) {
  let sum = 0;
  const latin = LATIN.test(t);
  for (let at = n.indexOf(t), k = 0; at >= 0 && k < 8; at = n.indexOf(t, at + t.length), k++) {
    const starts = at === 0 || !/[\p{L}\p{N}]/u.test(n[at - 1]);
    if (starts) sum += t.length < 3 && /[\p{L}\p{N}]/u.test(n[at + t.length] || ' ') && latin ? 0 : 1;
    else if (!latin) sum += 0.8;
    else if (t.length >= 5) sum += 0.35;
  }
  return sum;
}

/** Excerpts that match the terms, best first: [{ c, score, cover }]. cover: how much of the question matched. */
function rank(chunks, terms) {
  if (!terms.length || !chunks.length) return [];
  const rows = chunks.map(() => new Array(terms.length).fill(0));
  let rarest = 0; // the rarest term that does occur
  const idf = terms.map((t, k) => {
    let df = 0;
    const titles = new Map();
    chunks.forEach((c, i) => {
      if (!titles.has(c.rec)) titles.set(c.rec, hits(c.rec.titleN, t));
      const tf = hits(c.n, t) + 0.8 * hits(c.sectionN, t) + 0.6 * titles.get(c.rec);
      if (tf > 0) { rows[i][k] = tf; df++; }
    });
    if (!df) return -1;
    const v = Math.log(1 + (chunks.length - df + 0.5) / (df + 0.5));
    rarest = Math.max(rarest, v);
    return v;
  }).map((v) => (v < 0 ? rarest : v)); // a term found nowhere still counts against coverage
  const total = idf.reduce((a, b) => a + b, 0) || 1;
  const out = [];
  rows.forEach((r, i) => {
    let s = 0;
    let got = 0;
    r.forEach((tf, k) => { if (tf) { s += idf[k] * ((tf * 2.2) / (tf + 1.2)); got += idf[k]; } });
    if (s > 0) out.push({ c: chunks[i], score: s * (0.4 + got / total) * (chunks[i].date && chunks[i].date.is === 'created' ? 0.7 : 1), cover: got / total });
  });
  return out.sort((a, b) => b.score - a.score || b.c.rec.updatedAt - a.c.rec.updatedAt);
}

/** Takes excerpts in order until there are enough. */
function take(list, count = MAX_EXCERPTS, chars = MAX_CHARS) {
  const out = [];
  let used = 0;
  for (const c of list) {
    if (out.length >= count) break;
    if (used + c.text.length > chars) continue;
    used += c.text.length;
    out.push(c);
  }
  return out;
}

const newest = (chunks) => [...chunks].sort((a, b) => (dateOf(b).day < dateOf(a).day ? -1 : dateOf(b).day > dateOf(a).day ? 1 : 0) || b.rec.updatedAt - a.rec.updatedAt || a.order - b.order);

/** At most `per` excerpts from each board. */
function spread(list, per) {
  const seen = new Map();
  return list.filter((c) => { const k = (seen.get(c.rec) || 0) + 1; seen.set(c.rec, k); return k <= per; });
}

/** Names of the scripts the notes use, besides Latin, to steer keyword translation. */
function scriptsIn(chunks) {
  const tests = [['Arabic', /\p{Script=Arabic}/u], ['Cyrillic', /\p{Script=Cyrillic}/u], ['Greek', /\p{Script=Greek}/u], ['Hebrew', /\p{Script=Hebrew}/u],
    ['Devanagari', /\p{Script=Devanagari}/u], ['Japanese', /[\p{Script=Hiragana}\p{Script=Katakana}]/u], ['Chinese', /\p{Script=Han}/u], ['Korean', /\p{Script=Hangul}/u], ['Thai', /\p{Script=Thai}/u]];
  const sample = chunks.slice(0, 4000);
  return tests.filter(([, re]) => sample.some((c) => re.test(c.text))).map(([name]) => name).slice(0, 4).join(', ');
}

// ---------- reading the chosen notes ----------

const MARK = { h1: '# ', h2: '## ', bullet: '- ', quote: '> ' };

/** The text of one part as sent: headings and bullets marked, checklists with their state. */
function partText(p, it) {
  if (p.type === 'text') return (p.whole ? MARK[it.style] || '' : '') + p.text;
  if (it.type === 'checklist') {
    const rows = (Array.isArray(it.rows) ? it.rows : []).filter((r) => r && String(r.text || '').trim() && (p.whole || p.text.includes(r.text)));
    return [it.title ? `${it.title}:` : '', ...rows.map((r) => `- [${r.done ? 'x' : ' '}] ${r.text}${typeof r.due === 'string' && r.due ? ` (due ${r.due.slice(0, 16)})` : ''}`)].filter(Boolean).join('\n');
  }
  return p.text;
}

/**
 * Reads the chosen boards from disk again. The index may hold the text of a
 * board that is locked by now, and it doesn't know which tasks are done.
 */
async function hydrate(ctx, chunks, keep = () => true) {
  const boards = new Map();
  await Promise.all([...new Set(chunks.map((c) => c.rec.id))].map(async (id) => {
    const b = await ctx.readJson(path.join(ctx.paths.BOARDS, `${id}.json`));
    if (b && !b.locked && Array.isArray(b.items)) boards.set(id, new Map(b.items.filter((i) => i && i.id).map((i) => [i.id, i])));
  }));
  const out = [];
  for (const c of chunks) {
    const items = boards.get(c.rec.id);
    if (!items) continue;
    const parts = c.parts.filter((p) => items.has(p.id));
    if (!parts.length || !keep(parts.map((p) => items.get(p.id)))) continue;
    out.push({ ...c, parts, sent: parts.map((p) => partText(p, items.get(p.id))).join('\n').slice(0, 4000) });
  }
  return out;
}

const hasOpenTask = (items) => items.some((it) => Array.isArray(it.rows) && it.rows.some((r) => r && !r.done && String(r.text || '').trim() && it.type === 'checklist'));

// ---------- tone (ask past you) ----------

const FIRST_PERSON = /(^|[^\p{L}])(i|i'm|i’m|i've|me|my|ich|mich|mein|meine|je|j'|moi|mon|ma|yo|mi|io|mio|eu|meu|я|мне|мой|انا|عندي)(?![\p{L}])/iu;

/** A few passages the user wrote as plain prose: no links, tables, lists or long pasted articles. */
function writingSamples(chunks) {
  const out = [];
  for (const c of chunks) {
    for (const p of c.parts) {
      if (!(p.type === 'sticky' || (p.type === 'text' && (p.style || 'p') === 'p')) || !p.whole) continue;
      const t = p.text.trim();
      if (t.length < 40 || t.length > 900 || /https?:\/\/|www\.|\t/i.test(t)) continue;
      const letters = (t.match(/[\p{L}\s]/gu) || []).length / t.length;
      if (letters < 0.85) continue;
      out.push({ id: p.id, text: t.slice(0, 350), mine: FIRST_PERSON.test(t) ? 1 : 0 });
    }
  }
  return out.sort((a, b) => b.mine - a.mine).slice(0, 6).map((x) => x.text);
}

// ---------- asking ----------

const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const today = () => `${WEEKDAY[new Date().getDay()]}, ${dayOf(Date.now())}`;
const DATE_IS = { daily: 'written that day', item: 'added that day', edited: 'board last edited', created: 'board created, edited since' };

async function ask(ctx, req) {
  const past = req.mode === 'past';
  const task = past ? 'pastme' : 'ask';
  if (!(await ctx.ai.featureOn(task))) throw fail(`${past ? 'Ask past you' : 'Ask my notes'} is turned off in AI settings.`, 'setup');
  const question = String(req.question || '').trim().slice(0, 2000);
  if (!question) throw fail('Write a question first.');
  const before = past ? req.before : null;
  if (past && !isDay(before)) throw fail('Choose a date first.');
  const history = (Array.isArray(req.history) ? req.history : []).slice(-4)
    .map((t) => ({ question: String(t && t.q || '').slice(0, 1000), answer: String(t && t.a || '').slice(0, 1500) })).filter((t) => t.question);

  await search.refresh();
  foreign = (await readForeign(ctx)) || new Map();
  let recs = [...search.index.values()];
  if (req.board) {
    const rec = ctx.validId(req.board) ? search.index.get(req.board) : null;
    if (rec && rec.locked) throw fail('This board is locked, so its notes are never sent to AI.', 'locked');
    recs = rec ? [rec] : [];
  }
  recs = recs.filter((r) => !r.locked);
  let chunks = recs.flatMap(chunksOf);
  if (past) chunks = chunks.map((c) => datedBefore(c, before)).filter(Boolean);
  const nothing = (text) => ({ found: false, blocks: [{ kind: 'p', text, sources: [] }], sources: [], read: 0, of: chunks.length });
  if (!chunks.length) {
    if (past) return nothing(req.board ? 'This board has no notes from before that day.' : 'There are no notes from before that day.');
    return nothing(req.board ? 'This board has no notes to read yet.' : 'There are no notes to read yet.');
  }

  // Which excerpts to send.
  let chosen;
  const terms = termsOf(question);
  if (req.board && chunks.length <= MAX_EXCERPTS && chunks.reduce((n, c) => n + c.text.length, 0) <= MAX_CHARS) {
    chosen = chunks; // a small board fits whole
  } else {
    let found = rank(chunks, terms);
    let want = 'topic';
    // The question's own words are enough when a note matches nearly all of
    // them. Otherwise, and for follow-ups, the model suggests what to look for.
    const strong = !history.length && terms.length >= 2 && found.length && found[0].cover >= 0.75;
    if (!strong) {
      try {
        const t = await ctx.ai.run(`${task}_terms`, { text: JSON.stringify({ today: today(), earlier: history, question }), options: { scripts: scriptsIn(chunks) } });
        want = t.want;
        found = rank(chunks, [...new Set([...termsOf(t.question), ...termsOf(t.keywords.join(' ')), ...(history.length ? [] : terms)])].slice(0, 40));
      } catch (err) {
        if (!found.length || ['setup', 'auth', 'limit'].includes(err.code)) throw err;
      }
    }
    const top = found.length ? found[0].score : 0;
    chosen = found.filter((f) => f.score >= top * 0.12).map((f) => f.c);
    if (want === 'recent') chosen = [...chosen.slice(0, 10), ...spread(newest(chunks), 8)];
    else if (want === 'tasks') {
      const lists = await hydrate(ctx, newest(chunks).filter((c) => c.parts[0].type === 'checklist').slice(0, 200), hasOpenTask);
      chosen = [...lists, ...chosen];
    } else if (!chosen.length && req.board) chosen = chunks; // e.g. "summarize this"
    chosen = take([...new Map(chosen.map((c) => [`${c.rec.id}:${c.order}`, c])).values()]);
  }
  if (!chosen.length) return nothing(past ? 'Nothing in your older notes matches this question.' : 'Nothing in your notes matches this question.');

  // Keep a board's excerpts together, in page order.
  const boardRank = new Map();
  chosen.forEach((c) => { if (!boardRank.has(c.rec.id)) boardRank.set(c.rec.id, boardRank.size); });
  chosen = [...chosen].sort((a, b) => boardRank.get(a.rec.id) - boardRank.get(b.rec.id) || a.order - b.order);
  const sent = await hydrate(ctx, chosen);
  if (!sent.length) return nothing('Nothing in your notes matches this question.');

  const message = {
    today: today(),
    ...(past ? { before, writing_samples: writingSamples((await hydrate(ctx, newest(chunks).slice(0, 150))).filter((c) => c.date.is !== 'created')) } : {}),
    excerpts: sent.map((c, i) => ({
      n: i + 1, board: c.rec.title.slice(0, 200), ...(c.section ? { section: c.section } : {}),
      ...(past ? { date: c.date.day, date_is: DATE_IS[c.date.is] } : { ...(dailyOf(c.rec) ? { daily_note_for: c.rec.daily } : {}), edited: c.rec.updatedAt ? dayOf(c.rec.updatedAt) : '' }),
      text: c.sent,
    })),
    earlier: history,
    question,
  };
  const answer = await ctx.ai.run(task, { text: JSON.stringify(message), options: { count: sent.length, before } });

  // Number the cited notes in the order they appear, and point each at the
  // line that fits the answer best.
  const order = [];
  for (const b of answer.blocks) for (const n of b.sources) if (!order.includes(n)) order.push(n);
  const sources = order.map((n, i) => {
    const c = sent[n - 1];
    const about = termsOf(`${question} ${answer.blocks.filter((b) => b.sources.includes(n)).map((b) => b.text).join(' ')}`);
    let best = c.parts[0];
    let bestScore = 0;
    for (const p of c.parts) {
      const pn = search.normQ(p.text);
      const s = about.reduce((sum, t) => sum + Math.min(1, hits(pn, t)), 0);
      if (s > bestScore) { best = p; bestScore = s; }
    }
    const d = c.date || dateOf(c);
    return { n: i + 1, board: c.rec.id, title: c.rec.title, item: best.id, type: best.type, text: best.text.trim().replace(/\s*\n\s*/g, ' · ').replace(/\s+/g, ' ').slice(0, 160), date: d.day, dateIs: d.is };
  });
  return {
    found: answer.found,
    blocks: answer.blocks.map((b) => ({ ...b, sources: b.sources.map((n) => order.indexOf(n) + 1).sort((x, y) => x - y) })),
    sources, read: sent.length, of: chunks.length,
  };
}

exports.register = (ctx) => {
  ipcMain.handle('x:ask:ask', async (_e, req) => {
    try {
      return { ok: true, ...(await ask(ctx, req && typeof req === 'object' ? req : {})) };
    } catch (err) {
      if (!err || !err.code) console.error('ask', err);
      return { ok: false, error: String(err && err.message || err), code: err && err.code || 'error' };
    }
  });
};

exports._test = { chunksOf, termsOf, rank, datedBefore, writingSamples };
