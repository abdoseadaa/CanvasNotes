// Table data, with no DOM. Used by model.js (new items, text, height) and table.js.
//
// A table item looks like:
//   { type: 'table', cols: [{ id, w, kind: 'text'|'number'|'check' }],
//     rows: [{ id, cells: { [colId]: string|boolean } }], header: true }
// When `header` is true the first row is the header. Header cells are always text.
// The item's `w` is kept equal to the columns' total width plus the card's padding.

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
    return { id, w, kind: KINDS.includes(c.kind) ? c.kind : 'text' };
  });
  if (!it.cols.length) it.cols = [newCol()];
  if (!Array.isArray(it.rows)) it.rows = [];
  it.rows = it.rows.filter((r) => r && typeof r === 'object').map((r) => ({
    id: typeof r.id === 'string' && r.id ? r.id : newRowId(),
    cells: r.cells && typeof r.cells === 'object' ? r.cells : {},
  }));
  if (!it.rows.length) it.rows = [newRow(it.cols)];
  it.header = it.header !== false;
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

/** Cells as tab-separated lines, for search and export. */
export function tableText(it) {
  const cols = it.cols || [];
  return (it.rows || [])
    .map((r) => cols.map((c) => cellStr(r.cells && r.cells[c.id]).replace(/[\t\n]+/g, ' ')).join('\t'))
    .filter((line) => line.trim())
    .join('\n');
}

/** Rough height on the canvas. */
export function tableHeight(it) {
  const cols = it.cols || [];
  const rowsH = (it.rows || []).reduce((sum, r) => {
    let lines = 1;
    for (const c of cols) {
      const text = cellStr(r.cells && r.cells[c.id]);
      const per = Math.max(1, Math.floor((c.w - 18) / 7.4));
      const n = text.split('\n').reduce((k, p) => k + Math.max(1, Math.ceil(p.length / per)), 0);
      lines = Math.max(lines, n);
    }
    return sum + lines * 21 + 13;
  }, 0);
  return 14 + 1 + rowsH + 26 + 2;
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

const NUM_RE = /^\s*[-+]?[$€£¥]?\s*[-+]?(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?\s*%?\s*$/;
export const looksNumeric = (v) => typeof v === 'string' && /\d/.test(v) && NUM_RE.test(v);
export const toNumber = (v) => parseFloat(String(v).replace(/[,$€£¥%\s]/g, ''));

/** Table item data built from a pasted grid. The first row becomes the header. */
export function tableFromGrid(grid) {
  const n = grid[0].length;
  const cols = [];
  for (let k = 0; k < n; k++) {
    const vals = grid.map((r) => r[k]);
    const longest = vals.reduce((m, v) => Math.max(m, ...String(v).split('\n').map((l) => l.length)), 0);
    const body = vals.slice(1).filter((v) => String(v).trim());
    let kind = 'text';
    if (body.length && body.every(looksNumeric)) kind = 'number';
    else if (body.length && body.every((v) => /^\s*(true|false)\s*$/i.test(v))) kind = 'check'; // spreadsheet checkboxes
    cols.push(newCol(Math.min(280, Math.max(72, Math.round(longest * 7.4 + 22))), kind));
  }
  const rows = grid.map((r, i) => newRow(cols, r.map((v, k) => (i > 0 && cols[k].kind === 'check' ? toBool(v) : String(v)))));
  return { cols, rows, header: true, w: cols.reduce((s, c) => s + c.w, 0) + PAD_W };
}

/** Sort body rows (not the header) by a column. dir is 1 or -1. Empty cells go last. */
export function sortRows(it, colId, dir) {
  const col = it.cols.find((c) => c.id === colId);
  if (!col) return;
  const head = it.header ? it.rows.slice(0, 1) : [];
  const body = it.header ? it.rows.slice(1) : it.rows.slice();
  const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const key = (r) => {
    const v = r.cells[colId];
    if (col.kind === 'check') return { empty: false, n: toBool(v) ? 1 : 0 };
    const s = cellStr(v).trim();
    if (!s) return { empty: true };
    if (col.kind === 'number') {
      const n = toNumber(s);
      return Number.isFinite(n) ? { empty: false, n } : { empty: false, s };
    }
    return { empty: false, s };
  };
  const decorated = body.map((r, i) => ({ r, i, k: key(r) }));
  decorated.sort((a, b) => {
    if (a.k.empty !== b.k.empty) return a.k.empty ? 1 : -1;
    if (a.k.empty) return a.i - b.i;
    let d;
    if (a.k.n != null && b.k.n != null) d = a.k.n - b.k.n;
    else if (a.k.n != null) d = -1;
    else if (b.k.n != null) d = 1;
    else d = coll.compare(a.k.s, b.k.s);
    return d * dir || a.i - b.i;
  });
  it.rows = [...head, ...decorated.map((d) => d.r)];
}

/** Change a column's kind, converting its body cells. */
export function setColKind(it, colId, kind) {
  const col = it.cols.find((c) => c.id === colId);
  if (!col || !KINDS.includes(kind) || col.kind === kind) return;
  it.rows.forEach((r, i) => {
    if (isHeader(it, i)) return;
    const v = r.cells[colId];
    if (kind === 'check') r.cells[colId] = toBool(v);
    else if (typeof v === 'boolean') r.cells[colId] = v ? 'Yes' : '';
  });
  col.kind = kind;
}
