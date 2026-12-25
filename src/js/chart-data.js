// Numbers behind a chart, with no DOM. chart-draw.js turns the result into SVG
// and features/chart.js is the card, its menus and settings.
//
// A chart item:
//   { type: 'chart', table: <id of a table, database or live list> | null for its own numbers,
//     view: <a database view, for its filters>, kind (chart-types.js), labelCol: colId | null,
//     ys: [colId] (types with roles may hold null), group: colId | null, nameCol (point names),
//     agg (AGGS), by (PERIODS), sort: 'desc' | 'asc', goal, bins, title (unset = automatic),
//     palette, colors: { [series key]: 1..8 }, plain (no patterns), height,
//     data: { cols: [{ id, name, kind, unit }], rows: [[value]] } }
// With a source, `data` is a copy of the columns in use. It follows the source, and stays when
// that is deleted. Without one it's what was typed. Everything drawn is computed from it here.

import { toBool, isHeader, calcTable, shownRows } from './table-model.js';
import { parseNumber } from './formula.js';
import { chartType, isChartType } from './chart-types.js';

export const AGGS = [
  { key: 'none', label: 'Keep every row' },
  { key: 'sum', label: 'Add up' },
  { key: 'avg', label: 'Average' },
  { key: 'count', label: 'Count rows' },
  { key: 'max', label: 'Largest' },
  { key: 'min', label: 'Smallest' },
];
export const PALETTES = [
  { key: 'theme', label: 'Mixed' },
  { key: 'accent', label: 'Accent' },
  { key: 'gray', label: 'Gray' },
];
export const MAX_SERIES = 8;
const MAX_ROWS = 1000;
const MAX_BARS = 100;
const MAX_POINTS = 500;
export const CHART_H = 320;

/** Types whose numbers are slices of one total. */
export const isPie = (k) => isChartType(k) && chartType(k).fam === 'parts';

// ---------- reading the table ----------

/**
 * The only place charts read table cells: names from the header row, and each
 * body row's values in column order (text as shown, or true/false for checkboxes).
 */
export function readTable(it) {
  const cols = it.cols || [];
  const all = it.rows || [];
  const calc = calcTable(it);
  const head = all.length && isHeader(it, 0) ? all[0] : null;
  const value = (row, col) => (col.kind === 'check' && !calc.isFormula(row, col) ? toBool(row.cells && row.cells[col.id]) : calc.text(row, col).trim());
  return {
    cols: cols.map((c, i) => ({
      id: c.id, kind: c.kind || 'text', name: (head && calc.text(head, c).replace(/\s+/g, ' ').trim()) || `Column ${i + 1}`,
    })),
    rows: shownRows(it, calc).filter((r) => r !== head).map((r) => cols.map((c) => value(r, c))),
  };
}

/** A cell as a number, or null when it's empty or not a number. */
export function cellNumber(v) {
  if (typeof v === 'boolean') return v ? 1 : 0;
  const s = String(v ?? '').trim().replace(/[\u2212\u2013]/g, '-').replace(/[\u00a0\u202f]/g, ' ');
  if (!s) return null;
  const neg = /^\((.+)\)$/.exec(s); // (1,200) means -1,200 in accounting
  const t = neg ? neg[1] : s;
  const p = parseNumber(t);
  if (!p) return null;
  const n = p.f.pct ? +(p.v * 100).toPrecision(15) : p.v;
  return neg ? -n : n;
}

