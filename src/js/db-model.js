// Database data, with no DOM. Used by model.js (new items, text, height), the
// widget (db.js), live lists (db-source.js), charts and exports.
//
// A database item:
//   { type: 'db', title,
//     fields: [{ id, name, kind, w, main?, unit?, options?: [{ id, name, color }] }],
//     rows: [{ id, v: { [fieldId]: value }, note?: { text, html? }, at }],
//     views: [{ id, name, kind: 'table'|'kanban'|'gallery', filters: [{ field, op, value }],
//               any?, sort: [{ field, dir }], hidden: [fieldId], group?, sums?: { [fieldId]: sum } }],
//     view: view id,
//     link?: the request that fills it (request-rows.js) }
// The first field is the name of each row (`main`): always there, always text.
//
// Values by kind: text and url a string, number a number or null, select an
// option id or null, tags option ids, date 'YYYY-MM-DD' or with 'THH:mm' (as in
// due-core.js), check true/false, image { file, name, iw, ih } or null.
//
// A live list ({ type: 'dblist', title, from: [database names], views, view })
// has no rows of its own: mergeDbs() joins databases from all boards into the
// same { fields, rows } shape, with fields and options matched by name.

import { formatNumber, parseNumber } from './formula.js';
import { addDays, fmtDue, isoDate, parseDue } from './due-core.js';

export const FIELD_KINDS = [
  { key: 'text', label: 'Text', icon: 'type' },
  { key: 'number', label: 'Number', icon: 'hash' },
  { key: 'select', label: 'Status', icon: 'circle-dot' },
  { key: 'tags', label: 'Tags', icon: 'tags' },
  { key: 'date', label: 'Date', icon: 'calendar' },
  { key: 'check', label: 'Checkbox', icon: 'square-check' },
  { key: 'url', label: 'Link', icon: 'link' },
  { key: 'image', label: 'Image', icon: 'image' },
];
export const VIEW_KINDS = [
  { key: 'table', label: 'Table', icon: 'table-2' },
  { key: 'kanban', label: 'Kanban', icon: 'kanban' },
  { key: 'gallery', label: 'Gallery', icon: 'layout-grid' },
];
export const OPTION_COLORS = ['gray', 'yellow', 'pink', 'blue', 'green', 'purple'];
export const UNITS = ['', '%', '$', '€', '£', '¥', 'EGP'];
export const MAX_FIELDS = 40;
export const MAX_ROWS = 5000;
export const MAX_OPTIONS = 100;
const MAX_VIEWS = 20;
const MIN_W = 64;
const DEFAULT_FIELD_W = { text: 130, number: 100, select: 110, tags: 150, date: 104, check: 90, url: 170, image: 90 };

const sid = (p) => p + Math.random().toString(36).slice(2, 10);
const str = (v, max = 20000) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, max);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isKind = (k) => FIELD_KINDS.some((x) => x.key === k);
export const kindOf = (k) => FIELD_KINDS.find((x) => x.key === k) || FIELD_KINDS[0];
export const viewKind = (k) => VIEW_KINDS.find((x) => x.key === k) || VIEW_KINDS[0];
export const hasOptions = (f) => f.kind === 'select' || f.kind === 'tags';

// ---------- making things ----------

export const newOption = (name, i = 0) => ({ id: sid('o'), name, color: OPTION_COLORS[i % OPTION_COLORS.length] });

export function newField(kind, name, props = {}) {
  return { id: sid('f'), name, kind, w: DEFAULT_FIELD_W[kind] || 150, ...(kind === 'select' || kind === 'tags' ? { options: [] } : {}), ...props };
}

export const emptyValue = (f) => ({ text: '', url: '', check: false, tags: [] }[f.kind] ?? null);

export const newRow = (v = {}) => ({ id: sid('r'), v, at: Date.now() });

export function newView(kind, name = viewKind(kind).label, props = {}) {
  return { id: sid('v'), name, kind, filters: [], sort: [], hidden: [], ...props };
}

const statusField = (name = 'Status', names = ['To do', 'Doing', 'Done']) => newField('select', name, {
  options: names.map((n, i) => ({ id: sid('o'), name: n, color: names.length === 3 ? ['gray', 'blue', 'green'][i] : OPTION_COLORS[i % OPTION_COLORS.length] })),
});

