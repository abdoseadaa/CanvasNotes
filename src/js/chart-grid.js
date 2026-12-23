// The small spreadsheet in the chart builder, for a chart's own numbers. Takes
// pasted cells from Excel, Google Sheets and tables on a board.

import { h } from './dom.js';
import { icon } from './icons.js';
import { toast } from './ui.js';

const MAX_COLS = 20;
const MAX_ROWS = 1000;
const str = (v) => (Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v ?? ''));

/** Cells of pasted text: tabs between columns, quotes around cells with line breaks. */
export function parseCells(text) {
  const rows = [[]];
  let cell = '';
  let quoted = false;
  const s = String(text).replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  const sep = s.includes('\t') ? '\t' : /^[^\n]*[,;][^\n]*(\n|$)/.test(s) && s.includes('\n') ? (s.split('\n')[0].includes(';') ? ';' : ',') : '\t';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) { if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += ch; }
    else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) { rows[rows.length - 1].push(cell); cell = ''; }
    else if (ch === '\n') { rows[rows.length - 1].push(cell); rows.push([]); cell = ''; }
    else cell += ch;
  }
  rows[rows.length - 1].push(cell);
  return rows.map((r) => r.map((c) => c.replace(/\s+/g, ' ').trim()));
}

let seq = 0;
const newId = () => `c${Date.now().toString(36)}${(seq++).toString(36)}`;

/**
 * data: { cols, rows }, changed in place. onChange(what) with what 'cells' or 'shape' (columns
 * came or went). tidy(value, colId) may correct a cell when it's left,
 * and tidyAll(values) a pasted column (null leaves it).
 */
