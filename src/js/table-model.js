// Table data, with no DOM. Used by model.js (new items, text, height) and table.js.
//
// A table item looks like:
//   { type: 'table', cols: [{ id, w, kind: 'text'|'number'|'check', sum? }],
//     rows: [{ id, cells: { [colId]: string|boolean } }], header: true,
//     summary?: true, filters?: [{ col, op, value }] }
// When `header` is true the first row is the header. Header cells are always text.
// `sum` is what the summary row shows for a column (SUMS). Filters only hide rows.
//
// A cell starting with "=" holds a formula (formula.js). To show or read cells,
// use calcTable(it) or tableReader(it), which give results; `row.cells` has what
// was typed. Wrap anything that adds, removes or reorders rows or columns in
// restructure(it, fn), so formulas keep pointing at the right cells.
// The item's `w` is kept equal to the columns' total width plus the card's padding.

import {
  evaluateGrid, isFormula, parseNumber, literalValue, valueText, numbers, formatNumber, positions, remapFormula,
} from './formula.js';

export const COL_W = 146;
export const MIN_COL_W = 48;
export const MAX_COL_W = 1200;
/** Horizontal room around the columns inside the card: borders, padding and the "+" bar. */
export const PAD_W = 43;
export const KINDS = ['text', 'number', 'check'];

const sid = () => Math.random().toString(36).slice(2, 10);
export const newColId = () => `c${sid()}`;
export const newRowId = () => `r${sid()}`;

export function newCol(w = COL_W, kind = 'text') {
  return { id: newColId(), w, kind };
}

export function newRow(cols, values = []) {
  const cells = {};
  cols.forEach((c, i) => { cells[c.id] = values[i] != null ? values[i] : (c.kind === 'check' ? false : ''); });
  return { id: newRowId(), cells };
}

export const tableWidth = (it) => (it.cols || []).reduce((n, c) => n + c.w, 0);

/** Starter table: 3 columns, a header row and 2 rows. */
export function newTable() {
  const cols = [newCol(), newCol(), newCol()];
  const rows = [newRow(cols), newRow(cols), newRow(cols)];
  return { cols, rows, header: true, w: cols.length * COL_W + PAD_W };
}

/** Make a table item safe to render, whatever was saved. */
export function normalizeTable(it) {
  if (!Array.isArray(it.cols) || !it.cols.length) it.cols = [newCol()];
  const seen = new Set();
  it.cols = it.cols.filter((c) => c && typeof c === 'object').map((c) => {
    let id = typeof c.id === 'string' && c.id ? c.id : newColId();
    while (seen.has(id)) id = newColId();
    seen.add(id);
    const w = Number.isFinite(c.w) ? Math.min(MAX_COL_W, Math.max(MIN_COL_W, Math.round(c.w))) : COL_W;
    const kind = KINDS.includes(c.kind) ? c.kind : 'text';
    return { id, w, kind, ...(sumsFor(kind).includes(c.sum) ? { sum: c.sum } : {}) };
  });
  if (!it.cols.length) it.cols = [newCol()];
  if (!Array.isArray(it.rows)) it.rows = [];
  it.rows = it.rows.filter((r) => r && typeof r === 'object').map((r) => ({
    id: typeof r.id === 'string' && r.id ? r.id : newRowId(),
    cells: r.cells && typeof r.cells === 'object' ? r.cells : {},
  }));
  if (!it.rows.length) it.rows = [newRow(it.cols)];
  it.header = it.header !== false;
  if (it.filters) {
    const ok = (Array.isArray(it.filters) ? it.filters : []).filter((f) => f && typeof f === 'object'
      && it.cols.some((c) => c.id === f.col && filterOps(c.kind).includes(f.op)));
    if (ok.length) it.filters = ok.map((f) => ({ col: f.col, op: f.op, value: String(f.value ?? '') })); else delete it.filters;
  }
  return it;
}

const TRUE_RE = /^\s*(true|yes|y|x|1|✓|✔|done|\[x\])\s*$/i;
export const toBool = (v) => (typeof v === 'boolean' ? v : TRUE_RE.test(String(v ?? '')));
export const cellStr = (v) => (typeof v === 'boolean' ? (v ? '✓' : '') : String(v ?? ''));

/** Is row i the header row? */
export const isHeader = (it, i) => !!it.header && i === 0;

/** The value to store for text pasted or typed into a cell. */
export function cellValue(it, col, rowIdx, text) {
  if (col.kind === 'check' && !isHeader(it, rowIdx)) return toBool(text);
  return String(text ?? '');
}

// ---------- reading cells ----------