/** What a new database can start as. */
export const DB_PRESETS = [
  {
    key: 'blank', label: 'Blank', icon: 'database',
    build: () => ({ title: '', fields: [newField('text', 'Name', { main: true, w: 260 }), statusField(), newField('date', 'Date')] }),
  },
  {
    key: 'tasks', label: 'Tasks', icon: 'list-checks',
    build: () => ({
      title: 'Tasks',
      fields: [newField('text', 'Task', { main: true, w: 190 }), statusField(), statusField('Priority', ['Low', 'Medium', 'High', 'Urgent']), newField('date', 'Due'), newField('tags', 'Tags')],
      first: 'kanban',
    }),
  },
  {
    key: 'invoices', label: 'Invoices', icon: 'receipt',
    build: () => ({
      title: 'Invoices',
      fields: [newField('text', 'Invoice', { main: true, w: 130 }), newField('text', 'Client'), newField('number', 'Amount', { unit: '$' }), statusField('Status', ['Draft', 'Unpaid', 'Paid']), newField('date', 'Due')],
    }),
  },
  {
    key: 'reading', label: 'Reading list', icon: 'book-open',
    build: () => ({
      title: 'Reading list',
      fields: [newField('text', 'Title', { main: true, w: 170 }), newField('image', 'Cover'), newField('text', 'Author'), statusField('Status', ['To read', 'Reading', 'Finished']), newField('tags', 'Genre'), newField('number', 'Rating')],
      first: 'gallery',
    }),
  },
  {
    key: 'contacts', label: 'Contacts', icon: 'users',
    build: () => ({
      title: 'Contacts',
      fields: [newField('text', 'Name', { main: true, w: 150 }), newField('text', 'Company'), newField('text', 'Email', { w: 160 }), newField('text', 'Phone'), newField('tags', 'Tags')],
    }),
  },
];

/** The data of a new database, with one empty row to type in. */
export function newDb(preset = 'blank') {
  const p = (DB_PRESETS.find((x) => x.key === preset) || DB_PRESETS[0]).build();
  const group = p.fields.find((f) => f.kind === 'select');
  const views = [newView('table')];
  if (group) views.push(newView('kanban', 'Kanban', { group: group.id }));
  if (p.fields.some((f) => f.kind === 'image')) views.push(newView('gallery'));
  const first = views.find((v) => v.kind === p.first) || views[0];
  return { title: p.title, fields: p.fields, rows: [newRow()], views, view: first.id };
}

export const newDbList = () => { const v = newView('table'); return { title: '', all: false, from: [], views: [v], view: v.id }; };

/** Nothing has been put in yet, so the starting points can still be offered. */
export const isFreshDb = (it) => !str(it.title).trim() && it.rows.length <= 1 && it.fields.length === 3 && it.rows.every((r) => !r.note && it.fields.every((f) => isEmpty(f, r.v[f.id])));

// ---------- making saved data safe ----------

function cleanValue(f, v) {
  switch (f.kind) {
    case 'number': return typeof v === 'number' && Number.isFinite(v) ? v : null;
    case 'select': return typeof v === 'string' && f.options.some((o) => o.id === v) ? v : null;
    case 'tags': return Array.isArray(v) ? [...new Set(v.filter((x) => f.options.some((o) => o.id === x)))] : [];
    case 'date': return parseDue(v) ? v : null;
    case 'check': return v === true;
    case 'image': return isObj(v) && typeof v.file === 'string' && v.file ? { file: v.file, name: str(v.name, 200), iw: +v.iw || 0, ih: +v.ih || 0 } : null;
    default: return str(v);
  }
}

function cleanOptions(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : []).filter((o) => isObj(o) && typeof o.id === 'string' && o.id && !seen.has(o.id) && seen.add(o.id))
    .slice(0, MAX_OPTIONS).map((o) => ({ id: o.id, name: str(o.name, 80) || 'Option', color: OPTION_COLORS.includes(o.color) ? o.color : 'gray' }));
}

function cleanViews(it) {
  const seen = new Set();
  it.views = (Array.isArray(it.views) ? it.views : []).filter((v) => isObj(v) && typeof v.id === 'string' && !seen.has(v.id) && seen.add(v.id)).slice(0, MAX_VIEWS).map((v) => ({
    ...v,
    name: str(v.name, 60) || viewKind(v.kind).label,
    kind: viewKind(v.kind).key,
    filters: (Array.isArray(v.filters) ? v.filters : []).filter((f) => isObj(f) && typeof f.field === 'string' && FILTERS[f.op]).slice(0, 30),
    sort: (Array.isArray(v.sort) ? v.sort : []).filter((s) => isObj(s) && typeof s.field === 'string').slice(0, 5).map((s) => ({ field: s.field, dir: s.dir === -1 ? -1 : 1 })),
    hidden: (Array.isArray(v.hidden) ? v.hidden : []).filter((x) => typeof x === 'string'),
  }));
  if (!it.views.length) it.views = [newView('table')];
  if (!it.views.some((v) => v.id === it.view)) it.view = it.views[0].id;
}

