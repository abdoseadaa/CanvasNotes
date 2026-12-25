// Rows and columns out of an answer, for databases and charts. No page code:
// node tools/test-request-rows.mjs.
//
//   readAnswer(text, type)  the answer as data (JSON, JSON lines or CSV), or null
//   listsIn(root)           every list in it, the likeliest first: [{ key, label, count }]
//   tableOf(root, key)      one list as { cols: [{ id, name, kind, i }], rows: [[value]], more }
//   suggest(table, db)      what a database would take from it
//   fillDb(db, link, table) puts the rows in: { added, changed, removed, over }
//
// A list's `key` is how it was read plus where it is, like `objects:["data","users"]`,
// so the same list is found again in the next answer. A column's id is its path ("address.city").
//
// A database filled from a request has
//   link: { request: <item id>, list: <key>, key: <column id> | null, map: [{ f: fieldId, p: column id }], gone, at }
// and each of its rows from there has `k`, which says what it was in the answer.

import {
  MAX_FIELDS, MAX_OPTIONS, MAX_ROWS, emptyValue, hasOptions, isEmpty, newField, newRow, newView, optionNamed, newOption, parseDay, parseValue, valueText,
} from './db-model.js';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isScalar = (v) => v !== null && typeof v !== 'object' && v !== undefined;
const blank = (v) => v === null || v === undefined || v === '';

// ---------- reading ----------

/** Whole numbers too long for JavaScript (ids) stay as text, or they'd be rounded. */
const exact = (_k, v, ctx) => (typeof v === 'number' && !Number.isSafeInteger(v) && ctx && /^-?\d{16,}$/.test(ctx.source || '') ? ctx.source : v);
const parse = (s) => JSON.parse(s, /\d{16}/.test(s) ? exact : undefined);

export function readAnswer(text, type = '') {
  const s = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!s) return null;
  if (s[0] === '{' || s[0] === '[') {
    try { return parse(s); } catch { /* maybe one object per line */ }
    const lines = s.split('\n').filter((l) => l.trim());
    if (lines.length < 2) return null;
    try { return lines.map(parse); } catch { return null; }
  }
  return /html|xml|javascript|css/i.test(type) || s[0] === '<' ? null : readCsv(s, /csv|tab-separated/i.test(type));
}

function readCsv(s, sure) {
  const first = s.slice(0, s.search(/\r?\n|$/));
  const sep = [',', ';', '\t', '|'].map((c) => [c, first.split(c).length]).sort((a, b) => b[1] - a[1])[0];
  if (sep[1] < 2) return null;
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) { if (c !== '"') cell += c; else if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else if (c === '"' && !cell) quoted = true;
    else if (c === sep[0]) { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; if (rows.length > MAX_ROWS + 1) break; } else cell += c;
  }
  if (cell || row.length) { row.push(cell.replace(/\r$/, '')); rows.push(row); }
  const n = rows[0].length;
  if (rows.length < 2 || (!sure && rows.some((r) => r.length !== n))) return null; // a page of text with commas in it
  return rows.slice(1).map((r) => Object.fromEntries(rows[0].map((k, i) => [k.trim() || `Column ${i + 1}`, r[i] ?? ''])));
}

// ---------- finding the lists ----------

const WEIGHT = { objects: 6, columns: 5, grid: 4, map: 3, values: 2, record: 1 };
const USUAL = /^(data|items|results?|rows|records|list|entries|values|content|hits|docs|response)$/i;

/** Columns kept as separate lists of the same length: { time: [...], temperature: [...] }. */
function columnsIn(o) {
  const lists = Object.entries(o).filter(([, v]) => Array.isArray(v) && v.length > 1 && v.every((x) => x === null || isScalar(x)));
  const n = lists.length ? lists[0][1].length : 0;
  return lists.length > 1 && lists.every(([, v]) => v.length === n) ? lists : null;
}
/** Rows kept by name: { EGP: 47.2, USD: 1 } or { bitcoin: { usd: 1 }, ... }. */
function mapIn(o) {
  const vals = Object.values(o);
  if (vals.length >= 3 && vals.every((v) => typeof v === 'number')) return true;
  if (vals.length < 2 || !vals.every(isObj)) return false;
  return Object.keys(vals[0]).some((k) => vals.every((v) => k in v));
}

