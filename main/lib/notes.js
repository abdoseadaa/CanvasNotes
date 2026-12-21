'use strict';

// Facts about a board's items that the search index keeps for other features
// (backlinks, ask my notes): links to boards, and when an item was made.

const unescapeHtml = (s) => s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const plain = (html) => unescapeHtml(String(html).replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '')).replace(/\u00A0/g, ' ');

/** The line of `text` around position `at`, cut to a readable length. */
function lineAt(text, at, max = 150) {
  let a = text.lastIndexOf('\n', at - 1) + 1;
  let b = text.indexOf('\n', at);
  if (b < 0) b = text.length;
  if (b - a <= max) return text.slice(a, b).trim();
  if (at - a > 60) a = Math.max(a, text.indexOf(' ', at - 60) + 1 || at - 60);
  if (a > at) a = at;
  b = Math.min(b, a + max);
  return `${a > 0 ? '…' : ''}${text.slice(a, b).trim()}${b < text.length ? '…' : ''}`;
}

/**
 * Links to other boards in a board's rich text: [{ to, item, context }].
 * Rich text sits in `html` next to its plain `text` (text blocks, stickies,
 * checklist rows); html that no longer matches the text is ignored, as in rich.js.
 */
function linksIn(items) {
  const out = [];
  const walk = (v, item, depth) => {
    if (!v || typeof v !== 'object' || depth > 6 || out.length >= 2000) return;
    if (Array.isArray(v)) { for (const x of v) walk(x, item, depth + 1); return; }
    if (typeof v.html === 'string' && v.html.includes('data-board')) {
      const text = typeof v.text === 'string' ? v.text : plain(v.html);
      const re = /<a\b[^>]*\bdata-board="([\w-]{1,64})"[^>]*>([\s\S]*?)<\/a>/gi;
      let m;
      while ((m = re.exec(v.html))) {
        const title = plain(m[2]).trim();
        const at = plain(v.html.slice(0, m.index)).length;
        if (text.slice(at, at + title.length) !== title && !text.includes(title)) continue;
        out.push({ to: m[1], item, context: lineAt(text, Math.min(at, text.length)) });
      }
    }
    for (const x of Object.values(v)) if (x && typeof x === 'object') walk(x, item, depth + 1);
  };
  for (const it of Array.isArray(items) ? items : []) if (it && typeof it.id === 'string') walk(it, it.id, 0);
  return out;
}

const plausible = (t) => Number.isFinite(t) && t > Date.UTC(2015, 0, 1) && t <= Date.now() + 86400000;

/** When an item was made, in ms, or 0. Media files are named after the moment they were saved. */
function itemTime(it) {
  for (const k of ['createdAt', 'created', 'addedAt']) if (plausible(it[k])) return it[k];
  const m = typeof it.file === 'string' && it.file.match(/^([0-9a-z]{8,9})-[0-9a-f]{10}\./);
  const t = m ? parseInt(m[1], 36) : 0;
  return plausible(t) ? t : 0;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (v) => typeof v === 'string' && DAY.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);
/** Local 'YYYY-MM-DD' of a time in ms. */
const dayOf = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

module.exports = { linksIn, itemTime, lineAt, plain, isDay, dayOf };