const ISO = /^\d{4}-\d{2}(-\d{2}( \d{2}:\d{2})?)?$/;
const MONTH = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(\s+'?\d{2,4})?$/i;
const PERIOD = /^((19|20)\d{2}([-/ ]?(q[1-4]|\d{1,2}))?|q[1-4]([-/ ]?(19|20)?\d{2})?|(week|day|month)\s*\d+)$/i;
const isTime = (v) => ISO.test(v) || MONTH.test(v) || PERIOD.test(v) || /^\d{1,2}[/.]\d{1,2}[/.](\d{2}|\d{4})$/.test(v);

/** What each column holds: { id, name, kind, i, numeric, time, filled, distinct, empty }. */
export function profile(src) {
  return src.cols.map((c, i) => {
    const vals = src.rows.flatMap((r) => r[i]).filter((v) => v !== '' && v != null);
    const nums = c.kind === 'check' ? [] : vals.map(cellNumber).filter((v) => v != null);
    const strs = vals.map(String);
    const years = nums.length === vals.length && nums.length > 1 && nums.every((n) => Number.isInteger(n) && n >= 1900 && n <= 2100);
    const time = c.kind !== 'check' && vals.length > 1 && (years || (strs.every(isTime) && !(c.kind === 'number' && !years)));
    return {
      ...c, i, time, filled: vals.length, distinct: new Set(strs).size,
      iso: time && strs.every((v) => /^\d{4}-\d{2}-\d{2}$/.test(v)),
      numeric: !time && nums.length > 0 && nums.length >= vals.length * 0.6,
    };
  });
}

// ---------- choosing ----------

/** A chart config for a table without AI, or { error }. */
export function defaultConfig(src) {
  const cols = profile(src);
  if (!src.rows.length || !cols.some((c) => c.filled)) return { error: 'This table is empty. Fill in some rows first.' };
  const nums = cols.filter((c) => c.numeric);
  const label = cols.find((c) => c.time) || cols.find((c) => !c.numeric && c.kind !== 'check' && c.filled) || null;
  if (!nums.length) {
    // No numbers: count how often each value appears, if any repeat.
    const rep = cols.find((c) => c.filled && c.distinct > 0 && c.distinct < c.filled && c.distinct <= 30);
    if (rep) return { kind: 'bar', labelCol: rep.id, ys: [], group: null, agg: 'count' };
    return { error: 'This table has no numbers to chart.' };
  }
  if (!label && nums.length >= 2) return { kind: 'scatter', labelCol: nums[0].id, ys: [nums[1].id], group: null, agg: 'none' };
  // Columns on a very different scale would flatten each other, so leave them out.
  const top = (c) => Math.max(0, ...src.rows.map((r) => Math.abs(cellNumber(r[c.i]) ?? 0)));
  const first = top(nums[0]);
  const ys = nums.filter((c) => { const t = top(c); return c === nums[0] || (first && t && t / first < 20 && first / t < 20); }).slice(0, 4);
  return {
    kind: label && label.time && src.rows.length > 2 ? 'line' : 'bar',
    labelCol: label ? label.id : null, ys: ys.map((c) => c.id), group: null,
    agg: label && label.distinct < label.filled ? 'sum' : 'none',
  };
}

/** A config with only known kinds and column ids, or null when nothing usable is left. */
export function validConfig(c, ids) {
  if (!c || typeof c !== 'object') return null;
  const has = (id) => typeof id === 'string' && ids.includes(id);
  const t = chartType(c.kind);
  const x = t.x !== null && has(c.labelCol) ? c.labelCol : null;
  const given = Array.isArray(c.ys) ? c.ys : [];
  let group = t.group && has(c.group) && c.group !== x ? c.group : null;
  let agg = AGGS.some((a) => a.key === c.agg) ? c.agg : 'none';
  if (t.agg === false || (t.roles && agg === 'count')) agg = 'none';
  let ys;
  if (t.roles) {
    ys = t.roles.map((_, i) => (has(given[i]) ? given[i] : null));
    const used = ys.filter(Boolean);
    if (new Set(used).size < used.length || ys.some((y, i) => !y && i < ys.length - (t.opt || 0))) return null;
  } else {
    ys = [...new Set(given.filter(has))].slice(0, t.one ? 1 : MAX_SERIES);
    if (group) ys = ys.slice(0, 1);
  }
  if ((t.needX || t.x === 'num' || t.x === 'date') && !x) return null;
  if (t.needGroup && !group) return null;
  if (group && t.agg !== false && agg === 'none') agg = 'sum';
  if (agg === 'count' ? !x && t.fam !== 'num' : !ys.some(Boolean)) return null;
  return { kind: t.key, labelCol: x, ys, group, agg };
}

/** The same choices for another type, moved to the columns that type needs. `more`: a type that takes several columns gets all that fit. */
export function fitConfig(kind, cur, src, { more = false } = {}) {
  const t = chartType(kind);
  const cols = profile(src);
  const was = chartType(cur.kind);
  const num = (id) => cols.some((c) => c.id === id && c.numeric);
  const nums = cols.filter((c) => c.numeric).map((c) => c.id);
  const dates = cols.filter((c) => c.kind === 'date' || (c.time && c.iso)).map((c) => c.id);
  const texts = cols.filter((c) => !c.numeric && c.filled);
  let x = cur.labelCol || null;
  let ys = (cur.ys || []).filter(Boolean);
  if (was.x === 'num' && t.x !== 'num') { if (x && num(x)) x = null; } // it was a number axis
  const spare = (list, not) => list.find((id) => !not.includes(id)) || null;
  if (t.x === null) x = null;
  else if (t.x === 'num') {
    if (!x || !num(x)) x = spare(nums, ys) || (ys.length > 1 ? ys.shift() : null);
  } else if (t.x === 'date') x = dates.includes(x) ? x : dates[0] || x;
  else if (!x && t.x === 'label') { const l = cols.find((c) => c.time) || texts.find((c) => c.kind !== 'check'); x = l ? l.id : null; }
  if (t.dates) {
    ys = dates.filter((id) => id !== x).slice(0, t.roles.length);
    if (dates.includes(x)) { const l = texts.find((c) => !dates.includes(c.id)); if (l) { x = l.id; ys = dates.slice(0, t.roles.length); } }
  } else {
    ys = ys.filter((id) => num(id) && id !== x);
    for (const id of nums) if (ys.length < (t.roles ? t.roles.length : 1) && !ys.includes(id) && id !== x) ys.push(id);
    if (t.roles) ys = ys.slice(0, t.roles.length);
    else if (t.one) ys = ys.slice(0, 1);
  }
  if (more && was.one && !t.one && !t.roles && t.fam === 'cat' && !cur.group && ys.length === 1) {
    const top = (id) => { const i = src.cols.findIndex((c) => c.id === id); return Math.max(0, ...src.rows.map((r) => Math.abs(cellNumber(r[i]) ?? 0))); };
    const first = top(ys[0]);
    ys = nums.filter((id) => { if (id === ys[0]) return true; const v = top(id); return id !== x && first && v && v / first < 20 && first / v < 20; }).slice(0, MAX_SERIES);
  }
  let group = t.group ? cur.group || null : null;
  if (group === x) group = null;
  if (t.needGroup && !group) { const g = texts.find((c) => c.id !== x && c.kind !== 'check'); group = g ? g.id : null; }
  let agg = cur.agg || 'none';
  if (t.agg === false || (t.roles && agg === 'count')) agg = 'none';
  if (agg === 'none' && t.fam === 'num') agg = nums.length ? 'sum' : 'count';
  if (agg === 'none' && !ys.length && !t.roles && t.agg !== false && x) agg = 'count';
  if (agg === 'none' && x && t.agg !== false) { const c = cols.find((k) => k.id === x); if (c && c.distinct < c.filled) agg = 'sum'; }
  return { kind: t.key, labelCol: x, ys, group, agg };
}

// ---------- keeping the copy of the data ----------

/** The columns a chart uses, as a copy of the table's data. */
export function pickData(it, src) {
  const want = [it.labelCol, ...(it.ys || []), it.group, it.nameCol].filter(Boolean);
  const idx = src.cols.map((c, i) => [c, i]).filter(([c]) => want.includes(c.id));
  return { cols: idx.map(([c]) => ({ ...c })), rows: src.rows.slice(0, MAX_ROWS).map((r) => idx.map(([, i]) => r[i])) };
}

/**
 * Copies the source's current values into the chart. True when something changed.
 * Numbers from other boards (`away`) stay out of the board's file: only this window has them.
 */
export function syncChart(it, src, { away = false } = {}) {
  const next = pickData(it, src.type ? readTable(src) : src);
  if (JSON.stringify(next) === JSON.stringify(dataOf(it) || null)) return false;
  if (away) { delete it.data; awayData.set(it.id, next); } else it.data = next;
  return true;
}

const awayData = new Map(); // chart id -> data of a live list
export const dataOf = (it) => it.data || awayData.get(it.id) || null;
/** Drops the numbers of one chart, or of all of them. */
export const forgetData = (id) => (id === undefined ? awayData.clear() : awayData.delete(id));

// ---------- the numbers to draw ----------

/** "$" in front or "%" behind, when all the plotted cells agree on it. */
function unitOf(cells) {
  let pre = null;
  let post = null;
  for (const v of cells) {
    if (typeof v === 'boolean') return { pre: '', post: '' };
    const s = String(v ?? '').trim();
    if (!s || cellNumber(s) == null) continue;
    const p = (/[$€£¥]/.exec(s) || [''])[0];
    const q = /%\s*\)?$/.test(s) ? '%' : '';
    if (pre == null) { pre = p; post = q; } else { if (pre !== p) pre = ''; if (post !== q) post = ''; }
  }
  return { pre: pre || '', post: post || '' };
}
/** Units of database fields come with the column, not with each value. */
const colUnit = (c) => (c && c.unit ? (c.unit === '%' ? { pre: '', post: '%' } : { pre: /^[A-Z]/i.test(c.unit) ? `${c.unit} ` : c.unit, post: '' }) : null);