/**
 * The table's cells with formulas worked out:
 *   text(row, col)   what the cell shows ("✓" or "" for a checkbox)
 *   value(row, col)  { v, f, s } or { err: { code, msg } }, see formula.js
 *   isFormula(row, col), hasFormulas
 * It's a snapshot: get a new one after a change.
 */
export function calcTable(it) {
  const cols = it.cols || [];
  const rows = it.rows || [];
  const raw = (r, c) => { const cells = rows[r].cells; return cells ? cells[cols[c].id] : ''; };
  const rowAt = new Map(rows.map((r, i) => [r, i]));
  const colAt = new Map(cols.map((c, i) => [c, i]));
  const grid = evaluateGrid({ rows: rows.length, cols: cols.length, header: it.header !== false, raw, name: (c) => cellStr(raw(0, c)) });
  const isFx = (row, col) => grid.hasFormulas && grid.isFormulaAt(rowAt.get(row), colAt.get(col));
  const value = (row, col) => grid.value(rowAt.get(row), colAt.get(col));
  return {
    hasFormulas: grid.hasFormulas,
    isFormula: isFx,
    value,
    text: (row, col) => (isFx(row, col) ? valueText(value(row, col)) : cellStr(row.cells && row.cells[col.id])),
  };
}

/** (row, col) => the text a cell shows. For export, search, copy and AI. */
export function tableReader(it) {
  return calcTable(it).text;
}

/** Cells as tab-separated lines, for search and copying. */
export function tableText(it) {
  const cols = it.cols || [];
  const calc = calcTable(it);
  const read = (r, c) => {
    const err = calc.isFormula(r, c) && calc.value(r, c).err;
    return err ? `error (${err.code.slice(1)})` : calc.text(r, c); // "#REF" would count as a tag
  };
  return (it.rows || [])
    .map((r) => cols.map((c) => read(r, c).replace(/[\t\n]+/g, ' ')).join('\t'))
    .filter((line) => line.trim())
    .join('\n');
}

/** Rough height on the canvas. */
export function tableHeight(it) {
  const cols = it.cols || [];
  const calc = calcTable(it);
  const rowsH = shownRows(it, calc).reduce((sum, r) => {
    let lines = 1;
    for (const c of cols) {
      const text = calc.text(r, c);
      const per = Math.max(1, Math.floor((c.w - 18) / 7.4));
      const n = text.split('\n').reduce((k, p) => k + Math.max(1, Math.ceil(p.length / per)), 0);
      lines = Math.max(lines, n);
    }
    return sum + lines * 21 + 13;
  }, 0);
  return 14 + 1 + rowsH + 26 + 2 + (it.summary ? 31 : 0) + (activeFilters(it).length ? 34 : 0);
}

// ---------- filters ----------

/** op -> [label, needs a value] */
export const FILTERS = {
  contains: ['contains', true],
  is: ['is', true],
  isnt: ['is not', true],
  gt: ['is greater than', true],
  lt: ['is less than', true],
  empty: ['is empty', false],
  filled: ['is not empty', false],
  checked: ['is checked', false],
  unchecked: ['is not checked', false],
};
export function filterOps(kind) {
  if (kind === 'check') return ['checked', 'unchecked'];
  if (kind === 'number') return ['is', 'isnt', 'gt', 'lt', 'empty', 'filled', 'contains'];
  return ['contains', 'is', 'isnt', 'gt', 'lt', 'empty', 'filled'];
}

/** Filters that do something: one still waiting for its value doesn't hide anything. */
export const activeFilters = (it) => (Array.isArray(it.filters) ? it.filters : [])
  .filter((f) => FILTERS[f.op] && (!FILTERS[f.op][1] || String(f.value).trim()) && (it.cols || []).some((c) => c.id === f.col));

function passes(f, value, text) {
  const want = String(f.value ?? '').trim();
  const same = () => {
    const w = literalValue(want).v;
    if (typeof value.v === 'number' && typeof w === 'number') return value.v === w;
    return text.trim().toLowerCase() === want.toLowerCase();
  };
  switch (f.op) {
    case 'contains': return text.toLowerCase().includes(want.toLowerCase());
    case 'is': return same();
    case 'isnt': return !same();
    case 'empty': return !text.trim();
    case 'filled': return !!text.trim();
    case 'checked': return value.v === true || (typeof value.v === 'string' && toBool(value.v));
    case 'unchecked': return !(value.v === true || (typeof value.v === 'string' && toBool(value.v)));
    default: {
      if (!text.trim() || value.err) return false;
      const w = literalValue(want).v;
      let d;
      if (typeof w === 'number') { if (typeof value.v !== 'number') return false; d = value.v - w; } else d = text.localeCompare(want, undefined, { numeric: true, sensitivity: 'base' });
      return f.op === 'gt' ? d > 0 : d < 0;
    }
  }
}