export function listsIn(root) {
  const out = [];
  const add = (how, path, count) => out.push({ key: `${how}:${JSON.stringify(path)}`, how, path, count, label: path.length ? path.map((p) => (typeof p === 'number' ? `${p + 1}` : p)).join(' › ') : 'The whole answer' });
  const walk = (v, path, depth) => {
    if (depth > 5 || out.length > 60) return;
    if (Array.isArray(v)) {
      const some = v.filter((x) => x !== null).slice(0, 200);
      if (!some.length) { if (USUAL.test(path[path.length - 1] ?? 'data')) add('objects', path, 0); return; }
      if (some.every(isObj)) add('objects', path, v.length);
      else if (some.every(Array.isArray)) add('grid', path, v.length);
      else if (some.every(isScalar)) { if (v.length > 1) add('values', path, v.length); return; }
      if (v.length <= 4) v.forEach((x, i) => { if (!isScalar(x) && (v.length === 1 || Array.isArray(x))) walk(x, [...path, i], depth + 1); });
      return;
    }
    if (!isObj(v)) return;
    const cols = columnsIn(v);
    if (cols) add('columns', path, cols[0][1].length);
    if (mapIn(v)) add('map', path, Object.keys(v).length);
    for (const [k, x] of Object.entries(v)) if (!isScalar(x) && !(cols && cols.some(([c]) => c === k))) walk(x, [...path, k], depth + 1);
  };
  walk(root, [], 0);
  if (isObj(root) && Object.keys(root).length) add('record', [], 1);
  const score = (l) => (l.count ? WEIGHT[l.how] * 1000 : 500) + Math.min(l.count, 500) + (USUAL.test(l.path[l.path.length - 1] || '') ? 200 : 0) - l.path.length * 60;
  return out.map((l) => [l, score(l)]).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([{ key, label, count }]) => ({ key, label, count }));
}

/** The rows of a list as plain objects, or null when the answer no longer has it. */
function rowsAt(root, key) {
  const [, how, rest] = /^(\w+):(.*)$/s.exec(String(key)) || [];
  let v = root;
  try { for (const p of JSON.parse(rest)) { v = v == null ? undefined : Object.hasOwn(Object(v), p) ? v[p] : undefined; } } catch { return null; }
  if (v === undefined || v === null) return null;
  if (how === 'record') return isObj(v) ? [v] : null;
  if (how === 'columns') {
    const cols = isObj(v) && columnsIn(v);
    return cols ? cols[0][1].map((_, i) => Object.fromEntries(cols.map(([k, l]) => [k, l[i]]))) : null;
  }
  if (how === 'map') return isObj(v) ? Object.entries(v).map(([name, x]) => (isObj(x) ? { ...('name' in x ? { key: name } : { name }), ...x } : { name, value: x })) : null;
  if (!Array.isArray(v)) return null;
  if (how === 'grid') {
    const g = v.filter(Array.isArray);
    const head = g.length > 1 && g[0].length && g[0].every((x) => typeof x === 'string' && x.trim()) && new Set(g[0]).size === g[0].length && g.slice(1, 20).some((r) => r.some((x) => typeof x === 'number' || (typeof x === 'string' && /^-?\d+(\.\d+)?$/.test(x)))) ? g[0] : null;
    return (head ? g.slice(1) : g).map((r) => Object.fromEntries(r.map((x, i) => [head ? head[i] || `Column ${i + 1}` : `Column ${i + 1}`, x])));
  }
  return v.filter((x) => x !== null).map((x) => (isObj(x) ? x : { value: x }));
}

// ---------- columns ----------

/** created_at, createdAt and address.city as people write them. */
export function columnName(id) {
  const words = String(id).replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[._\-\s]+/g, ' ').trim();
  const s = words.split(' ').map((w) => (/^[A-Z]{2,}$/.test(w) ? w : w.toLowerCase())).join(' ').replace(/\b(id|url|api|ip|sku|uuid)\b/g, (m) => m.toUpperCase());
  return (s.charAt(0).toUpperCase() + s.slice(1)).slice(0, 80) || 'Value';
}

function flatten(o, out, pre = '', depth = 0) {
  for (const [k, v] of Object.entries(o)) {
    const id = pre ? `${pre}.${k}` : k;
    if (blank(v)) { if (!out.has(id)) out.set(id, null); } else if (isScalar(v)) out.set(id, v);
    else if (isObj(v)) { if (depth < 3) flatten(v, out, id, depth + 1); } else if (v.length) {
      const names = v.map((x) => (isScalar(x) ? String(x) : isObj(x) ? ['name', 'title', 'label', 'login', 'value'].map((n) => x[n]).find((y) => isScalar(y) && y !== '') : undefined)).filter((x) => x !== undefined).map(String);
      out.set(id, names.length ? names : v.length); // a list of things without names shows how many
    }
  }
  return out;
}

