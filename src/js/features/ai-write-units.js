// Rewriting and translating in place (ai-write.js).
//
// Every piece of text in the items (a paragraph, a checklist row, a table
// cell) is sent as one numbered unit and comes back under the same number, so
// ids, positions, done states and columns never change. See main/ai-tasks/write.js.

import { toast } from '../ui.js';
import { newItem, uid } from '../model.js';
import { sanitizeHTML, htmlToText, contentSegs, toStored, setRich, joinContent, createEditor } from '../rich.js';
import { cellStr, isHeader, editFormulas } from '../table-model.js';
import { isFormula, renameInFormula } from '../formula.js';
import { ensureAi, holdItems, runAi, busyPill } from '../ai-core.js';
import { commit, addCopies } from './ai-write-place.js';

const CHUNK = 12000; // characters per request, so long answers aren't cut off
const MAX_TOTAL = 150000;

const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r\n?|\n/g, '<br>');
const hasWords = (s) => /\p{L}/u.test(s || '');
const richHtml = (o) => toStored(contentSegs(o.html, o.text)).html || esc(o.text);

/**
 * A model's html for one unit, sanitized, as { text, html }. Links and board
 * links that weren't in the original `was` lose their link and keep their text.
 */
export function cleanInline(html, was = '') {
  const known = new Set();
  for (const s of contentSegs(was, null)) { if (s.t === 'board') known.add(s.id); else if (s.m && s.m.href) known.add(s.m.href); }
  const segs = contentSegs(sanitizeHTML(String(html).trim()), null).map((s) => {
    if (s.t === 'board' && !known.has(s.id)) return { t: 'text', text: s.title, m: {} };
    if (s.m && s.m.href && !known.has(s.m.href)) delete s.m.href;
    return s;
  });
  return toStored(segs);
}

/** The text fields of items: [{ kind, html, set(html) }], always in the same order. */
function fieldsOf(items) {
  const out = [];
  const add = (kind, html, text, set) => { if (hasWords(text)) out.push({ kind, html, set }); };
  const rich = (kind, o, extra = () => {}) => {
    const html = richHtml(o);
    add(kind, html, o.text, (v) => { const c = cleanInline(v, html); if (c.text.trim()) { setRich(o, c); extra(); } });
  };
  const plain = (kind, value, put) => add(kind, esc(value), value, (v) => { const t = htmlToText(sanitizeHTML(v)).trim(); if (t) put(t); });
  for (const it of items) {
    const grew = () => { delete it.h; }; // measured again when Space draws it
    if (it.type === 'text') rich({ h1: 'heading', h2: 'heading', bullet: 'bullet', quote: 'quote' }[it.style] || 'paragraph', it, grew);
    else if (it.type === 'sticky') rich('paragraph', it, grew);
    else if (it.type === 'checklist') {
      plain('title', it.title, (t) => { it.title = t.replace(/\s+/g, ' '); });
      for (const r of it.rows || []) rich('task', r, grew);
    } else if (it.type === 'table') {
      (it.rows || []).forEach((r, i) => (it.cols || []).forEach((c) => {
        const v = r.cells ? r.cells[c.id] : '';
        const head = isHeader(it, i);
        if (typeof v === 'boolean' || (!head && isFormula(v))) return; // formulas stay as they are
        plain(head ? 'column name' : 'cell', cellStr(v), (t) => {
          r.cells[c.id] = t;
          if (head) editFormulas(it, (text) => renameInFormula(text, cellStr(v), t)); // [Price] follows its column
          delete it.h;
        });
      }));
    }
  }
  return out;
}

/** Puts `mid` ({ text, html }) where the selected text `part` is, inside the same block. */
export function replaceInline(it, part, mid) {
  const all = part.all.text;
  const from = part.before.text ? all.indexOf(part.before.text) + part.before.text.length : 0;
  const a = all.indexOf(part.mid.text, from);
  // A throwaway editor splits formatted text at an offset.
  const { before, after } = createEditor({ html: part.all.html, text: all }).splitAt(a, a + part.mid.text.length);
  setRich(it, joinContent(joinContent(before, mid), after));
  delete it.h;
}

/** Copies of items with their own ids. */
function copies(items) {
  return items.map((it) => {
    const c = structuredClone(it);
    c.id = uid();
    delete c.auto;
    delete c.locked;
    if (c.type === 'checklist') c.rows.forEach((r) => { r.id = uid(); });
    return c;
  });
}

/**
 * Runs `task` on every piece of text in items (or on the selected `part`) and
 * replaces it, or adds the result below. Resolves true when it changed the board.
 */
export async function runUnits(task, items, { part = null, where = 'replace', options, label, done }) {
  if (!(await ensureAi())) return false;
  const held = holdItems(items);
  const partHtml = part && (part.mid.html || esc(part.mid.text));
  const sent = part ? [{ kind: 'paragraph', html: partHtml }] : fieldsOf(items);
  const made = !part && where === 'after' ? copies(items) : null;
  if (!sent.length) { toast('There is no text to work with.'); return false; }

  const units = sent.map((f, i) => `<unit n="${i + 1}" kind="${f.kind}">${f.html}</unit>`);
  if (units.reduce((n, u) => n + u.length, 0) > MAX_TOTAL) { toast('That is too much text for one request. Select less.'); return false; }
  const chunks = [[]];
  let size = 0;
  for (const u of units) {
    if (size + u.length > CHUNK && chunks[chunks.length - 1].length) { chunks.push([]); size = 0; }
    chunks[chunks.length - 1].push(u);
    size += u.length;
  }

  const got = new Map();
  const end = busyPill(label);
  try {
    for (const c of chunks) {
      const r = await runAi(task, { text: c.join('\n'), options, quiet: true });
      if (!r) return false;
      for (const u of r.units) got.set(u.n - 1, u.html);
    }
  } finally { end(); }

  const now = held();
  if (!now) return false;
  const { board, items: live } = now;
  if (where === 'after') {
    let add = made;
    if (part) {
      const src = items[0];
      const t = newItem('text', { style: src.style || 'p' });
      setRich(t, cleanInline(got.get(0), partHtml));
      if (!t.text.trim()) { toast('The model returned no text.'); return false; }
      add = [t];
    } else {
      fieldsOf(made).forEach((f, i) => f.set(got.get(i)));
    }
    addCopies(board, live, add);
    commit(done, add[0]);
    return true;
  }

  const same = part ? (live[0].text || '') === part.all.text
    : live.length === items.length && fieldsOf(live).map((f) => f.html).join('\n') === sent.map((f) => f.html).join('\n');
  if (!same) { toast('The text changed while AI was working, so the result was not added.'); return false; }
  if (part) {
    const mid = cleanInline(got.get(0), partHtml);
    if (!mid.text.trim()) { toast('The model returned no text.'); return false; }
    replaceInline(live[0], part, mid);
  } else {
    fieldsOf(live).forEach((f, i) => f.set(got.get(i)));
  }
  commit(done);
  return true;
}