/** Title used while the item has none of its own. */
function autoTitle(it, name) {
  const t = chartType(it.kind);
  const ys = (it.ys || []).filter(Boolean).slice(0, t.one ? 1 : undefined).map(name).filter(Boolean);
  const list = ys.length > 3 ? `${ys.length} columns` : ys.length > 1 ? `${ys.slice(0, -1).join(', ')} and ${ys[ys.length - 1]}` : ys[0];
  const x = t.x !== null && it.labelCol && name(it.labelCol);
  if (t.fam === 'xy') return ys.length && x ? `${ys[0]} and ${x}` : 'Chart';
  if (t.fam === 'span') return x || 'Timeline';
  const how = { count: 'Rows', avg: `Average ${list}`, max: `Largest ${list}`, min: `Smallest ${list}` }[it.agg];
  let s = (t.agg !== false && how) || list || 'Chart';
  if (x && t.key !== 'numtrend') s += ` by ${x}`;
  if (t.group && it.group && name(it.group)) s += x ? ` and ${name(it.group)}` : ` by ${name(it.group)}`;
  return s;
}

/**
 * What to draw:
 *   { kind, title, labels, series: [{ key, name, slot, values }], stacks, unit, notes }   'cat' types
 *   'parts' have one series and `slices: [{ key, name, slot, value, share }]`
 *   'xy' series have `points: [{ x, y, size, label }]`, plus xName, yName, xUnit
 *   'dist' types have `groups: [{ key, name, slot, values (sorted) }]` or `bins`
 *   'num' types have `value`, `goal`;  'span' types `spans: [{ name, from, to, slot }]`
 * or { error, title } when nothing can be plotted.
 */
export function buildModel(it) {
  const own = dataOf(it);
  const data = own && Array.isArray(own.cols) && Array.isArray(own.rows) ? own : { cols: [], rows: [] };
  const at = (id) => data.cols.findIndex((c) => c.id === id);
  const name = (id) => { const c = data.cols[at(id)]; return c ? c.name : ''; };
  const type = chartType(it.kind);
  const kind = type.key;
  const title = String(it.title || '').trim() || autoTitle({ ...it, kind }, name);
  const fail = (error) => ({ kind, title, error });
  const cfg = validConfig(it, data.cols.map((c) => c.id));
  if (!cfg) {
    if (!data.cols.length && it.table) return fail('The numbers for this chart aren\'t here yet.');
    const lost = [type.x === null ? null : it.labelCol, ...(it.ys || [])].filter(Boolean).some((id) => at(id) < 0);
    if (lost) return fail('A column this chart used is gone. Pick another in the chart settings.');
    return fail(needs(type));
  }
  const { labelCol: x, ys, group, agg } = cfg;
  if (!data.rows.length) return fail(it.table ? 'There are no rows yet.' : 'Type some numbers to see this chart.');
  const notes = [];
  // A row with several tags counts once under each of them.
  let rows = it.table ? data.rows : data.rows.filter((r) => r.some((v) => v !== '' && v != null)); // lines left empty in the builder
  if (!rows.length) return fail('Type some numbers to see this chart.');
  for (const id of [x, group]) {
    const i = id ? at(id) : -1;
    if (i >= 0 && rows.some((r) => Array.isArray(r[i]))) rows = rows.flatMap((r) => (Array.isArray(r[i]) ? (r[i].length ? r[i] : ['']).map((v) => { const c = [...r]; c[i] = v; return c; }) : [r]));
  }
  const num = (r, id) => cellNumber(r[at(id)]);
  const text = (r, id) => { const v = r[at(id)]; return typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v ?? '').replace(/\s+/g, ' ').trim() || 'No label'; };
  const used = ys.filter(Boolean);
  const same = used.map((y) => JSON.stringify(colUnit(data.cols[at(y)])));
  const unit = agg === 'count' ? { pre: '', post: '' }
    : used.length && same[0] !== 'null' && same[0] && same.every((s) => s === same[0]) ? colUnit(data.cols[at(used[0])])
      : unitOf(rows.flatMap((r) => used.map((y) => r[at(y)])));
  const k = { it, type, kind, title, cfg, x, ys, group, agg, rows, notes, num, text, at, name, unit, fail, data };
  k.goal = type.goal && Number.isFinite(+it.goal) && it.goal !== null && it.goal !== '' ? +it.goal : null;
  if (type.fam === 'xy') return pointModel(k);
  if (type.fam === 'dist') return spreadModel(k);
  if (type.fam === 'num') return numberModel(k);
  if (type.fam === 'span') return spanModel(k);
  return seriesModel(k);
}