/** Make a database or live list safe to render, whatever was saved. */
export function normalizeDb(it) {
  it.title = str(it.title, 200);
  if (it.type === 'dblist') {
    it.all = it.all === true;
    it.from = [...new Set((Array.isArray(it.from) ? it.from : []).filter((x) => typeof x === 'string'))].slice(0, 100);
    cleanViews(it);
    return it;
  }
  const seen = new Set();
  it.fields = (Array.isArray(it.fields) ? it.fields : []).filter((f) => isObj(f) && typeof f.id === 'string' && f.id && !seen.has(f.id) && seen.add(f.id)).slice(0, MAX_FIELDS).map((f) => {
    const kind = isKind(f.kind) ? f.kind : 'text';
    return {
      id: f.id, name: str(f.name, 80), kind, w: Math.max(MIN_W, Math.min(800, Math.round(+f.w) || DEFAULT_FIELD_W[kind])),
      ...(f.main ? { main: true } : {}), ...(kind === 'number' && UNITS.includes(f.unit) && f.unit ? { unit: f.unit } : {}),
      ...(kind === 'select' || kind === 'tags' ? { options: cleanOptions(f.options) } : {}),
    };
  });
  let main = it.fields.find((f) => f.main && f.kind === 'text') || it.fields.find((f) => f.kind === 'text');
  if (!main) { main = newField('text', 'Name', { w: 220 }); it.fields.unshift(main); }
  it.fields.forEach((f) => { if (f !== main) delete f.main; });
  main.main = true;
  if (it.fields[0] !== main) it.fields = [main, ...it.fields.filter((f) => f !== main)];
  const ids = new Set();
  it.rows = (Array.isArray(it.rows) ? it.rows : []).filter(isObj).slice(0, MAX_ROWS).map((r) => {
    let id = str(r.id, 60);
    while (!id || ids.has(id)) id = sid('r');
    ids.add(id);
    const from = isObj(r.v) ? r.v : {};
    const v = {};
    for (const f of it.fields) { const x = cleanValue(f, from[f.id]); if (!isEmpty(f, x)) v[f.id] = x; }
    const out = { id, v, at: +r.at || 0 };
    if (typeof r.k === 'string' && r.k) out.k = r.k.slice(0, 500); // what it was in a request's answer
    if (isObj(r.note) && (r.note.text || r.note.html)) out.note = { text: str(r.note.text, 100000), ...(typeof r.note.html === 'string' ? { html: r.note.html } : {}) };
    return out;
  });
  cleanViews(it);
  cleanLink(it);
  return it;
}

/** Which request fills a database, and how: see request-rows.js. */
function cleanLink(it) {
  const l = it.link;
  if (l === undefined) return;
  if (!isObj(l) || typeof l.request !== 'string' || typeof l.list !== 'string') { delete it.link; return; }
  it.link = {
    request: l.request, list: l.list.slice(0, 2000), key: typeof l.key === 'string' ? l.key : null,
    map: (Array.isArray(l.map) ? l.map : []).filter((m) => isObj(m) && typeof m.p === 'string' && it.fields.some((f) => f.id === m.f)).slice(0, MAX_FIELDS).map((m) => ({ f: m.f, p: m.p })),
    gone: l.gone === true, at: +l.at || 0,
  };
}

export const currentView = (it) => it.views.find((v) => v.id === it.view) || it.views[0];

// ---------- reading values ----------

export function isEmpty(f, v) {
  if (f.kind === 'check') return v !== true;
  if (f.kind === 'tags') return !Array.isArray(v) || !v.length;
  if (f.kind === 'text' || f.kind === 'url') return !String(v ?? '').trim();
  return v == null || v === '';
}

export const optionOf = (f, id) => (f.options || []).find((o) => o.id === id) || null;
export const optionNamed = (f, name) => { const n = String(name).trim().toLowerCase(); return (f.options || []).find((o) => o.name.trim().toLowerCase() === n) || null; };

/** A number with its unit: "$1,200", "45%". */
export function fmtNumber(v, unit = '') {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '';
  if (unit === '%') return `${formatNumber(v, { group: true })}%`;
  if (unit) return formatNumber(v, { cur: unit, dec: Number.isInteger(v) ? 0 : 2 });
  return formatNumber(v, { group: Math.abs(v) >= 10000 });
}

/** A value as shown. `plain` writes dates in full, for exports and search, where "Tomorrow" would go stale. */
export function valueText(f, v, plain = false) {
  if (isEmpty(f, v)) return '';
  switch (f.kind) {
    case 'number': return fmtNumber(v, f.unit);
    case 'select': { const o = optionOf(f, v); return o ? o.name : ''; }
    case 'tags': return v.map((id) => optionOf(f, id)).filter(Boolean).map((o) => o.name).join(', ');
    case 'date': {
      if (!plain) return fmtDue(v);
      const p = parseDue(v);
      return p ? p.date + (p.time ? ` ${p.time}` : '') : '';
    }
    case 'check': return '✓';
    case 'image': return v.name || 'Image';
    default: return String(v);
  }
}

export const rowName = (src, row) => { const m = src.fields.find((f) => f.main) || src.fields[0]; return m ? String(row.v[m.id] || '').trim() : ''; };

const MONTHS = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i;
const SLASHED = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})(?:,?\s+(\d{1,2}):(\d\d)(?::\d\d)?\s*([ap]m)?)?$/i;
let local = null;
/** How this PC writes dates: true when the day comes first. */
const dayFirstHere = () => (local ??= new Intl.DateTimeFormat(undefined).formatToParts(new Date(2026, 11, 31)).find((p) => p.type === 'day' || p.type === 'month').type === 'day');
/** Whether the days come first in a column of dates like 31/12/2026. One day above 12 settles it; otherwise it's as this PC does it. */
export function dayFirst(list) {
  for (const t of list) { const m = SLASHED.exec(String(t ?? '').trim()); if (m && +m[1] > 12) return true; if (m && +m[3] > 12) return false; }
  return dayFirstHere();
}