const ISO = /^\d{4}-\d\d-\d\d([T ]\d\d:\d\d(:\d\d(\.\d+)?)?\s*(Z|[+-]\d\d:?\d\d)?)?$/i;
const NUM = /^-?(0|[1-9]\d{0,14})(\.\d+)?$/;
const DATED = /(^|[^a-z])(at|on|date|time|timestamp|created|updated|published|expires|since|until|start|end|dt|ts)$/i;
const IDLIKE = /(^|[^a-z])(id|uuid|guid|sku|zip|postcode|postal code|phone|mobile|code|isbn|ean|barcode|version)$/i;
const p2 = (n) => String(n).padStart(2, '0');
const local = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}`;
const inRange = (n, k) => Number.isInteger(n) && n >= 6e8 * k && n <= 4.2e9 * k;

/** What a column holds and how to read its values. */
function typeOf(id, vals, i) {
  const name = columnName(id).toLowerCase();
  const all = (fn) => vals.length > 0 && vals.every(fn);
  const same = (v) => v;
  if (all((v) => typeof v === 'boolean')) return ['check', same];
  if (vals.some(Array.isArray)) {
    const list = (v) => (Array.isArray(v) ? v : [String(v)]);
    return new Set(vals.flatMap(list)).size <= MAX_OPTIONS && all((v) => list(v).every((x) => x.length <= 40)) ? ['tags', list] : ['text', (v) => list(v).join(', ')];
  }
  if (all((v) => typeof v === 'number')) {
    for (const [k, ok] of [[1, DATED.test(name)], [1000, DATED.test(name) || i === 0]]) if (ok && all((v) => inRange(v, k))) return stamps((v) => new Date(k === 1 ? v * 1000 : v));
    return IDLIKE.test(name) && all(Number.isInteger) ? ['text', String] : ['number', same];
  }
  if (!all((v) => typeof v === 'string')) return ['text', (v) => (typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v))];
  if (all((v) => ISO.test(v.trim()) && parseDay(v))) {
    // Midnight everywhere means days, which must not move with the time zone.
    if (all((v) => /^\S{10}$|[T ]00:00(:00(\.0+)?)?\s*(Z|[+-]00:?00)?$/i.test(v.trim()))) return ['date', (v) => v.trim().slice(0, 10)];
    return ['date', (v) => { const s = v.trim(); const d = /(Z|[+-]\d\d:?\d\d)$/i.test(s) && s.length > 10 ? new Date(s.replace(' ', 'T')) : null; return d && !Number.isNaN(+d) ? local(d) : parseDay(s); }];
  }
  if (!IDLIKE.test(name) && all((v) => NUM.test(v.trim()))) return ['number', Number];
  if (all((v) => /^https?:\/\/\S+$/i.test(v.trim()))) return ['url', (v) => v.trim()];
  const kinds = new Set(vals.map((v) => v.toLowerCase())).size;
  if (vals.length >= 4 && !/name|title/.test(name) && kinds <= Math.min(12, /(status|state|stage|type|category|priority|role|level)$/.test(name) ? vals.length - 1 : vals.length / 2) && all((v) => v.length <= 30 && !v.includes('\n'))) return ['select', same];
  return ['text', same];
}
function stamps(read) { return ['date', (v) => local(read(v))]; }

export function tableOf(root, key) {
  const raw = rowsAt(root, key);
  if (!raw) return null;
  const flat = raw.slice(0, MAX_ROWS).map((r) => flatten(r, new Map()));
  const ids = new Map();
  for (const r of flat) for (const [k, v] of r) if (!ids.get(k)) ids.set(k, !blank(v));
  const used = [...ids].filter(([, has]) => has).map(([k]) => k).slice(0, 200);
  const taken = new Set();
  const cols = used.map((id, i) => {
    const vals = flat.map((r) => r.get(id)).filter((v) => !blank(v));
    const [kind, read] = typeOf(id, vals, i);
    let name = columnName(id);
    if (taken.has(name)) name = String(id).slice(0, 80);
    taken.add(name);
    return { id, name, kind, i, read };
  });
  const rows = flat.map((r) => cols.map((c) => { const v = r.get(c.id); return blank(v) ? null : c.read(v); }));
  return { cols: cols.map(({ read, ...c }) => c), rows, more: raw.length - flat.length };
}

/** The same table as charts read one (see readTable in chart-data.js). */
export function tableForChart(t) {
  const days = t.cols.map((c, i) => c.kind === 'date' && new Set(t.rows.map((r) => r[i] && r[i].slice(0, 10))).size === t.rows.length); // one row a day: the time says nothing
  const show = (v, c, i) => (v === null ? (c.kind === 'check' ? false : c.kind === 'tags' ? [] : '') : c.kind === 'date' ? (days[i] ? v.slice(0, 10) : v.replace('T', ' ')) : c.kind === 'check' || c.kind === 'tags' ? v : String(v));
  return {
    cols: t.cols.map((c, i) => ({ id: c.id, name: c.name, kind: ['number', 'check', 'tags'].includes(c.kind) || (c.kind === 'date' && (days[i] || t.rows.every((r) => !r[i] || r[i].length === 10))) ? c.kind : 'text' })),
    rows: t.rows.map((r) => t.cols.map((c, i) => show(r[i], c, i))),
  };
}

// ---------- into a database ----------

const last = (id) => String(id).split('.').pop().toLowerCase();
const plain = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const NAMES = ['name', 'title', 'fullname', 'full_name', 'displayname', 'label', 'subject', 'login', 'username', 'symbol', 'email'];
const KEYS = ['id', '_id', 'uuid', 'guid', 'key', 'sku', 'slug', 'code', 'symbol', 'email', 'login', 'url', 'name', 'title'];

/** Columns whose values are all there and all different, so they can tell rows apart. */
export const keysIn = (t) => t.cols.filter((c) => c.kind !== 'tags' && c.kind !== 'check' && t.rows.length > 0 && new Set(t.rows.map((r) => r[c.i])).size === t.rows.length && t.rows.every((r) => r[c.i] !== null));

const byName = (cols, names) => { for (const n of names) { const c = cols.find((x) => x.id.toLowerCase() === n); if (c) return c; } for (const n of names.slice(0, 4)) { const c = cols.find((x) => last(x.id) === n); if (c) return c; } return null; };

/**
 * A starting choice: { key, to: { [column id]: field id | 'new' | '' }, main }.
 * A new database takes the most useful columns, an old one those it has fields for.
 */
export function suggest(t, db = null) {
  const keys = keysIn(t);
  const key = byName(keys, KEYS) || keys.find((c) => c.kind === 'date') || keys.find((c) => c.kind === 'text') || null;
  const words = t.cols.filter((c) => ['text', 'select', 'url'].includes(c.kind));
  const main = byName(words, NAMES) || words.find((c) => c.kind === 'text' && !IDLIKE.test(c.name)) || words[0] || t.cols[0] || null;
  const to = {};
  if (db) {
    const free = new Set(db.fields.filter((f) => f.kind !== 'image').map((f) => f.id));
    for (const c of t.cols) {
      const f = db.fields.find((x) => free.has(x.id) && [plain(c.name), plain(c.id), plain(last(c.id))].includes(plain(x.name)) && plain(x.name));
      if (f) { to[c.id] = f.id; free.delete(f.id); } else to[c.id] = '';
    }
    const mf = db.fields.find((f) => f.main);
    if (main && mf && free.has(mf.id) && !to[main.id]) to[main.id] = mf.id; // rows need a name
  }
  if (!db) {
    const rank = (c) => (c === main ? -2 : c === key ? -1 : 0) + (c.kind === 'url' ? 20 : 0) + (c.id.split('.').length - 1) * 6 + (/(^|_)node_id$/.test(c.id) ? 30 : 0);
    const best = new Set([...t.cols].sort((a, b) => rank(a) - rank(b) || a.i - b.i).slice(0, 12));
    for (const c of t.cols) to[c.id] = best.has(c) ? 'new' : '';
  }
  return { key: key ? key.id : null, to, main: main ? main.id : null };
}

/** A value of the answer as one of a field. undefined: leave the field alone. */
function valueFor(f, v) {
  if (f.kind === 'image') return undefined;
  if (v === null || v === undefined) return emptyValue(f);
  const list = Array.isArray(v) ? v : [typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v)];
  if (hasOptions(f)) {
    const ids = list.filter((n) => n.trim()).map((n) => {
      let o = optionNamed(f, n.slice(0, 80));
      if (!o && f.options.length < MAX_OPTIONS) { o = newOption(n.trim().slice(0, 80), f.options.length); f.options.push(o); }
      return o && o.id;
    }).filter(Boolean);
    return f.kind === 'tags' ? [...new Set(ids)] : ids[0] || null;
  }
  if (f.kind === 'check') return typeof v === 'boolean' ? v : typeof v === 'number' ? v !== 0 : parseValue(f, list[0]);
  if (f.kind === 'number') return typeof v === 'number' ? v : typeof v === 'boolean' ? +v : parseValue(f, list[0]) ?? null;
  if (f.kind === 'date') return parseDay(list[0]) || null;
  return (typeof v === 'string' && ISO.test(v) ? v.replace('T', ' ') : list.join(', ')).slice(0, 20000);
}

/** Makes the fields a choice asks for and returns the link. `db` null: the parts of a new database too. */
export function linkDb(db, t, { request, list, key, to, main, gone }) {
  const chosen = t.cols.filter((c) => to[c.id]);
  const fields = db ? db.fields : [];
  const map = [];
  if (!db) chosen.sort((a, b) => (b.id === main) - (a.id === main) || a.i - b.i);
  for (const c of chosen) {
    let f = fields.find((x) => x.id === to[c.id]);
    if (!f) {
      if (fields.length >= MAX_FIELDS) break;
      const first = !db && !fields.length;
      f = newField(first ? 'text' : c.kind, c.name, first ? { main: true, w: 200 } : {});
      fields.push(f);
    }
    map.push({ f: f.id, p: c.id });
  }
  const link = { request, list, key: key || null, map, gone: !!gone, at: 0 };
  if (db) { db.link = link; return db; }
  const group = fields.find((f) => f.kind === 'select');
  const views = [newView('table'), ...(group ? [newView('kanban', 'Kanban', { group: group.id })] : [])];
  return { title: '', fields, rows: [], views, view: views[0].id, link };
}

const same = (f, a, b) => (isEmpty(f, a) ? isEmpty(f, b) : JSON.stringify(a) === JSON.stringify(b));

/**
 * Puts a table's rows in a database. Rows are matched by what they were in the
 * answer (or, the first time, by the key's own field), so their other fields
 * and notes stay. Without a key a row is known by everything in it.
 */
export function fillDb(db, link, t) {
  const by = link.map.map((m) => ({ f: db.fields.find((f) => f.id === m.f), c: t.cols.find((c) => c.id === m.p) })).filter((m) => m.f && m.c);
  const key = link.key ? t.cols.find((c) => c.id === link.key) : null;
  if (link.key && !key && t.rows.length) return null; // the answer changed its shape
  const out = { added: 0, changed: 0, removed: 0, over: t.more || 0 };
  if (db.rows.length && db.rows.every((r) => !r.note && db.fields.every((f) => isEmpty(f, r.v[f.id])))) db.rows = []; // the empty row a new database starts with
  const had = new Map(db.rows.filter((r) => r.k).map((r) => [r.k, r]));
  const own = new Map();
  const kf = key && by.find((m) => m.c === key);
  if (kf) for (const r of db.rows) { const s = valueText(kf.f, r.v[kf.f.id], true).toLowerCase(); if (s && !(r.k && r.k.startsWith(`${key.id}=`)) && !own.has(s)) own.set(s, r); }
  const seen = new Set();
  const start = db.rows.length;
  for (const row of t.rows) {
    const id = (key ? `${key.id}=${row[key.i]}` : `=${JSON.stringify(by.map((m) => row[m.c.i]))}`).slice(0, 400);
    let k = id;
    for (let n = 2; seen.has(k); n++) k = `${id}#${n}`;
    seen.add(k);
    let r = had.get(k);
    const next = by.map((m) => [m.f, valueFor(m.f, row[m.c.i])]);
    if (!r && kf) { const s = valueText(kf.f, next[by.indexOf(kf)][1], true).toLowerCase(); r = own.get(s); if (r) { own.delete(s); r.k = k; } }
    const fresh = !r;
    if (fresh) {
      if (db.rows.length >= MAX_ROWS) { out.over++; continue; }
      r = newRow();
      r.k = k;
      db.rows.push(r);
      out.added++;
    }
    let moved = false;
    for (const [f, v] of next) {
      if (v === undefined || same(f, r.v[f.id], v)) continue;
      if (isEmpty(f, v)) delete r.v[f.id]; else r.v[f.id] = v;
      moved = true;
    }
    if (moved && !fresh) out.changed++;
  }
  if (link.gone && start) {
    const n = db.rows.length;
    db.rows = db.rows.filter((r) => !r.k || seen.has(r.k));
    out.removed = n - db.rows.length;
  }
  return out;
}

/** "3 added, 2 changed", or '' when nothing did. */
export const fillText = (r) => [[r.added, 'added'], [r.changed, 'changed'], [r.removed, 'removed']].filter(([n]) => n).map(([n, s]) => `${n.toLocaleString()} ${s}`).join(', ');