/** What's missing, in words, when the choices don't make a chart yet. */
function needs(t) {
  if (t.dates) return 'A timeline needs a column of names and one of dates.';
  if (t.fam === 'xy') return t.roles ? 'A bubble chart needs three number columns.' : 'This chart needs a number column for each axis.';
  if (t.roles) return `This chart needs ${['no', 'one', 'two', 'three', 'four'][t.roles.length - (t.opt || 0)]} number columns: ${t.roles.join(', ').toLowerCase()}.`;
  if (t.needGroup) return 'This chart needs a column for each end: from and to.';
  if (t.x === 'date') return 'This chart needs a column of dates.';
  if (t.needX) return 'Pick a column for the labels and one with numbers.';
  return 'Pick a number column in the chart settings.';
}

const clean = (v) => Math.round(v * 1e9) / 1e9; // 0.1 + 0.2
const slots = (list) => list.map((s, i) => ({ ...s, slot: i }));
const sum = (list) => list.reduce((a, b) => a + (b || 0), 0);

// ---------- dates ----------

export const PERIODS = [
  { key: 'day', label: 'Day' }, { key: 'week', label: 'Week' }, { key: 'month', label: 'Month' }, { key: 'quarter', label: 'Quarter' }, { key: 'year', label: 'Year' },
];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const STAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;
const iso = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
const utc = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
export const dayNumber = (s) => Math.round(+utc(s) / 864e5);
export const dayText = (n) => iso(new Date(n * 864e5));

/** The period a date falls in, as a label that also sorts by date. */
function periodOf(day, by) {
  if (by === 'year') return day.slice(0, 4);
  if (by === 'month') return day.slice(0, 7);
  if (by === 'quarter') return `${day.slice(0, 4)}-Q${Math.ceil(+day.slice(5, 7) / 3)}`;
  if (by === 'week') { const n = dayNumber(day); return dayText(n - ((n + 3) % 7)); } // back to Monday
  return day;
}
/** Every period from the first to the last, so an empty month shows as empty. */
function periods(first, last, by) {
  const out = [];
  const step = by === 'week' ? 7 : by === 'day' ? 1 : by === 'month' ? 27 : by === 'quarter' ? 80 : 360;
  for (let n = dayNumber(first); n <= dayNumber(last) + (by === 'day' ? 0 : 370) && out.length <= MAX_POINTS; n += step) {
    const p = periodOf(dayText(n), by);
    if (p > periodOf(last, by)) break;
    if (out[out.length - 1] !== p) out.push(p);
  }
  const end = periodOf(last, by);
  if (!out.includes(end)) out.push(end);
  return out;
}

// ---------- labels × series ----------

const LIST = { many: 24, heat: 31, spark: 12 };

