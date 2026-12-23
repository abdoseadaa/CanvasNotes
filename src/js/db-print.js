// A database as a plain table, for exports, versions, copying and AI. Shows what
// its open view shows: the same rows, order, columns and totals.

import { h } from './dom.js';
import { mediaUrl } from './model.js';
import { currentView, dbGrid, normalizeDb, summarize } from './db-model.js';

/**
 * { title, head, body, sums, fields, rows } or null when there's nothing to show.
 * A live list needs its rows in it.snap (from resolveList), as they are on other boards.
 */
export function dbPrint(it) {
  const db = normalizeDb(structuredClone(it));
  const src = it.type === 'dblist' ? it.snap : db;
  const title = String(it.title || '').trim() || (it.type === 'dblist' ? 'Live list' : 'Database');
  if (!src || !src.fields.length) return { title, head: [], body: [], sums: null, fields: [], rows: [] };
  const view = currentView(db);
  const g = dbGrid(src, view);
  const sums = view.sums && g.rows.length ? g.fields.map((f) => { const s = view.sums[f.id] ? summarize(f, g.rows, view.sums[f.id]) : null; return s ? `${s.label} ${s.text}` : ''; }) : null;
  return { title, ...g, sums: sums && sums.some(Boolean) ? sums : null };
}

/** The table as elements. `pictures`: draw image fields instead of naming them. */
export function dbTable(p, { cls = null, pictures = false } = {}) {
  const num = (f) => (f.kind === 'number' ? 'num' : null);
  return h('table', { class: cls },
    h('thead', {}, h('tr', {}, p.head.map((t) => h('th', { dir: 'auto' }, t)))),
    h('tbody', {}, p.body.map((r, i) => h('tr', {}, r.map((t, j) => {
      const f = p.fields[j];
      const v = p.rows[i].v[f.id];
      if (pictures && f.kind === 'image' && v && v.file) return h('td', {}, h('img', { src: mediaUrl(v.file), alt: v.name || '', style: { maxHeight: '56px', maxWidth: '120px', display: 'block' } }));
      return h('td', { class: num(f), dir: 'auto' }, t);
    })))),
    p.sums && h('tfoot', { style: { display: 'table-row-group' } }, h('tr', {}, p.sums.map((t, j) => h('td', { class: num(p.fields[j]), style: { fontWeight: '600' } }, t)))));
}