/** A date from text people type: ISO dates, dates with a month name, and 31/12/2026 in the order `first` says (true: the day first). */
export function parseDay(text, first = null) {
  const s = String(text ?? '').trim();
  const sl = SLASHED.exec(s);
  if (sl) {
    const [d, m] = (first ?? dayFirst([s])) ? [sl[1], sl[3]] : [sl[3], sl[1]];
    const hour = sl[5] ? (sl[7] ? (+sl[5] % 12) + (/p/i.test(sl[7]) ? 12 : 0) : +sl[5]) : null;
    const midnight = hour === 0 && sl[6] === '00'; // spreadsheets add it to plain dates
    return parseDay(`${sl[4]}-${m}-${d}${hour === null || midnight ? '' : ` ${hour}:${sl[6]}`}`);
  }
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d\d))?/.exec(s);
  if (iso) {
    const p2 = (x) => x.padStart(2, '0');
    const v = `${iso[1]}-${p2(iso[2])}-${p2(iso[3])}${iso[4] ? `T${p2(iso[4])}:${iso[5]}` : ''}`;
    return parseDue(v) ? v : null;
  }
  if (!MONTHS.test(s) || !/\d{4}/.test(s) || s.length > 40) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : isoDate(new Date(t));
}

const TRUE_RE = /^\s*(true|yes|y|x|1|✓|✔|done|\[x\])\s*$/i;

/**
 * The value for text typed or pasted into a field, or undefined when the text
 * doesn't fit. Options that don't exist are made when `add` is true.
 */
export function parseValue(f, text, add = false, first = null) {
  const s = String(text ?? '').trim();
  const option = (name) => {
    const had = optionNamed(f, name);
    if (had || !add || f.options.length >= MAX_OPTIONS) return had;
    const o = newOption(name.slice(0, 80), f.options.length);
    f.options.push(o);
    return o;
  };
  if (f.kind === 'check') return TRUE_RE.test(s);
  if (!s) return emptyValue(f);
  switch (f.kind) {
    case 'number': {
      const own = f.unit && f.unit.length > 1 ? s.replace(new RegExp(`^${f.unit}\\s*|\\s*${f.unit}$`, 'i'), '') : s;
      const n = parseNumber(own);
      if (!n) return undefined;
      return n.f.pct ? +(n.v * 100).toPrecision(12) : n.v;
    }
    case 'select': { const o = option(s); return o ? o.id : undefined; }
    case 'tags': { const l = s.split(/\s*[,;]\s*/).filter(Boolean).map(option).filter(Boolean).map((o) => o.id); return l.length ? [...new Set(l)] : undefined; }
    case 'date': return parseDay(s, first) || undefined;
    case 'image': return undefined;
    default: return String(text);
  }
}

/** http(s) and mail addresses only. "example.com" gets its https://. */
export function safeUrl(v) {
  let s = String(v || '').trim();
  if (/^[^\s@/:]+@[^\s@/]+\.[^\s@/]+$/.test(s)) s = `mailto:${s}`;
  else if (!/^[a-z][a-z0-9+.-]*:/i.test(s) && /^[^\s/]+\.[^\s]{2,}/.test(s)) s = `https://${s}`;
  try { const u = new URL(s); return ['http:', 'https:', 'mailto:'].includes(u.protocol) ? u.href : null; } catch { return null; }
}

// ---------- filters ----------

/** op -> [label, what it needs: null | 'text' | 'number' | 'option' | 'date'] */
export const FILTERS = {
  contains: ['contains', 'text'],
  is: ['is', 'text'],
  isnt: ['is not', 'text'],
  eq: ['=', 'number'],
  neq: ['≠', 'number'],
  gt: ['is more than', 'number'],
  lt: ['is less than', 'number'],
  opt: ['is', 'option'],
  notopt: ['is not', 'option'],
  has: ['has', 'option'],
  hasnt: ['doesn\'t have', 'option'],
  on: ['is on', 'date'],
  before: ['is before', 'date'],
  after: ['is after', 'date'],
  past: ['is in the past', null],
  today: ['is today', null],
  week: ['is in the next 7 days', null],
  month: ['is this month', null],
  checked: ['is checked', null],
  unchecked: ['is not checked', null],
  empty: ['is empty', null],
  filled: ['is not empty', null],
};
export const filterOps = (kind) => ({
  number: ['eq', 'neq', 'gt', 'lt', 'empty', 'filled'],
  select: ['opt', 'notopt', 'empty', 'filled'],
  tags: ['has', 'hasnt', 'empty', 'filled'],
  date: ['on', 'before', 'after', 'past', 'today', 'week', 'month', 'empty', 'filled'],
  check: ['checked', 'unchecked'],
  image: ['filled', 'empty'],
}[kind] || ['contains', 'is', 'isnt', 'empty', 'filled']);