/** The rows to show: the header row and the rows that pass every filter. */
export function shownRows(it, calc = null) {
  const rows = it.rows || [];
  const filters = activeFilters(it);
  if (!filters.length) return rows;
  const c = calc || calcTable(it);
  const pairs = filters.map((f) => [f, it.cols.find((x) => x.id === f.col)]);
  return rows.filter((r, i) => isHeader(it, i) || pairs.every(([f, col]) => passes(f, c.value(r, col), c.text(r, col))));
}

// ---------- summary row ----------

export const SUMS = { sum: 'Sum', avg: 'Average', min: 'Min', max: 'Max', count: 'Count', filled: 'Filled', checked: 'Checked' };
export const sumsFor = (kind) => (kind === 'check' ? ['checked', 'count'] : ['sum', 'avg', 'min', 'max', 'count', 'filled']);

/** What the summary row shows for a column over `rows` (body rows): { label, text, error }, or null. */
export function summarize(col, rows, calc) {
  if (!SUMS[col.sum] || !sumsFor(col.kind).includes(col.sum)) return null;
  const label = SUMS[col.sum];
  const vals = rows.map((r) => calc.value(r, col));
  if (col.sum === 'count') return { label, text: formatNumber(rows.length, { group: true }) };
  if (col.sum === 'filled') return { label, text: formatNumber(rows.filter((r) => calc.text(r, col).trim()).length, { group: true }) };
  if (col.sum === 'checked') return { label, text: rows.length ? `${Math.round((vals.filter((x) => x.v === true).length / rows.length) * 100)}%` : '–' };
  const bad = vals.find((x) => x.err);
  if (bad) return { label, text: bad.err.code, error: bad.err.msg };
  if (!vals.some((x) => typeof x.v === 'number')) return { label, text: '–' };
  try {
    return { label, text: valueText(numbers({ sum: 'SUM', avg: 'AVERAGE', min: 'MIN', max: 'MAX' }[col.sum], vals)) };
  } catch (e) { return { label, text: e.code || '–', error: e.message }; }
}

/** The summary row over all rows as [text per column], for export. Null when it's off or empty. */
export function summaryTexts(it) {
  if (!it.summary) return null;
  const calc = calcTable(it);
  const body = it.header ? it.rows.slice(1) : it.rows;
  const out = it.cols.map((c) => { const s = summarize(c, body, calc); return s ? `${s.label}: ${s.text}` : ''; });
  return out.some(Boolean) ? out : null;
}

// ---------- changing the shape ----------

/** Runs fn, which adds, removes or reorders rows or columns, and updates the references in formulas. */
export function restructure(it, fn) {
  const rows = it.rows.slice();
  const cols = it.cols.slice();
  fn();
  const moved = (a, b) => a.length !== b.length || a.some((x, i) => x !== b[i]);
  const rm = moved(rows, it.rows) ? positions(rows, it.rows) : null;
  const cm = moved(cols, it.cols) ? positions(cols, it.cols) : null;
  if (rm || cm) editFormulas(it, (text) => remapFormula(text, rm, cm));
}

/** Replaces the text of every formula with fn(text). */
export function editFormulas(it, fn) {
  it.rows.forEach((r, i) => {
    if (isHeader(it, i)) return;
    for (const c of it.cols) if (isFormula(r.cells[c.id])) r.cells[c.id] = fn(r.cells[c.id]);
  });
}

// ---------- tab-separated text ----------

/**
 * Parses tab-separated text as spreadsheets put it on the clipboard.
 * Cells with tabs, line breaks or quotes come wrapped in double quotes.
 */
export function parseTSV(text) {
  const s = String(text || '').replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let atStart = true;
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (atStart && ch === '"') {
      let j = i + 1;
      let val = '';
      let closed = false;
      while (j < s.length) {
        if (s[j] === '"') {
          if (s[j + 1] === '"') { val += '"'; j += 2; continue; }
          closed = true;
          j++;
          break;
        }
        val += s[j++];
      }
      if (closed && (j >= s.length || s[j] === '\t' || s[j] === '\n')) {
        cell = val;
        i = j;
        atStart = false;
        continue;
      }
    }
    if (ch === '\t') { row.push(cell); cell = ''; atStart = true; i++; continue; }
    if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; atStart = true; i++; continue; }
    cell += ch;
    atStart = false;
    i++;
  }
  row.push(cell);
  rows.push(row);
  const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
  rows.forEach((r) => { while (r.length < width) r.push(''); });
  return rows;
}

export const MAX_PASTE_ROWS = 500;
export const MAX_PASTE_COLS = 40;

