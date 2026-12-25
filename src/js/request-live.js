// Answers to requests while the app is open: what the block shows, and the data
// in them for databases and charts. Nothing here is saved, except what someone
// puts in a database or a chart.

import { PLAIN } from './code-langs.js';
import { fullUrl, kindOf, prettyJson } from './request-core.js';
import { listsIn, readAnswer, tableForChart, tableOf } from './request-rows.js';

const SHOWN = 300000; // characters of an answer drawn in the block
const SHOWN_LINES = 5000;
const PRETTY_MAX = 5e6;
const KEPT = 30; // answers kept in memory

/** item id -> { tab, view, tall, run, res, paint, settle } */
export const live = new Map();
export function stateOf(it) {
  let st = live.get(it.id);
  if (st) live.delete(it.id); else st = { tab: null, view: 'body', tall: false, run: null, res: null, paint: null, settle: null };
  live.set(it.id, st);
  if (live.size > KEPT) for (const [id, s] of live) { if (live.size <= KEPT) break; if (!s.paint && !s.run) live.delete(id); }
  return st;
}

export const typeOf = (r) => (r.headers.find(([k]) => k.toLowerCase() === 'content-type') || [])[1] || '';

/** Fills in the text of an answer: `text` in full, `shown` the part that is drawn. Returns what kind it is. */
export function readText(r) {
  const type = typeOf(r);
  const what = kindOf(type, r.body);
  if (r.text !== undefined || (what.kind !== 'json' && what.kind !== 'text')) return what;
  const set = /charset="?([\w.:-]+)/i.exec(type);
  let dec;
  try { dec = new TextDecoder(set ? set[1] : 'utf-8'); } catch { dec = new TextDecoder(); }
  const raw = dec.decode(r.body).replace(/\r\n?/g, '\n');
  const pretty = what.kind === 'json' && raw.length <= PRETTY_MAX ? prettyJson(raw) : null;
  r.text = pretty ?? raw;
  r.lang = what.kind === 'json' ? 'json' : what.lang === 'plain' ? PLAIN : what.lang;
  let end = Math.min(r.text.length, SHOWN);
  for (let i = -1, n = 0; n < SHOWN_LINES; n++) { i = r.text.indexOf('\n', i + 1); if (i < 0 || i >= end) break; if (n === SHOWN_LINES - 1) end = i; }
  r.shown = r.text.slice(0, end);
  return what;
}

/** The data in an answer: { lists, table(key), forChart(key) }, or null when it holds none. Errors (404 and the like) don't count. */
export function dataIn(r) {
  if (!r || !r.ok || r.status < 200 || r.status > 299 || r.cut || r.stopped) return null;
  if (r.data !== undefined) return r.data;
  r.data = null;
  readText(r);
  const root = r.text ? readAnswer(r.text, typeOf(r)) : null;
  const lists = root === null ? [] : listsIn(root);
  if (!lists.length) return null;
  const once = (fn) => { const m = new Map(); return (key) => { if (!m.has(key)) m.set(key, fn(key)); return m.get(key); }; };
  const table = once((key) => tableOf(root, key));
  r.data = { lists, table, forChart: once((key) => { const t = table(key); return t && tableForChart(t); }) };
  return r.data;
}
export const answerData = (it) => { const st = live.get(it.id); return st ? dataIn(st.res) : null; };

/** What a request is called: its name, or "GET api.example.com/users". */
export function requestName(it) {
  const t = String(it.title || '').trim();
  if (t) return t;
  try { const u = new URL(fullUrl(it.url)); return `${it.method} ${u.host}${u.pathname === '/' ? '' : u.pathname}`.slice(0, 80); } catch { return 'Untitled request'; }
}