const needs = (op) => FILTERS[op][1];

/** Filters that do something: one still waiting for its value, or for a field that's gone, hides nothing. */
export function activeFilters(src, view) {
  return view.filters.filter((f) => {
    const field = src.fields.find((x) => x.id === f.field);
    if (!field || !filterOps(field.kind).includes(f.op)) return false;
    const n = needs(f.op);
    if (!n) return true;
    if (n === 'option') return !!optionOf(field, f.value);
    if (n === 'number') return !!parseNumber(f.value);
    if (n === 'date') return !!parseDue(f.value);
    return !!String(f.value ?? '').trim();
  });
}

function passes(field, f, v, today) {
  const empty = isEmpty(field, v);
  const want = String(f.value ?? '').trim().toLowerCase();
  switch (f.op) {
    case 'empty': return empty;
    case 'filled': return !empty;
    case 'checked': return v === true;
    case 'unchecked': return v !== true;
    case 'contains': return String(v ?? '').toLowerCase().includes(want);
    case 'is': return String(v ?? '').trim().toLowerCase() === want;
    case 'isnt': return String(v ?? '').trim().toLowerCase() !== want;
    case 'opt': return v === f.value;
    case 'notopt': return v !== f.value;
    case 'has': return !empty && v.includes(f.value);
    case 'hasnt': return empty || !v.includes(f.value);
    case 'neq': return empty || v !== parseNumber(f.value).v;
    default:
  }
  if (empty) return false;
  if (field.kind === 'number') { const n = parseNumber(f.value).v; return f.op === 'eq' ? v === n : f.op === 'gt' ? v > n : v < n; }
  const day = v.slice(0, 10);
  const at = String(f.value || '').slice(0, 10);
  switch (f.op) {
    case 'on': return day === at;
    case 'before': return day < at;
    case 'after': return day > at;
    case 'past': return day < today;
    case 'today': return day === today;
    case 'week': return day >= today && day <= addDays(today, 7);
    case 'month': return day.slice(0, 7) === today.slice(0, 7);
    default: return true;
  }
}

/** Values a new row needs so it isn't filtered away at once. */
export function valuesFromFilters(src, view) {
  const v = {};
  if (view.any) return v;
  for (const f of activeFilters(src, view)) {
    const field = src.fields.find((x) => x.id === f.field);
    if (field.readOnly) continue;
    if (f.op === 'opt') v[field.id] = f.value;
    else if (f.op === 'has') v[field.id] = [...(v[field.id] || []), f.value];
    else if (f.op === 'is') v[field.id] = String(f.value).trim();
    else if (f.op === 'eq') v[field.id] = parseNumber(f.value).v;
    else if (f.op === 'checked') v[field.id] = true;
    else if (f.op === 'on') v[field.id] = f.value.slice(0, 10);
    else if (f.op === 'today' || f.op === 'week' || f.op === 'month') v[field.id] = isoDate();
  }
  return v;
}

// ---------- sorting ----------

const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Order of two values of a field. Empty ones go last whichever way it's sorted. */
export function compareValues(f, a, b, dir = 1) {
  if (f.kind === 'check') return ((a === true) - (b === true)) * dir;
  const ea = isEmpty(f, a);
  const eb = isEmpty(f, b);
  if (ea || eb) return ea - eb;
  if (f.kind === 'number') return (a - b) * dir;
  if (f.kind === 'select') return (f.options.findIndex((o) => o.id === a) - f.options.findIndex((o) => o.id === b)) * dir;
  if (f.kind === 'date') return (a < b ? -1 : a > b ? 1 : 0) * dir;
  return coll.compare(valueText(f, a, true), valueText(f, b, true)) * dir;
}

/** The rows a view shows, in order. Rows whose id is in `keep` stay in whatever the filters say. */
export function viewRows(src, view, keep = null) {
  const today = isoDate();
  const filters = activeFilters(src, view).map((f) => [src.fields.find((x) => x.id === f.field), f]);
  let rows = src.rows;
  if (filters.length) {
    const ok = (r) => ([field, f]) => passes(field, f, r.v[field.id], today);
    rows = rows.filter((r) => (keep && keep.has(r.id)) || (view.any ? filters.some(ok(r)) : filters.every(ok(r))));
  }
  const sort = view.sort.map((s) => [src.fields.find((x) => x.id === s.field), s.dir]).filter(([f]) => f);
  if (!sort.length) return rows;
  return rows.map((r, i) => [r, i]).sort((a, b) => {
    for (const [f, dir] of sort) { const d = compareValues(f, a[0].v[f.id], b[0].v[f.id], dir); if (d) return d; }
    return a[1] - b[1];
  }).map(([r]) => r);
}

/** Fields a view shows, the name first. */
export const shownFields = (src, view) => src.fields.filter((f) => f.main || !view.hidden.includes(f.id));

/** The field a Kanban view makes its columns from, or null. */
export const groupField = (src, view) => src.fields.find((f) => f.id === view.group && f.kind === 'select') || src.fields.find((f) => f.kind === 'select') || null;