function seriesModel(k) {
  const { it, type, kind, title, x, ys, group, agg: asked, notes, num, text, at, name, unit, fail, goal } = k;
  let { rows } = k;
  let agg = asked;

  // Dates run in order, whatever the order of the rows.
  let by = null;
  let isDay = false;
  if (x) {
    const vals = rows.map((r) => r[at(x)]).filter((v) => v !== '' && v != null);
    isDay = vals.length > 0 && vals.every((v) => DAY.test(String(v)));
    if (isDay) {
      const dated = rows.filter((r) => r[at(x)]);
      if (dated.length < rows.length) { const n = rows.length - dated.length; notes.push(`${n} ${n === 1 ? 'row' : 'rows'} without a date left out`); }
      rows = dated.map((r, i) => [r, i]).sort((a, b) => (a[0][at(x)] < b[0][at(x)] ? -1 : a[0][at(x)] > b[0][at(x)] ? 1 : a[1] - b[1])).map(([r]) => r);
      if (kind === 'calendar') by = 'day';
      else if (PERIODS.some((p) => p.key === it.by)) by = it.by;
    } else if (type.x === 'date') return fail(`"${name(x)}" isn't a column of dates.`);
    else if (vals.length === rows.length && vals.length && vals.every((v) => STAMP.test(String(v)))) rows = [...rows].sort((a, b) => (a[at(x)] < b[at(x)] ? -1 : a[at(x)] > b[at(x)] ? 1 : 0));
  }
  if (by && agg === 'none') agg = 'sum';

  // One category per row, or one per different label.
  const labels = [];
  const keyed = new Map();
  if (by && kind !== 'calendar' && rows.length) {
    periods(String(rows[0][at(x)]), String(rows[rows.length - 1][at(x)]), by).forEach((p) => { keyed.set(p, labels.length); labels.push(p); });
  }
  const catOf = (r, i) => {
    if (agg === 'none') { labels.push(x ? text(r, x) : String(i + 1)); return labels.length - 1; }
    const l = by ? periodOf(String(r[at(x)]), by) : x ? text(r, x) : 'All rows';
    if (!keyed.has(l)) { keyed.set(l, labels.length); labels.push(l); }
    return keyed.get(l);
  };
  const series = [];
  const byKey = new Map();
  const add = (key, nm, c, v) => {
    let s = byKey.get(key);
    if (!s) { s = { key, name: nm, cells: [] }; byKey.set(key, s); series.push(s); }
    if (v !== undefined) (s.cells[c] ||= []).push(v);
  };
  if (!group) for (const y of agg === 'count' ? [] : ys) add(`s:${y}`, name(y), 0);
  rows.forEach((r, i) => {
    const c = catOf(r, i);
    if (group) {
      const g = text(r, group);
      const v = agg === 'count' ? 1 : num(r, ys[0]);
      add(`g:${g}`, g, c, v == null ? undefined : v);
    } else if (agg === 'count') add('count', 'Rows', c, 1);
    else for (const y of ys) { const v = num(r, y); if (v != null) add(`s:${y}`, name(y), c, v); }
  });
  const done = (list) => {
    if (!list || !list.length) return agg === 'count' || (by && agg === 'sum') ? 0 : null;
    if (agg === 'max') return Math.max(...list);
    if (agg === 'min') return Math.min(...list);
    const s = sum(list);
    return clean(agg === 'avg' ? s / list.length : s);
  };
  let out = series.map((s) => ({ key: s.key, name: s.name, values: labels.map((_, i) => done(s.cells[i])) }));
  if (!out.some((s) => s.values.some((v) => v != null))) {
    return fail(ys.length === 1 ? `"${name(ys[0])}" has no numbers to plot.` : 'These columns have no numbers to plot.');
  }

  /** Puts the labels in the order the chart asks for. */
  const order = (dir) => {
    const size = labels.map((_, i) => sum(out.map((s) => s.values[i])));
    const idx = labels.map((_, i) => i).sort((a, b) => (dir === 'asc' ? size[a] - size[b] : size[b] - size[a]) || a - b);
    const was = [...labels];
    idx.forEach((from, i) => { labels[i] = was[from]; });
    out = out.map((s) => ({ ...s, values: idx.map((i) => s.values[i]) }));
  };
  if (type.sort && (it.sort === 'desc' || it.sort === 'asc')) order(it.sort);
  const negative = out.some((s) => s.values.some((v) => v < 0));

  if (type.fam === 'parts') return partsModel({ ...k, labels, values: out[0].values, agg });

  const maxSeries = LIST[kind] || MAX_SERIES;
  if (out.length > maxSeries) {
    // Keep the biggest groups. Sums can be joined into "Other"; averages can't.
    const size = (s) => s.values.reduce((a, v) => a + Math.abs(v || 0), 0);
    const keep = new Set([...out].sort((a, b) => size(b) - size(a)).slice(0, maxSeries - 1));
    const rest = out.filter((s) => !keep.has(s));
    out = out.filter((s) => keep.has(s));
    if (!['sum', 'count', 'none'].includes(agg)) notes.push(`${rest.length} smaller groups left out`);
    else {
      out.push({
        key: 'other', name: `Other (${rest.length})`,
        values: labels.map((_, i) => { const v = rest.map((s) => s.values[i]).filter((n) => n != null); return v.length ? clean(sum(v)) : null; }),
      });
    }
  }
  const cap = type.lines || ['area', 'fullarea', 'stream', 'band'].includes(kind) ? MAX_POINTS : kind === 'calendar' ? 800 : MAX_BARS;
  const cut = (n, note = true) => {
    if (labels.length <= n) return;
    if (note) notes.push(`Showing the first ${n} of ${labels.length}`);
    labels.length = n;
    out.forEach((s) => { s.values.length = n; });
  };
  cut({ radar: 12, radial: 8, funnel: 12, pyramid: 12, tiles: 12, sankey: 12 }[kind] || cap);

  // Times of one day don't repeat the day, and days of one year not the year.
  if (labels.length > 1 && labels.every((l) => STAMP.test(l))) {
    const n = new Set(labels.map((l) => l.slice(0, 10))).size === 1 ? 11 : new Set(labels.map((l) => l.slice(0, 4))).size === 1 ? 5 : 0;
    labels.forEach((l, i) => { labels[i] = l.slice(n); });
  }

  const m = { kind, title, labels, series: slots(out), unit, notes, goal };
  switch (kind) {
    case 'full': case 'hfull': case 'fullarea': case 'stream':
      if (negative) return fail('This chart can\'t show negative numbers. Columns or bars can.');
      m.full = kind !== 'stream';
      m.stacks = true;
      break;
    case 'stacked': case 'hstacked': m.stacks = true; break;
    case 'area': m.stacks = out.length > 1 && !negative; break;
    case 'radar':
      if (labels.length < 3) return fail('A radar needs at least three labels.');
      if (negative) return fail('A radar can\'t show negative numbers. A dot plot can.');
      break;
    case 'radial': case 'funnel': case 'pyramid': case 'sankey':
      if (negative) return fail(`${type.label} charts can't show negative numbers.`);
      if (!out.some((s) => s.values.some((v) => v > 0))) return fail('Every value is zero or missing, so there is nothing to plot.');
      break;
    case 'slope': case 'bump':
      if (labels.length < 2) return fail('This chart needs at least two labels to compare.');
      if (kind === 'slope' && labels.length > 2) { // the first and the last
        m.labels = [labels[0], labels[labels.length - 1]];
        m.series.forEach((s) => { s.values = [s.values[0], s.values[s.values.length - 1]]; });
      }
      if (kind === 'bump') {
        const rank = m.series.map(() => []);
        labels.forEach((_, i) => {
          m.series.map((s, j) => [s.values[i], j]).filter(([v]) => v != null).sort((a, b) => b[0] - a[0] || a[1] - b[1]).forEach(([, j], pos) => { rank[j][i] = pos + 1; });
        });
        m.series.forEach((s, j) => { s.ranks = labels.map((_, i) => rank[j][i] || null); });
      }
      break;
    case 'pareto': {
      if (negative) return fail('This chart can\'t show negative numbers. Columns or bars can.');
      const total = sum(out[0].values);
      if (!total) return fail('Every value is zero or missing, so there is nothing to plot.');
      order('desc');
      let run = 0;
      m.labels = labels;
      m.series = [{ ...out[0], slot: 0 }];
      m.shares = out[0].values.map((v) => { const s = (v || 0) / total; run += s; return { share: s, upTo: run }; });
      break;
    }
    case 'diverge': case 'waterfall': case 'candle': {
      const up = { key: 'up', name: kind === 'waterfall' ? 'Added' : 'Up', slot: 0, values: [] };
      const down = { key: 'down', name: kind === 'waterfall' ? 'Taken away' : 'Down', slot: 1, values: [] };
      m.rows = m.series;
      m.series = kind === 'waterfall' ? [up, down, { key: 'total', name: 'Total', slot: 6, values: [] }] : [up, down];
      if (kind === 'waterfall') {
        let run = 0;
        m.steps = out[0].values.map((v) => { const from = run; run = clean(run + (v || 0)); return { v: v || 0, from, to: run }; });
        m.steps.push({ v: run, from: 0, to: run, total: true });
        m.labels = [...labels, 'Total'];
      }
      break;
    }
    case 'dumbbell': case 'range': case 'band': case 'butterfly': case 'bullet':
      m.series.forEach((s, i) => { s.role = type.roles[i]; });
      if (kind === 'butterfly' && negative) return fail('This chart can\'t show negative numbers. Bars can.');
      break;
    case 'combo':
      if (out.length < 2) return fail('Pick at least two value columns: the last one becomes the line.');
      break;
    case 'numtrend': {
      const v = out[0].values.map((n, i) => ({ n, i })).filter((q) => q.n != null);
      m.value = v[v.length - 1].n;
      m.at = labels[v[v.length - 1].i];
      if (v.length > 1) { m.before = v[v.length - 2].n; m.beforeAt = labels[v[v.length - 2].i]; }
      break;
    }
    case 'progress':
      if (goal == null) m.goal = unit.post === '%' ? 100 : niceTop(Math.max(...out[0].values.map((v) => v || 0)));
      break;
    default: break;
  }
  // Split rows that aren't there are nothing, not a gap in the numbers.
  if (m.stacks && !group && m.series.length > 1 && m.series.some((s) => s.values.includes(null))) notes.push('Missing values are stacked as zero');
  return m;
}