/**
 * Turns clipboard data into a grid of cells, or null when it doesn't look
 * like it came from a spreadsheet. `minCols` is the fewest columns to accept.
 */
export function gridFromClipboard(dt, minCols = 1) {
  if (!dt) return null;
  const text = dt.getData('text/plain');
  if (!text) return null;
  const html = dt.getData('text/html') || '';
  const fromSheet = /<table[\s>]/i.test(html);
  if (!text.includes('\t') && !(fromSheet && /\n./.test(text.replace(/\r/g, '')))) return null;
  let grid = parseTSV(text);
  if (!grid.length || grid[0].length < minCols) return null;
  if (grid.length === 1 && grid[0].length === 1) return null;
  let cut = false;
  if (grid.length > MAX_PASTE_ROWS) { grid = grid.slice(0, MAX_PASTE_ROWS); cut = true; }
  if (grid[0].length > MAX_PASTE_COLS) { grid = grid.map((r) => r.slice(0, MAX_PASTE_COLS)); cut = true; }
  grid.cut = cut;
  return grid;
}

export const looksNumeric = (v) => typeof v === 'string' && !!parseNumber(v);

/** Table item data built from a pasted grid. The first row becomes the header. */
export function tableFromGrid(grid) {
  const n = grid[0].length;
  const cols = [];
  for (let k = 0; k < n; k++) {
    const vals = grid.map((r) => r[k]);
    const longest = vals.reduce((m, v) => Math.max(m, ...String(v).split('\n').map((l) => l.length)), 0);
    const body = vals.slice(1).filter((v) => String(v).trim());
    let kind = 'text';
    if (body.some(looksNumeric) && body.every((v) => looksNumeric(v) || isFormula(v))) kind = 'number';
    else if (body.length && body.every((v) => /^\s*(true|false)\s*$/i.test(v))) kind = 'check'; // spreadsheet checkboxes
    cols.push(newCol(Math.min(280, Math.max(72, Math.round(longest * 7.4 + 22))), kind));
  }
  const rows = grid.map((r, i) => newRow(cols, r.map((v, k) => (i > 0 && cols[k].kind === 'check' ? toBool(v) : String(v)))));
  return { cols, rows, header: true, w: cols.reduce((s, c) => s + c.w, 0) + PAD_W };
}

/** Sort body rows (not the header) by a column's results. dir is 1 or -1. Empty cells and errors go last. */
export function sortRows(it, colId, dir) {
  const col = it.cols.find((c) => c.id === colId);
  if (!col) return;
  const calc = calcTable(it);
  const head = it.header ? it.rows.slice(0, 1) : [];
  const body = it.header ? it.rows.slice(1) : it.rows.slice();
  const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const key = (r) => {
    const x = calc.value(r, col);
    if (col.kind === 'check') return { n: x.v === true || (typeof x.v === 'string' && toBool(x.v)) ? 1 : 0 };
    if (x.err) return { last: 1 };
    if (typeof x.v === 'number') return { n: x.v };
    const s = typeof x.v === 'boolean' ? valueText(x) : x.v.trim();
    return s ? { s } : { last: 2 };
  };
  const decorated = body.map((r, i) => ({ r, i, k: key(r) }));
  decorated.sort((a, b) => {
    if (a.k.last || b.k.last) return (a.k.last || 0) - (b.k.last || 0) || a.i - b.i;
    let d;
    if (a.k.n != null && b.k.n != null) d = a.k.n - b.k.n;
    else if (a.k.n != null) d = -1;
    else if (b.k.n != null) d = 1;
    else d = coll.compare(a.k.s, b.k.s);
    return d * dir || a.i - b.i;
  });
  restructure(it, () => { it.rows = [...head, ...decorated.map((d) => d.r)]; });
}

/** Change a column's kind, converting its body cells. */
export function setColKind(it, colId, kind) {
  const col = it.cols.find((c) => c.id === colId);
  if (!col || !KINDS.includes(kind) || col.kind === kind) return;
  const calc = kind === 'check' ? calcTable(it) : null; // checkboxes keep a formula's result
  const values = calc && it.rows.map((r) => calc.text(r, col));
  it.rows.forEach((r, i) => {
    if (isHeader(it, i)) return;
    const v = r.cells[colId];
    if (kind === 'check') r.cells[colId] = toBool(values[i]);
    else if (typeof v === 'boolean') r.cells[colId] = v ? 'Yes' : '';
  });
  col.kind = kind;
  if (!sumsFor(kind).includes(col.sum)) delete col.sum;
  setFilters(it, (it.filters || []).filter((f) => f.col !== colId || filterOps(kind).includes(f.op)));
}

export function setFilters(it, list) {
  if (list.length) it.filters = list; else delete it.filters;
}