/** Kanban columns: [{ option | null, rows }]. The one without a status shows only when it has rows. */
export function groupRows(src, view, rows) {
  const f = groupField(src, view);
  if (!f) return [];
  const by = new Map(f.options.map((o) => [o.id, []]));
  const none = [];
  for (const r of rows) (by.get(r.v[f.id]) || none).push(r);
  return [...(none.length || !f.options.length ? [{ option: null, rows: none }] : []), ...f.options.map((o) => ({ option: o, rows: by.get(o.id) }))];
}

// ---------- the line under a table ----------

export const SUMS = { sum: 'Sum', avg: 'Average', min: 'Min', max: 'Max', filled: 'Filled', unique: 'Different', checked: 'Checked', first: 'Earliest', last: 'Latest' };
export const sumsFor = (kind) => ({ number: ['sum', 'avg', 'min', 'max', 'filled'], check: ['checked'], date: ['first', 'last', 'filled'] }[kind] || ['filled', 'unique']);

export function summarize(f, rows, sum) {
  if (!sumsFor(f.kind).includes(sum)) return null;
  const vals = rows.map((r) => r.v[f.id]).filter((v) => !isEmpty(f, v));
  const pct = (n) => (rows.length ? `${Math.round((n / rows.length) * 100)}%` : '–');
  const round = (n) => +n.toPrecision(12);
  let text = '–';
  if (sum === 'filled') text = String(vals.length);
  else if (sum === 'checked') text = pct(vals.length);
  else if (sum === 'unique') text = String(new Set(vals.flatMap((v) => (Array.isArray(v) ? v : [String(v).trim().toLowerCase()]))).size);
  else if (vals.length && f.kind === 'date') { const s = [...vals].sort(); text = valueText(f, sum === 'first' ? s[0] : s[s.length - 1]); }
  else if (vals.length) {
    const total = vals.reduce((a, b) => a + b, 0);
    const n = sum === 'sum' ? total : sum === 'avg' ? total / vals.length : vals.reduce((a, b) => (sum === 'min' ? Math.min(a, b) : Math.max(a, b)));
    text = fmtNumber(sum === 'avg' ? Math.round(n * 100) / 100 : round(n), f.unit);
  }
  return { label: SUMS[sum], text };
}

// ---------- changing fields ----------

/** Changes a field's kind and carries its values over. Those that don't fit are dropped; returns how many. */
export function setFieldKind(it, fieldId, kind) {
  const i = it.fields.findIndex((f) => f.id === fieldId);
  const old = it.fields[i];
  if (!old || old.main || old.kind === kind || !isKind(kind)) return 0;
  const next = newField(kind, old.name, { id: old.id, w: old.w });
  if (hasOptions(next) && hasOptions(old)) next.options = old.options;
  let lost = 0;
  for (const r of it.rows) {
    const v = r.v[old.id];
    if (isEmpty(old, v)) { delete r.v[old.id]; continue; }
    let to;
    if (kind === 'tags' && old.kind === 'select') to = [v];
    else if (kind === 'select' && old.kind === 'tags') to = v[0];
    else if (old.kind === 'image' || kind === 'image') to = undefined;
    else if (kind === 'check') to = old.kind === 'number' ? v !== 0 : TRUE_RE.test(valueText(old, v, true));
    else if (kind === 'number' && old.kind === 'check') to = 1;
    else to = parseValue(next, old.kind === 'check' ? 'Yes' : old.kind === 'number' && kind !== 'number' ? fmtNumber(v, old.unit) : valueText(old, v, true), true);
    if (to === undefined || isEmpty(next, to)) { delete r.v[old.id]; lost++; } else r.v[old.id] = to;
  }
  it.fields[i] = next;
  dropFieldRules(it, fieldId, next);
  return lost;
}

/** Removes filters, sums and grouping that no longer fit a field (or a field that's gone). */
function dropFieldRules(it, fieldId, field = null) {
  for (const v of it.views) {
    v.filters = v.filters.filter((f) => f.field !== fieldId || (field && filterOps(field.kind).includes(f.op) && FILTERS[f.op][1] !== 'option'));
    if (v.sums && v.sums[fieldId] && !(field && sumsFor(field.kind).includes(v.sums[fieldId]))) delete v.sums[fieldId];
    if (v.group === fieldId && !(field && field.kind === 'select')) delete v.group;
    if (!field) { v.sort = v.sort.filter((s) => s.field !== fieldId); v.hidden = v.hidden.filter((x) => x !== fieldId); if (v.cover === fieldId) delete v.cover; }
  }
}

export function removeField(it, fieldId) {
  const f = it.fields.find((x) => x.id === fieldId);
  if (!f || f.main) return false;
  it.fields = it.fields.filter((x) => x !== f);
  for (const r of it.rows) delete r.v[fieldId];
  dropFieldRules(it, fieldId);
  return true;
}