const niceTop = (v) => niceTicks(0, v > 0 ? v : 1, 4).hi;

// ---------- slices ----------

function partsModel({ type, kind, title, labels, values, unit, notes, agg, fail }) {
  if (values.some((v) => v < 0)) return fail('This chart can\'t show negative numbers. A bar chart can.');
  let parts = labels.map((l, i) => ({ key: `p:${l}`, name: l, value: values[i] })).filter((p) => p.value > 0);
  if (!parts.length) return fail('Every value is zero or missing, so there is nothing to plot.');
  if (agg === 'avg') notes.push('Parts compare averages');
  const max = type.mono ? 40 : MAX_SERIES;
  if (type.mono) parts.sort((a, b) => b.value - a.value);
  if (parts.length > max) {
    const keep = new Set([...parts].sort((a, b) => b.value - a.value).slice(0, max - 1));
    const rest = parts.filter((p) => !keep.has(p));
    parts = [...parts.filter((p) => keep.has(p)), { key: 'other', name: `Other (${rest.length})`, value: clean(sum(rest.map((p) => p.value))) }];
  }
  const total = sum(parts.map((p) => p.value));
  return { kind, title, labels: parts.map((p) => p.name), slices: slots(parts.map((p) => ({ ...p, share: p.value / total }))), total: clean(total), unit, notes };
}

// ---------- points ----------