export function chartGrid({ data, onChange, tidy = null, tidyAll = null, readOnly = false, max = MAX_ROWS }) {
  const box = h('div', { class: 'chb-grid' });

  const at = (r, c) => box.querySelector(`[data-r="${r}"][data-c="${c}"]`);
  const focus = (r, c) => { const el = at(r, c); if (el) { el.focus(); el.select(); } };
  const blank = () => data.cols.map(() => '');
  const setCell = (r, c, v) => { while (data.rows.length <= r) data.rows.push(blank()); data.rows[r][c] = v; };
  const addCol = () => {
    if (data.cols.length >= MAX_COLS) { toast(`Up to ${MAX_COLS} columns.`); return false; }
    data.cols.push({ id: newId(), name: `Column ${data.cols.length + 1}`, kind: 'text' });
    data.rows.forEach((r) => r.push(''));
    return true;
  };

  function paste(e, r, c) {
    const text = e.clipboardData && e.clipboardData.getData('text/plain');
    if (!text || !/[\t\n]/.test(text.replace(/\n+$/, ''))) return;
    e.preventDefault();
    e.stopPropagation();
    let rows = parseCells(text).slice(0, MAX_ROWS + 1);
    // Names in the first row become the headings when it's pasted in the first cell of an empty grid, or on a heading.
    const numeric = (v) => /\d/.test(v) && !/[a-z]{3}/i.test(v);
    const empty = data.rows.every((q) => q.every((v) => v === '' || v == null));
    const head = r < 0 || (r === 0 && c === 0 && rows.length > 1 && rows[0].every((v) => v && !numeric(v)) && (rows.slice(1).some((q) => q.some(numeric)) || empty));
    if (r <= 0 && c === 0) { data.rows.length = 0; data.cols.length = Math.min(data.cols.length, Math.max(...rows.map((q) => q.length))); } // the whole grid, from its corner
    const wide = Math.max(...rows.map((q) => q.length));
    while (data.cols.length < c + wide && addCol());
    if (head) { rows[0].forEach((v, i) => { if (v && data.cols[c + i]) data.cols[c + i].name = v.slice(0, 120); }); rows = rows.slice(1); }
    if (tidyAll) for (let j = 0; j < wide; j++) { const vals = tidyAll(rows.map((q) => q[j] ?? '')); if (vals) rows.forEach((q, i) => { if (j < q.length) q[j] = vals[i]; }); }
    rows.forEach((q, i) => q.forEach((v, j) => { if (c + j < data.cols.length && Math.max(0, r) + i < MAX_ROWS) setCell(Math.max(0, r) + i, c + j, v.slice(0, 500)); }));
    onChange('shape');
    draw();
    focus(Math.max(0, r), c);
  }

  function keys(e, r, c) {
    if (e.isComposing) return;
    const go = (nr) => { e.preventDefault(); if (nr >= -1 && nr < body.rows.length) focus(nr, c); };
    if (e.key === 'Enter') { e.stopPropagation(); go(r + (e.shiftKey ? -1 : 1)); }
    else if (e.key === 'ArrowDown') go(r + 1);
    else if (e.key === 'ArrowUp') go(r - 1);
  }

  /** A field for a cell. Row -1 is the headings, and the row after the last one makes a new row when typed in. */
  function input(r, c) {
    const i = h('input', {
      class: r < 0 ? 'chb-h' : 'chb-c', 'data-r': r, 'data-c': c, dir: 'auto', readonly: readOnly, spellcheck: 'false', autocomplete: 'off', maxlength: r < 0 ? 120 : 500,
      value: r < 0 ? data.cols[c].name : str(data.rows[r] && data.rows[r][c]), 'aria-label': r < 0 ? `Name of column ${c + 1}` : `${data.cols[c].name}, row ${r + 1}`,
    });
    if (readOnly) return i;
    i.addEventListener('input', () => {
      if (r < 0) data.cols[c].name = i.value.trim() || `Column ${c + 1}`;
      else {
        setCell(r, c, i.value);
        const next = body.rows.length;
        if (r === next - 1 && next < MAX_ROWS) body.append(line(next));
      }
      onChange(r < 0 ? 'shape' : 'cells');
    });
    i.addEventListener('blur', () => {
      if (drawing) return;
      const v = tidy && r >= 0 && data.rows[r] ? tidy(i.value, data.cols[c].id) : null;
      if (v != null && v !== i.value) { i.value = v; setCell(r, c, v); onChange('cells'); }
    });
    i.addEventListener('keydown', (e) => keys(e, r, c));
    i.addEventListener('paste', (e) => paste(e, r, c));
    i.addEventListener('focus', () => i.select());
    return i;
  }

  const line = (r) => h('tr', {},
    h('td', { class: 'chb-n' }, h('span', {}, r < data.rows.length ? String(r + 1) : ''),
      !readOnly && r < data.rows.length && h('button', { tabindex: '-1', title: 'Remove row', 'aria-label': `Remove row ${r + 1}`, onclick: () => { data.rows.splice(r, 1); onChange('cells'); draw(); } }, icon('x', 11))),
    data.cols.map((_, c) => h('td', {}, input(r, c))));

  let body = null;
  let drawing = false; // cells taken away lose the focus, but nothing was left
  function draw() {
    const top = box.scrollTop;
    const shown = Math.min(data.rows.length, max);
    body = h('tbody', {}, Array.from({ length: readOnly || data.rows.length >= MAX_ROWS ? shown : Math.max(5, shown + 1) }, (_, r) => line(r)));
    drawing = true;
    box.replaceChildren(h('table', {},
      h('thead', {}, h('tr', {}, h('th', { class: 'chb-n' }), data.cols.map((_, c) => h('th', {}, input(-1, c),
        !readOnly && data.cols.length > 1 && h('button', { class: 'chb-x', tabindex: '-1', title: 'Remove column', 'aria-label': `Remove column ${data.cols[c].name}`, onclick: () => { data.cols.splice(c, 1); data.rows.forEach((r) => r.splice(c, 1)); onChange('shape'); draw(); } }, icon('x', 11)))),
      !readOnly && h('th', { class: 'chb-add' }, h('button', { title: 'Add a column', 'aria-label': 'Add a column', onclick: () => { if (addCol()) { onChange('shape'); draw(); focus(-1, data.cols.length - 1); } } }, icon('plus', 14))))),
      body));
    drawing = false;
    box.scrollTop = top;
  }
  draw();
  box.cnDraw = draw;
  return box;
}