export function removeOption(it, field, optionId) {
  field.options = field.options.filter((o) => o.id !== optionId);
  for (const r of it.rows) {
    const v = r.v[field.id];
    if (v === optionId) delete r.v[field.id];
    else if (Array.isArray(v) && v.includes(optionId)) { const next = v.filter((x) => x !== optionId); if (next.length) r.v[field.id] = next; else delete r.v[field.id]; }
  }
  for (const v of it.views) v.filters = v.filters.filter((f) => f.field !== field.id || f.value !== optionId);
}

// ---------- text, exports and size ----------

/** Header and rows of a view as text, for exports. `view` null means every field and row. */
export function dbGrid(src, view = null) {
  const fields = view ? shownFields(src, view) : src.fields;
  const rows = view ? viewRows(src, view) : src.rows;
  return { fields, rows, head: fields.map((f) => f.name || 'Untitled'), body: rows.map((r) => fields.map((f) => valueText(f, r.v[f.id], true))) };
}

/** Plain text for search and AI: tab-separated rows, then the notes inside them. */
export function dbText(it) {
  if (it.type === 'dblist') return str(it.title, 200) || 'Live list';
  const src = { fields: Array.isArray(it.fields) ? it.fields : [], rows: Array.isArray(it.rows) ? it.rows : [] };
  const flat = (s) => s.replace(/[\t\n]+/g, ' ');
  const { head, body } = dbGrid(src);
  const lines = body.filter((r) => r.some(Boolean)).map((r) => r.map(flat).join('\t'));
  const notes = src.rows.filter((r) => r.note && String(r.note.text || '').trim()).map((r) => `${rowName(src, r) || 'Untitled'}: ${r.note.text.trim()}`);
  return [str(it.title, 200), lines.length ? head.map(flat).join('\t') : '', ...lines, ...notes].filter(Boolean).join('\n');
}

/** Rough height on the canvas. */
export function dbHeight(it) {
  const n = Array.isArray(it.rows) ? it.rows.length : 6;
  const v = Array.isArray(it.views) ? it.views.find((x) => x.id === it.view) || it.views[0] : null;
  if (v && v.kind === 'kanban') return 150 + Math.min(12, Math.ceil(n / 2)) * 58;
  if (v && v.kind === 'gallery') return 120 + Math.ceil(Math.min(n, 50) / 3) * 190;
  return 160 + Math.min(n, 50) * 36;
}

// ---------- tables ----------

const URL_RE = /^https?:\/\/\S+$/i;

/**
 * A database from a table: grid is text (or true/false) with the header first.
 * ids are the column ids to keep, so charts of the table go on working.
 */
export function dbFromGrid(grid, { ids = [], checks = [] } = {}) {
  const head = grid[0] || [];
  const body = grid.slice(1).filter((r) => r.some((v) => v === true || (v !== false && String(v ?? '').trim())));
  const first = [];
  const cols = head.map((name, i) => {
    const vals = body.map((r) => r[i]).filter((v) => typeof v === 'boolean' || String(v ?? '').trim());
    const text = vals.map((v) => String(v).trim());
    first[i] = dayFirst(text);
    let kind = 'text';
    let unit = '';
    if (checks[i] || (vals.length && vals.every((v) => typeof v === 'boolean'))) kind = 'check';
    else if (text.length && text.every((s) => parseDay(s, first[i]) && s.length < 32)) kind = 'date';
    else if (text.length && text.every((s) => parseNumber(s))) {
      kind = 'number';
      const f = parseNumber(text[0]).f;
      unit = f.pct ? '%' : UNITS.includes(f.cur) ? f.cur : '';
    } else if (text.length && text.every((s) => URL_RE.test(s))) kind = 'url';
    // Few different values that repeat, or a column whose name says so.
    else if (text.length >= 4 && new Set(text.map((s) => s.toLowerCase())).size <= Math.min(8, /^(status|stage|state|priority|type|category)$/i.test(String(name).trim()) ? text.length - 1 : text.length / 2) && text.every((s) => s.length <= 30 && !s.includes('\n'))) kind = 'select';
    return newField(kind, String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || `Field ${i + 1}`, { ...(ids[i] ? { id: ids[i] } : {}), ...(unit ? { unit } : {}) });
  });
  let main = cols.find((f) => f.kind === 'text');
  // Every table needs a name for its rows. If no column is plain text, the first one that can be becomes it.
  if (!main) { main = cols.find((f) => f.kind === 'select' || f.kind === 'url'); if (main) { main.kind = 'text'; delete main.options; } }
  const rows = body.slice(0, MAX_ROWS).map((r) => {
    const v = {};
    cols.forEach((f, i) => {
      const x = f.kind === 'check' ? r[i] === true || TRUE_RE.test(String(r[i])) : parseValue(f, r[i], true, first[i]);
      if (x !== undefined && !isEmpty(f, x)) v[f.id] = x;
    });
    return newRow(v);
  });
  if (main) { main.main = true; main.w = Math.max(main.w, 200); }
  const group = cols.find((f) => f.kind === 'select');
  const views = [newView('table'), ...(group ? [newView('kanban', 'Kanban', { group: group.id })] : [])];
  return normalizeDb({ type: 'db', title: '', fields: cols, rows, views, view: views[0].id });
}