function pointModel({ it, type, kind, title, x, ys, group, rows, notes, num, text, at, name, unit, fail, data }) {
  const series = [];
  const get = (key, nm) => { let s = series.find((z) => z.key === key); if (!s) series.push(s = { key, name: nm, points: [] }); return s; };
  const nameCol = it.nameCol && at(it.nameCol) >= 0 ? it.nameCol : null;
  const sized = !!type.roles;
  let skipped = 0;
  for (const r of rows) {
    const px = num(r, x);
    for (const y of sized ? ys.slice(0, 1) : ys) {
      const py = num(r, y);
      const size = sized ? num(r, ys[1]) : null;
      if (px == null || py == null || (sized && !(size >= 0 && size != null))) { skipped++; continue; }
      const g = group ? text(r, group) : null;
      get(group ? `g:${g}` : `s:${y}`, group ? g : name(y)).points.push({ x: px, y: py, ...(sized ? { size } : {}), ...(nameCol ? { label: text(r, nameCol) } : {}) });
    }
  }
  if (!series.length) return fail('No row has a number in every column, so there is nothing to plot.');
  if (skipped) notes.push(`${skipped} ${skipped === 1 ? 'point' : 'points'} left out: no number`);
  const m = {
    kind, title, series: slots(foldPoints(series)), unit: colUnit(data.cols[at(ys[0])]) || unit, notes,
    xUnit: colUnit(data.cols[at(x)]) || unitOf(rows.map((r) => r[at(x)])), xName: name(x), yName: ys.filter(Boolean).length === 1 || sized ? name(ys[0]) : '',
    ...(sized ? { sizeName: name(ys[1]), sizeUnit: colUnit(data.cols[at(ys[1])]) || unitOf(rows.map((r) => r[at(ys[1])])) } : {}),
  };
  if (kind === 'trend') {
    const p = m.series.flatMap((s) => s.points);
    const n = p.length;
    const mx = sum(p.map((q) => q.x)) / n;
    const my = sum(p.map((q) => q.y)) / n;
    const sxx = sum(p.map((q) => (q.x - mx) ** 2));
    const syy = sum(p.map((q) => (q.y - my) ** 2));
    const sxy = sum(p.map((q) => (q.x - mx) * (q.y - my)));
    if (n > 2 && sxx > 0) {
      m.trend = { slope: sxy / sxx, start: my - (sxy / sxx) * mx };
      if (syy > 0) notes.push(`The line explains ${Math.round((sxy ** 2 / (sxx * syy)) * 100)}% of the differences (R\u00b2)`);
    } else notes.push('Too few different points for a trend line');
  }
  return m;
}

function foldPoints(series) {
  if (series.length <= MAX_SERIES) return series;
  const keep = new Set([...series].sort((a, b) => b.points.length - a.points.length).slice(0, MAX_SERIES - 1));
  const rest = series.filter((s) => !keep.has(s));
  return [...series.filter((s) => keep.has(s)), { key: 'other', name: `Other (${rest.length})`, points: rest.flatMap((s) => s.points) }];
}

// ---------- all values of a column ----------

/** The value a share of the way up a sorted list. */
export function quantile(v, q) {
  const p = (v.length - 1) * q;
  const i = Math.floor(p);
  return v[i] + (v[Math.min(v.length - 1, i + 1)] - v[i]) * (p - i);
}

function spreadModel({ it, kind, title, x, ys, rows, notes, num, text, name, unit, fail }) {
  const groups = [];
  const by = new Map();
  const add = (key, nm, v) => { let g = by.get(key); if (!g) { g = { key, name: nm, values: [] }; by.set(key, g); groups.push(g); } g.values.push(v); };
  let empty = 0;
  for (const r of rows) for (const y of x ? ys.slice(0, 1) : ys) { const v = num(r, y); if (v == null) empty++; else if (x) { const g = text(r, x); add(`g:${g}`, g, v); } else add(`s:${y}`, name(y), v); }
  if (!groups.length) return fail(`"${name(ys[0])}" has no numbers to plot.`);
  if (empty) notes.push(`${empty} ${empty === 1 ? 'row' : 'rows'} without a number left out`);
  groups.forEach((g) => g.values.sort((a, b) => a - b));
  if (kind === 'hist') {
    const v = groups[0].values;
    // As many bars as the data can carry (Freedman and Diaconis), or as many as asked for.
    const lo = v[0];
    const hi = v[v.length - 1];
    const iqr = quantile(v, 0.75) - quantile(v, 0.25);
    const want = Number.isInteger(+it.bins) && +it.bins >= 2 ? Math.min(60, +it.bins) : hi === lo ? 1 : Math.max(4, Math.min(30, Math.round((hi - lo) / ((2 * iqr) / Math.cbrt(v.length) || (hi - lo) / 8))));
    const ax = niceTicks(lo, hi === lo ? lo + 1 : hi, want);
    const n = Math.max(1, Math.round((ax.hi - ax.lo) / ax.step));
    const bins = Array.from({ length: n }, (_, i) => ({ from: +(ax.lo + i * ax.step).toPrecision(12), to: +(ax.lo + (i + 1) * ax.step).toPrecision(12), count: 0 }));
    for (const q of v) bins[Math.min(n - 1, Math.floor((q - ax.lo) / ax.step + 1e-9))].count++;
    return { kind, title, series: [{ key: groups[0].key, name: groups[0].name, slot: 0, values: [] }], bins, total: v.length, unit, notes, xName: groups[0].name };
  }
  let shown = groups;
  if (shown.length > 20) { notes.push(`Showing the first 20 of ${shown.length} groups`); shown = shown.slice(0, 20); }
  // One color: the names under each group already tell them apart.
  return { kind, title, series: [{ key: 'all', name: x ? name(ys[0]) : 'Values', slot: 0, values: [] }], groups: shown, labels: shown.map((g) => g.name), unit, notes };
}

// ---------- one number ----------

