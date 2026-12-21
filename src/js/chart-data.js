// Numbers behind a chart, with no DOM. chart-draw.js turns the result into SVG
// and features/chart.js is the card, its menus and settings.
//
// A chart item:
//   { type: 'chart', table: <table item id>, kind, labelCol: colId | null, ys: [colId],
//     group: colId | null, agg: 'none' | 'sum' | 'avg' | 'count', title (unset = automatic),
//     palette, colors: { [series key]: 1..8 }, plain (no patterns), height,
//     data: { cols: [{ id, name, kind }], rows: [[value]] } }
// `data` is a copy of the columns in use. It follows the table, and stays when
// the table is deleted. Everything drawn is computed from it here.

import { toBool, isHeader, calcTable, shownRows } from './table-model.js';
import { parseNumber } from './formula.js';

export const CHART_KINDS = [
  { key: 'bar', label: 'Bar', icon: 'chart-column' },
  { key: 'stacked', label: 'Stacked bar', icon: 'chart-column-stacked' },
  { key: 'line', label: 'Line', icon: 'chart-line' },
  { key: 'area', label: 'Area', icon: 'chart-area' },
  { key: 'pie', label: 'Pie', icon: 'chart-pie' },
  { key: 'donut', label: 'Donut', icon: 'circle-dot' },
  { key: 'scatter', label: 'Scatter', icon: 'chart-scatter' },
];
export const AGGS = [
  { key: 'none', label: 'Keep every row' },
  { key: 'sum', label: 'Add up' },
  { key: 'avg', label: 'Average' },
  { key: 'count', label: 'Count rows' },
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

const isKind = (k) => CHART_KINDS.some((x) => x.key === k);
export const isPie = (k) => k === 'pie' || k === 'donut';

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

const ISO = /^\d{4}-\d{2}(-\d{2})?$/;
const MONTH = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(\s+'?\d{2,4})?$/i;
const PERIOD = /^((19|20)\d{2}([-/ ]?(q[1-4]|\d{1,2}))?|q[1-4]([-/ ]?(19|20)?\d{2})?|(week|day|month)\s*\d+)$/i;
const isTime = (v) => ISO.test(v) || MONTH.test(v) || PERIOD.test(v) || /^\d{1,2}[/.]\d{1,2}[/.](\d{2}|\d{4})$/.test(v);

/** What each column holds: { id, name, kind, i, numeric, time, filled, distinct, empty }. */
export function profile(src) {
  return src.cols.map((c, i) => {
    const vals = src.rows.map((r) => r[i]).filter((v) => v !== '' && v != null);
    const nums = c.kind === 'check' ? [] : vals.map(cellNumber).filter((v) => v != null);
    const strs = vals.map(String);
    const years = nums.length === vals.length && nums.length > 1 && nums.every((n) => Number.isInteger(n) && n >= 1900 && n <= 2100);
    const time = c.kind !== 'check' && vals.length > 1 && (years || (strs.every(isTime) && !(c.kind === 'number' && !years)));
    return {
      ...c, i, time, filled: vals.length, distinct: new Set(strs).size,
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
  const kind = isKind(c.kind) ? c.kind : 'bar';
  const x = has(c.labelCol) ? c.labelCol : null;
  let ys = [...new Set((Array.isArray(c.ys) ? c.ys : []).filter(has))].slice(0, MAX_SERIES);
  let group = has(c.group) && c.group !== x ? c.group : null;
  let agg = AGGS.some((a) => a.key === c.agg) ? c.agg : 'none';
  if (kind === 'scatter') { agg = 'none'; if (!x) return null; }
  if (isPie(kind)) { group = null; ys = ys.slice(0, 1); }
  if (group && kind !== 'scatter' && agg === 'none') agg = 'sum';
  if (group) ys = ys.slice(0, 1);
  if (agg === 'count' ? !x : !ys.length) return null;
  return { kind, labelCol: x, ys, group, agg };
}

// ---------- keeping the copy of the data ----------

/** The columns a chart uses, as a copy of the table's data. */
export function pickData(it, src) {
  const want = [it.labelCol, ...(it.ys || []), it.group].filter(Boolean);
  const idx = src.cols.map((c, i) => [c, i]).filter(([c]) => want.includes(c.id));
  return { cols: idx.map(([c]) => ({ ...c })), rows: src.rows.slice(0, MAX_ROWS).map((r) => idx.map(([, i]) => r[i])) };
}

/** Copies the table's current values into the chart. True when something changed. */
export function syncChart(it, table) {
  const next = pickData(it, readTable(table));
  if (JSON.stringify(next) === JSON.stringify(it.data || null)) return false;
  it.data = next;
  return true;
}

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

/** Title used while the item has none of its own. */
function autoTitle(it, name) {
  const ys = (it.ys || []).slice(0, isPie(it.kind) ? 1 : undefined).map(name).filter(Boolean); // pies show one column
  const list = ys.length > 3 ? `${ys.length} columns` : ys.length > 1 ? `${ys.slice(0, -1).join(', ')} and ${ys[ys.length - 1]}` : ys[0];
  const x = it.labelCol && name(it.labelCol);
  if (it.kind === 'scatter') return ys.length && x ? `${list} and ${x}` : 'Chart';
  let t = it.agg === 'count' ? 'Rows' : it.agg === 'avg' ? `Average ${list}` : list || 'Chart';
  if (x) t += ` by ${x}`;
  if (it.group && name(it.group)) t += x ? ` and ${name(it.group)}` : ` by ${name(it.group)}`;
  return t;
}

/**
 * What to draw:
 *   { kind, title, labels, series: [{ key, name, slot, values }], stacks, unit, notes }   bars, lines, areas
 *   pies have one series and `slices: [{ key, name, slot, value, share }]`
 *   scatter series have `points: [{ x, y, label }]`, plus xName, yName, xUnit
 * or { error, title } when nothing can be plotted.
 */
export function buildModel(it) {
  const data = it.data && Array.isArray(it.data.cols) && Array.isArray(it.data.rows) ? it.data : { cols: [], rows: [] };
  const at = (id) => data.cols.findIndex((c) => c.id === id);
  const name = (id) => { const c = data.cols[at(id)]; return c ? c.name : ''; };
  const kind = isKind(it.kind) ? it.kind : 'bar';
  const title = String(it.title || '').trim() || autoTitle({ ...it, kind }, name);
  const fail = (error) => ({ kind, title, error });
  const cfg = validConfig(it, data.cols.map((c) => c.id));
  if (!cfg) {
    const lost = [it.labelCol, ...(it.ys || [])].filter(Boolean).some((id) => at(id) < 0);
    if (lost) return fail('A column this chart used is gone. Pick another in the chart settings.');
    return fail(kind === 'scatter' ? 'A scatter chart needs a number column for each axis.' : 'Pick a number column in the chart settings.');
  }
  const { labelCol: x, ys, group, agg } = cfg;
  const rows = data.rows;
  if (!rows.length) return fail('The table has no rows yet.');
  const notes = [];
  const num = (r, id) => cellNumber(r[at(id)]);
  const text = (r, id) => { const v = r[at(id)]; return typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v ?? '').replace(/\s+/g, ' ').trim() || 'No label'; };
  const unit = agg === 'count' ? { pre: '', post: '' } : unitOf(rows.flatMap((r) => ys.map((y) => r[at(y)])));

  if (kind === 'scatter') {
    const series = [];
    const get = (key, nm) => { let s = series.find((z) => z.key === key); if (!s) series.push(s = { key, name: nm, points: [] }); return s; };
    let skipped = 0;
    for (const r of rows) {
      const px = num(r, x);
      for (const y of ys) {
        const py = num(r, y);
        if (px == null || py == null) { skipped++; continue; }
        const g = group ? text(r, group) : null;
        get(group ? `g:${g}` : `s:${y}`, group ? g : name(y)).points.push({ x: px, y: py });
      }
    }
    if (!series.length) return fail('No row has a number in both columns, so there is nothing to plot.');
    if (skipped) notes.push(`${skipped} ${skipped === 1 ? 'point' : 'points'} left out: no number`);
    const kept = foldPoints(series);
    return {
      kind, title, series: slots(kept), unit, xUnit: unitOf(rows.map((r) => r[at(x)])), notes,
      xName: name(x), yName: ys.length === 1 ? name(ys[0]) : '',
    };
  }

  // One category per row, or one per different label.
  const labels = [];
  const keyed = new Map();
  const catOf = (r, i) => {
    if (agg === 'none') { labels.push(x ? text(r, x) : String(i + 1)); return labels.length - 1; }
    const l = x ? text(r, x) : 'All rows';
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
    if (!list || !list.length) return agg === 'count' ? 0 : null;
    const sum = list.reduce((a, b) => a + b, 0);
    return clean(agg === 'avg' ? sum / list.length : sum);
  };
  let out = series.map((s) => ({ key: s.key, name: s.name, values: labels.map((_, i) => done(s.cells[i])) }));
  if (!out.some((s) => s.values.some((v) => v != null))) {
    return fail(ys.length === 1 ? `"${name(ys[0])}" has no numbers to plot.` : 'These columns have no numbers to plot.');
  }

  if (isPie(kind)) return pieModel({ kind, title, labels, values: out[0].values, unit, notes, agg, fail });

  if (out.length > MAX_SERIES) {
    // Keep the biggest groups. Sums can be joined into "Other"; averages can't.
    const size = (s) => s.values.reduce((a, v) => a + Math.abs(v || 0), 0);
    const keep = new Set([...out].sort((a, b) => size(b) - size(a)).slice(0, MAX_SERIES - 1));
    const rest = out.filter((s) => !keep.has(s));
    out = out.filter((s) => keep.has(s));
    if (agg === 'avg') notes.push(`${rest.length} smaller groups left out`);
    else {
      out.push({
        key: 'other', name: `Other (${rest.length})`,
        values: labels.map((_, i) => { const v = rest.map((s) => s.values[i]).filter((n) => n != null); return v.length ? clean(v.reduce((a, b) => a + b, 0)) : null; }),
      });
    }
  }
  const cap = kind === 'bar' || kind === 'stacked' ? MAX_BARS : MAX_POINTS;
  if (labels.length > cap) {
    notes.push(`Showing the first ${cap} of ${labels.length}`);
    labels.length = cap;
    out.forEach((s) => { s.values.length = cap; });
  }
  const stacks = kind === 'stacked' || (kind === 'area' && out.length > 1 && stackable(out));
  if (stacks && out.length > 1 && out.some((s) => s.values.includes(null))) notes.push('Missing values are stacked as zero');
  return { kind, title, labels, series: slots(out), stacks, unit, notes };
}

/** Areas can stack when nothing is negative. */
const stackable = (series) => series.every((s) => s.values.every((v) => v == null || v >= 0));
const clean = (v) => Math.round(v * 1e9) / 1e9; // 0.1 + 0.2
const slots = (list) => list.map((s, i) => ({ ...s, slot: i }));

function foldPoints(series) {
  if (series.length <= MAX_SERIES) return series;
  const keep = new Set([...series].sort((a, b) => b.points.length - a.points.length).slice(0, MAX_SERIES - 1));
  const rest = series.filter((s) => !keep.has(s));
  return [...series.filter((s) => keep.has(s)), { key: 'other', name: `Other (${rest.length})`, points: rest.flatMap((s) => s.points) }];
}

function pieModel({ kind, title, labels, values, unit, notes, agg, fail }) {
  if (values.some((v) => v < 0)) return fail('A pie chart can\'t show negative numbers. A bar chart can.');
  let parts = labels.map((l, i) => ({ key: `p:${l}`, name: l, value: values[i] })).filter((p) => p.value > 0);
  if (!parts.length) return fail('Every value is zero or missing, so there is nothing to plot.');
  if (agg === 'avg') notes.push('Slices compare averages');
  if (parts.length > MAX_SERIES) {
    const keep = new Set([...parts].sort((a, b) => b.value - a.value).slice(0, MAX_SERIES - 1));
    const rest = parts.filter((p) => !keep.has(p));
    parts = [...parts.filter((p) => keep.has(p)), { key: 'other', name: `Other (${rest.length})`, value: clean(rest.reduce((a, p) => a + p.value, 0)) }];
  }
  const total = parts.reduce((a, p) => a + p.value, 0);
  return { kind, title, labels: parts.map((p) => p.name), slices: slots(parts.map((p) => ({ ...p, share: p.value / total }))), total: clean(total), unit, notes };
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
  const digits = a !== 0 && a < 0.01 ? { maximumSignificantDigits: 3 } : { maximumFractionDigits: 2 };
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

/** Labels as shown: ISO dates in the reader's date format. */
export function labelFormat(labels, long = false) {
  if (!labels.length || !labels.every((l) => /^\d{4}-\d{2}-\d{2}$/.test(l))) return (l) => l;
  const year = long || new Set(labels.map((l) => l.slice(0, 4))).size > 1;
  const f = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}) });
  return (l) => { const d = new Date(`${l}T00:00`); return Number.isNaN(+d) ? l : f.format(d); };
}