// ---------- live lists ----------

const nameKey = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
export const dbKey = nameKey;
export const BOARD_FIELD = 'board:';

/**
 * Joins databases into one. `list` is [{ boardId, board, db }]. Fields with the
 * same name and kind become one, and so do options with the same name. Each row
 * has `src: { boardId, board, dbId, rowId }`, and a Board field says where it's from.
 */
export function mergeDbs(list, keep = null) {
  const fields = [];
  const at = new Map();
  const main = { id: 'main', name: '', kind: 'text', main: true, w: 150 };
  fields.push(main);
  const board = { id: BOARD_FIELD, name: 'Board', kind: 'select', w: 110, options: [], readOnly: true };
  const rows = [];
  for (const { boardId, board: title, db } of list) {
    const map = db.fields.map((f) => {
      if (f.main) { if (!main.name) main.name = f.name; return [f, main]; }
      const key = `${f.kind}:${nameKey(f.name)}`;
      let to = at.get(key);
      if (!to) {
        to = { id: key, name: f.name, kind: f.kind, w: f.w, ...(f.unit ? { unit: f.unit } : {}), ...(hasOptions(f) ? { options: [] } : {}) };
        at.set(key, to);
        fields.push(to);
      } else if ((to.unit || '') !== (f.unit || '')) delete to.unit; // amounts in different currencies aren't one
      if (hasOptions(f)) for (const o of f.options) if (!to.options.some((x) => x.id === nameKey(o.name))) to.options.push({ id: nameKey(o.name), name: o.name, color: o.color });
      return [f, to];
    });
    if (!board.options.some((o) => o.id === boardId)) board.options.push({ id: boardId, name: title || 'Untitled', color: OPTION_COLORS[(board.options.length + 3) % OPTION_COLORS.length] });
    for (const r of db.rows) {
      const v = { [BOARD_FIELD]: boardId };
      for (const [f, to] of map) {
        const x = r.v[f.id];
        if (isEmpty(f, x)) continue;
        if (f.kind === 'select') { const o = optionOf(f, x); if (o) v[to.id] = nameKey(o.name); }
        else if (f.kind === 'tags') v[to.id] = [...new Set(x.map((id) => optionOf(f, id)).filter(Boolean).map((o) => nameKey(o.name)))];
        else v[to.id] = x;
      }
      // Empty rows are only there to be typed in, so they show only when they're in `keep`.
      const id = `${boardId}/${db.id}/${r.id}`;
      if (Object.keys(v).length === 1 && !r.note && !(keep && keep.has(id))) continue;
      rows.push({ id, v, at: r.at, ...(r.note ? { note: r.note } : {}), src: { boardId, board: title || 'Untitled', dbId: db.id, rowId: r.id } });
    }
  }
  if (!main.name) main.name = 'Name';
  fields.splice(1, 0, board);
  return { fields, rows };
}

/** The field of a database that a field of the joined list stands for, or null when it has none. */
export function fieldIn(db, field) {
  if (field.main) return db.fields.find((f) => f.main) || null;
  return db.fields.find((f) => !f.main && `${f.kind}:${nameKey(f.name)}` === field.id) || null;
}

/** A value of the joined list as the database stores it. Options are matched by name, and made if they're new there. */
export function valueIn(own, field, v) {
  const option = (id) => {
    const o = optionOf(field, id);
    if (!o) return null;
    let had = optionNamed(own, o.name);
    if (!had && own.options.length < MAX_OPTIONS) { had = { id: sid('o'), name: o.name, color: o.color }; own.options.push(had); }
    return had ? had.id : null;
  };
  if (field.kind === 'select') return v ? option(v) : null;
  if (field.kind === 'tags') return (v || []).map(option).filter(Boolean);
  return v;
}

// ---------- for charts ----------

/** Fields and rows as charts read them (readTable in chart-data.js). Tags stay lists: a row counts under each of its tags. */
export function dbForChart(src, view = null) {
  const fields = src.fields.filter((f) => f.kind !== 'image');
  const rows = view ? viewRows(src, view) : src.rows;
  const value = (f, v) => {
    if (f.kind === 'check') return v === true;
    if (isEmpty(f, v)) return '';
    if (f.kind === 'number') return String(v);
    if (f.kind === 'date') return v.slice(0, 10);
    if (f.kind === 'tags') return v.map((id) => optionOf(f, id)).filter(Boolean).map((o) => o.name);
    return valueText(f, v, true).replace(/\s+/g, ' ').trim();
  };
  return {
    cols: fields.map((f, i) => ({ id: f.id, kind: f.kind === 'number' || f.kind === 'check' || f.kind === 'date' || f.kind === 'tags' ? f.kind : 'text', name: f.name || `Field ${i + 1}`, ...(f.unit ? { unit: f.unit } : {}) })),
    rows: rows.filter((r) => fields.some((f) => !isEmpty(f, r.v[f.id]))).map((r) => fields.map((f) => value(f, r.v[f.id]))),
  };
}