function numberModel({ it, title, kind, ys, agg, rows, num, name, unit, fail, notes, goal }) {
  const vals = agg === 'count' ? rows.map(() => 1) : rows.map((r) => num(r, ys[0])).filter((v) => v != null);
  if (!vals.length) return fail(`"${name(ys[0])}" has no numbers to plot.`);
  const value = clean(agg === 'avg' ? sum(vals) / vals.length : agg === 'max' ? Math.max(...vals) : agg === 'min' ? Math.min(...vals) : agg === 'none' ? vals[vals.length - 1] : sum(vals));
  const m = { kind, title, value, unit, notes, series: [{ key: 'value', name: agg === 'count' ? 'Rows' : name(ys[0]), slot: 0, values: [value] }], from: vals.length };
  if (kind !== 'number') {
    m.goal = goal != null && goal !== 0 ? goal : unit.post === '%' ? 100 : niceTop(value);
    if (value < 0) return fail('This chart can\'t show a negative number.');
  }
  if (!String(it.title || '').trim() && agg === 'none') m.sub = 'Latest value';
  return m;
}

// ---------- start and end dates ----------

function spanModel({ kind, title, x, ys, group, rows, notes, text, at, unit, fail }) {
  const day = (r, id) => { const v = id ? String(r[at(id)] ?? '').slice(0, 10) : ''; return DAY.test(v) && !Number.isNaN(+utc(v)) ? dayNumber(v) : null; };
  const names = [];
  let spans = [];
  let left = 0;
  for (const r of rows) {
    let from = day(r, ys[0]);
    let to = day(r, ys[1]);
    if (from == null && to == null) { left++; continue; }
    if (from == null) from = to;
    if (to == null) to = from;
    if (to < from) [from, to] = [to, from];
    const g = group ? text(r, group) : '';
    if (!names.includes(g)) names.push(g);
    spans.push({ name: text(r, x), from, to, group: g });
  }
  if (!spans.length) return fail('No row has a date yet.');
  if (left) notes.push(`${left} ${left === 1 ? 'row' : 'rows'} without dates left out`);
  spans = spans.map((s, i) => [s, i]).sort((a, b) => a[0].from - b[0].from || a[0].to - b[0].to || a[1] - b[1]).map(([s]) => s);
  const kept = names.slice(0, names.length > MAX_SERIES ? MAX_SERIES - 1 : MAX_SERIES);
  const series = slots([...kept.map((n) => ({ key: `g:${n}`, name: n || title, values: [] })), ...(names.length > kept.length ? [{ key: 'other', name: `Other (${names.length - kept.length})`, values: [] }] : [])]);
  spans.forEach((s) => { const i = kept.indexOf(s.group); s.slot = i < 0 ? series.length - 1 : i; });
  return { kind, title, spans, series, labels: spans.map((s) => s.name), unit, notes };
}

// ---------- axes and formats ----------

/** Round tick values covering lo..hi: { ticks, lo, hi, step }. */
export function niceTicks(lo, hi, count = 5) {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) { lo = 0; hi = 1; }
  if (lo === hi) { if (lo === 0) hi = 1; else if (lo > 0) lo = 0; else hi = 0; }
  const raw = (hi - lo) / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const r = raw / mag;
  const step = (r <= 1 ? 1 : r <= 2 ? 2 : r <= 2.5 ? 2.5 : r <= 5 ? 5 : 10) * mag;
  const a = Math.floor(lo / step + 1e-9);
  const b = Math.ceil(hi / step - 1e-9);
  const ticks = [];
  for (let i = a; i <= b; i++) ticks.push(i === 0 ? 0 : +(i * step).toPrecision(12));
  return { ticks, lo: ticks[0], hi: ticks[ticks.length - 1], step };
}

const wrapUnit = (s, neg, u) => `${neg ? '\u2212' : ''}${u ? u.pre : ''}${s}${u ? u.post : ''}`;

/** A value in the reader's number format. */
export function fmtValue(v, unit) {
  if (v == null) return 'No value';
  const a = Math.abs(v);
  const money = unit && unit.pre && Math.round(a * 100) % 100; // $450.50, but $1,200
  const digits = a !== 0 && a < 0.01 ? { maximumSignificantDigits: 3 } : { minimumFractionDigits: money ? 2 : 0, maximumFractionDigits: 2 };
  return wrapUnit(new Intl.NumberFormat(undefined, digits).format(a), v < 0, unit);
}

/** A formatter for one axis: the same style and number of decimals for every tick. */
export function tickFormat(ax, unit) {
  const top = Math.max(Math.abs(ax.lo), Math.abs(ax.hi));
  const dec = Math.max(0, Math.min(8, -Math.floor(Math.log10(ax.step) + 1e-9)));
  const extra = Math.abs(ax.step * 10 ** dec - Math.round(ax.step * 10 ** dec)) > 1e-6 ? 1 : 0;
  const nf = top >= 10000
    ? new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 2 })
    : new Intl.NumberFormat(undefined, { minimumFractionDigits: dec + extra, maximumFractionDigits: dec + extra });
  return (v) => wrapUnit(nf.format(Math.abs(v)), v < 0, unit);
}

/** Labels as shown: dates and periods in the reader's format. */
export function labelFormat(labels, long = false) {
  const all = (re) => labels.length > 0 && labels.every((l) => re.test(l));
  const year = long || new Set(labels.map((l) => String(l).slice(0, 4))).size > 1;
  if (all(/^\d{4}-Q[1-4]$/)) return (l) => (year ? `${l.slice(5)} ${l.slice(0, 4)}` : l.slice(5));
  const month = all(/^\d{4}-(0[1-9]|1[0-2])$/);
  if (!month && !all(/^\d{4}-\d{2}-\d{2}$/)) return (l) => l;
  const f = new Intl.DateTimeFormat(undefined, { ...(month ? {} : { day: 'numeric' }), month: 'short', ...(year ? { year: 'numeric' } : {}) });
  return (l) => { const d = new Date(month ? `${l}-01T00:00` : `${l}T00:00`); return Number.isNaN(+d) ? l : f.format(d); };
}
