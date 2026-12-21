// Table item: a grid of plain-text, number and checkbox cells.
// The data helpers live in table-model.js and formulas in formula.js; this file
// is the widget both views use. A formula cell shows its result, and the
// formula itself while it has the focus.
//
// Filters only decide which rows are drawn: `shown` holds those row objects, and
// rows you add, paste or edit stay in view (`keep`) until the filters change.
//
// Keys inside a cell: Tab / Shift+Tab move across (Tab in the last cell adds a
// row), Enter moves down (adding a row at the bottom), Shift+Enter is a line
// break, and the arrow keys leave the cell when the caret is at its edge.

import { h, clamp } from './dom.js';
import { icon } from './icons.js';
import { openMenu, toast } from './ui.js';
import { newItem } from './model.js';
import {
  COL_W, MIN_COL_W, MAX_COL_W, PAD_W, newCol, newRow, tableWidth, normalizeTable, isHeader,
  toBool, cellStr, cellValue, gridFromClipboard, tableFromGrid, sortRows, setColKind,
  calcTable, shownRows, activeFilters, setFilters, FILTERS, SUMS, sumsFor, summarize, restructure,
  MAX_PASTE_ROWS, MAX_PASTE_COLS,
} from './table-model.js';
import { isFormula, formulaRefs, cellName, colLetters, nameRef, renameInFormula, sameName, shiftFormula } from './formula.js';
import { openFilter, openFormulaHelp } from './table-pop.js';

/**
 * Entries features add to the column menu: fn({ it, col, rows, rect, mode }) => menu entries.
 * rows are the body rows in view. Change the data, then call api.change() and api.rerender().
 */
export const tableColumnMenus = [];

const CUT_MSG = `Only the first ${MAX_PASTE_ROWS} rows and ${MAX_PASTE_COLS} columns were pasted.`;

const isField = (el) => !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable);

/**
 * For the app's paste handler: tab-separated text with 2 or more columns,
 * pasted on an empty Tidy line or onto the Space canvas, becomes a new table.
 * Returns the new item, or null to let the paste go on as usual.
 */
export function tableFromPaste(dt, mode, ae) {
  if (mode === 'tidy') {
    if (!ae || !ae.closest || !ae.closest('.b-text')) return null;
    if (String(ae.value ?? ae.textContent ?? '').trim()) return null;
  } else if (isField(ae)) {
    return null;
  }
  const grid = gridFromClipboard(dt, 2);
  if (!grid) return null;
  if (grid.cut) toast(CUT_MSG);
  return newItem('table', tableFromGrid(grid));
}

export function tableWidget(it, c) {
  normalizeTable(it);
  const space = c.mode === 'space';
  it.w = tableWidth(it) + PAD_W;

  const table = h('table', { class: 'tbl-table nodrag' });
  const rzLayer = h('div', { class: 'tbl-rzs' });
  const colHandle = h('button', { class: 'tbl-h tbl-hc', title: 'Column options', 'aria-label': 'Column options' }, icon('grip-horizontal', 14));
  const rowHandle = h('button', { class: 'tbl-h tbl-hr', title: 'Row options', 'aria-label': 'Row options' }, icon('grip-vertical', 14));
  const fxLayer = h('div', { class: 'tbl-fxs' });
  const wrap = h('div', { class: 'tbl-wrap' }, table, rzLayer, fxLayer, colHandle, rowHandle);
  const bar = h('div', { class: 'tbl-bar nodrag' });
  const addRowBtn = h('button', { class: 'tbl-add tbl-add-row', title: 'Add row', 'aria-label': 'Add row' }, icon('plus', 14));
  const addColBtn = h('button', { class: 'tbl-add tbl-add-col', title: 'Add column', 'aria-label': 'Add column' }, icon('plus', 14));
  const moreBtn = h('button', { class: 'tbl-more', title: 'Table options', 'aria-label': 'Table options' }, icon('ellipsis', 14));
  const box = h('div', { class: `card tbl${space ? ' in-space' : ''}` },
    bar, h('div', { class: 'tbl-in' }, wrap, addRowBtn, addColBtn, moreBtn));

  let els = new Map(); // "rowId colId" -> textarea or checkbox button
  let cols = []; // <col> elements
  let hover = { r: 0, c: 0 };
  let probe = null;
  const key = (row, col) => `${row.id} ${col.id}`;
  let calc = calcTable(it);
  let shown = it.rows; // the rows drawn, in order
  const keep = new Set(); // ids of rows that stay in view whatever the filters say
  let foot = null;
  let sorted = null; // { id, dir }: the column just sorted, until something changes
  let editing = null; // { el, row, col } while a cell with text has the focus
  let renaming = null; // { old, cells } while a header that formulas use is edited
  let closePop = () => {};
  const bodyRows = () => shown.filter((r) => !isHeader(it, it.rows.indexOf(r)));
  const colName = (col) => (it.header && cellStr(it.rows[0].cells[col.id]).trim()) || `column ${colLetters(it.cols.indexOf(col))}`;

  // ---------- drawing ----------

  function draw(focus) {
    els = new Map();
    editing = null;
    renaming = null;
    calc = calcTable(it);
    if (focus && focus.r) keep.add(focus.r);
    const pass = new Set(shownRows(it, calc));
    shown = pass.size === it.rows.length ? it.rows : it.rows.filter((r) => pass.has(r) || keep.has(r.id));
    const realIdx = new Map(it.rows.map((r, i) => [r, i]));
    cols = it.cols.map((col) => h('col', { style: { width: `${col.w}px` } }));
    const body = h('tbody', {}, shown.map((row) => {
      const ri = realIdx.get(row);
      return h('tr', { class: isHeader(it, ri) ? 'tbl-head' : null }, it.cols.map((col, ci) => cellEl(row, col, ri, ci)));
    }));
    if (it.rows.length > (it.header ? 1 : 0) && !bodyRows().length) body.append(h('tr', { class: 'tbl-none' }, h('td', { colspan: it.cols.length }, 'No rows match')));
    foot = it.summary ? h('tfoot', {}, footRow()) : null;
    table.replaceChildren(h('colgroup', {}, cols), body, ...(foot ? [foot] : []));
    drawBar();
    applyWidths();
    showRefs();
    requestAnimationFrame(placeHandles);
    if (focus) {
      const row = shown.find((r) => r.id === focus.r) || shown[0];
      const col = it.cols.find((cc) => cc.id === focus.c) || it.cols[0];
      if (row) focusEl(els.get(key(row, col)), focus.where || 'end');
    }
    hover.r = Math.max(0, Math.min(hover.r, shown.length - 1));
    hover.c = Math.min(hover.c, it.cols.length - 1);
    placeHandles();
  }

  function cellEl(row, col, ri, ci) {
    const head = isHeader(it, ri);
    const kind = head ? 'text' : col.kind;
    const td = h(head ? 'th' : 'td', { class: `tbl-cell k-${kind}` });
    let el;
    if (kind === 'check') {
      const on = toBool(row.cells[col.id]);
      el = h('button', {
        class: `tbl-check${on ? ' on' : ''}`, role: 'checkbox', 'aria-checked': String(on), 'aria-label': `Row ${ri + 1}, column ${ci + 1}`,
      }, icon('check', 12));
      el.addEventListener('click', () => {
        const v = !toBool(row.cells[col.id]);
        row.cells[col.id] = v;
        el.classList.toggle('on', v);
        el.setAttribute('aria-checked', String(v));
        touched(row, col);
      });
      el.addEventListener('focus', () => setHover(shown.indexOf(row), it.cols.indexOf(col)));
    } else {
      el = h('textarea', {
        class: 'tbl-tx', rows: 1, dir: 'auto', spellcheck: 'true', placeholder: head ? `Column ${ci + 1}` : null,
        'aria-label': head ? `Column ${ci + 1} name` : `Row ${ri + 1}, column ${ci + 1}`,
      });
      el.addEventListener('input', () => {
        row.cells[col.id] = el.value;
        if (renaming) {
          const name = el.value.trim() ? el.value : renaming.old;
          renaming.cells.forEach(([r, id, text]) => { r.cells[id] = renameInFormula(text, renaming.old, name); });
        }
        placeHandles();
        touched(row, col);
      });
      el.addEventListener('paste', (e) => onPaste(e, row, col));
      el.addEventListener('focus', () => {
        setHover(shown.indexOf(row), it.cols.indexOf(col));
        editing = { el, row, col };
        paint(el, row, col);
        if (head) startRename(col);
        showRefs();
      });
      el.addEventListener('blur', () => {
        if (els.get(key(row, col)) !== el) return; // redrawn meanwhile
        editing = null;
        renaming = null;
        paint(el, row, col);
        showRefs();
      });
    }
    el.addEventListener('keydown', (e) => onKey(e, el, row, col));
    td.addEventListener('pointerdown', (e) => {
      if (e.target !== td || e.button !== 0) return;
      e.preventDefault();
      focusEl(el, 'end');
    });
    td.append(el);
    if (el.tagName === 'TEXTAREA') paint(el, row, col);
    if (head) td.append(sortBtn(col));
    els.set(key(row, col), el);
    return td;
  }

  /** Shows a text cell: the result of a formula, or the formula while it's being edited. */
  function paint(el, row, col) {
    const fx = calc.isFormula(row, col);
    const err = fx && calc.value(row, col).err;
    const text = fx && !(editing && editing.el === el) ? calc.text(row, col) : cellStr(row.cells[col.id]);
    if (el.value !== text) el.value = text;
    const td = el.parentNode;
    if (td) {
      td.classList.toggle('tbl-fx', fx);
      td.classList.toggle('tbl-err', !!err);
      td.classList.toggle('tbl-num', fx && !err && typeof calc.value(row, col).v === 'number');
    }
    const tip = err ? err.msg : fx ? row.cells[col.id] : '';
    if (tip) el.title = tip; else el.removeAttribute('title');
  }

  /** After a cell was edited in place: save, and bring results, the summary row and highlights up to date. */
  let recalcRaf = 0;
  function touched(row, col) {
    if (it.filters) keep.add(row.id);
    if (sorted) { sorted = null; markSorted(); }
    c.change();
    const had = calc.hasFormulas;
    if (!had && !it.summary && !isFormula(cellStr(row.cells[col.id]))) return;
    if (recalcRaf) return;
    recalcRaf = requestAnimationFrame(() => {
      recalcRaf = 0;
      calc = calcTable(it);
      if (had || calc.hasFormulas) {
        for (const r of shown) for (const cc of it.cols) {
          const el = els.get(key(r, cc));
          if (el && el.tagName === 'TEXTAREA' && (calc.isFormula(r, cc) || el.parentNode.classList.contains('tbl-fx'))) paint(el, r, cc);
        }
      }
      if (foot) foot.replaceChildren(footRow());
      showRefs();
    });
  }

  /** Formulas that use this column's name follow it while you type a new one. */
  function startRename(col) {
    const old = cellStr(it.rows[0].cells[col.id]);
    if (!calc.hasFormulas || !old.trim() || it.cols.some((x) => x !== col && sameName(it.rows[0].cells[x.id], old))) return;
    const cells = [];
    it.rows.slice(1).forEach((r) => it.cols.forEach((x) => {
      const t = r.cells[x.id];
      if (isFormula(t) && renameInFormula(t, old, `${old}*`) !== t) cells.push([r, x.id, t]);
    }));
    if (cells.length) renaming = { old, cells };
  }

  // ---------- summary row, filter bar, sort buttons ----------

  function footRow() {
    const rows = bodyRows();
    return h('tr', {}, it.cols.map((col) => {
      const s = summarize(col, rows, calc);
      const b = h('button', { class: `tbl-sum${s ? '' : ' none'}`, title: s && s.error ? s.error : 'Choose what to show' },
        s ? [h('span', { class: 'tbl-sum-l' }, s.label), h('span', { class: s.error ? 'tbl-sum-err' : null }, s.text)] : 'Calculate');
      b.addEventListener('click', () => menu(b, sumEntries(col)));
      return h('td', { class: 'tbl-foot' }, b);
    }));
  }

  function sumEntries(col) {
    const set = (v) => { if (v) { col.sum = v; it.summary = true; } else delete col.sum; done(); };
    return [
      { label: 'None', icon: 'minus', active: !col.sum, onClick: () => set(null) },
      ...sumsFor(col.kind).map((k) => ({ label: k === 'checked' ? 'Percent checked' : SUMS[k], icon: 'sigma', active: col.sum === k, onClick: () => set(k) })),
    ];
  }

  function toggleSummary() {
    if (it.summary) delete it.summary;
    else {
      it.summary = true;
      if (!it.cols.some((col) => col.sum)) it.cols.forEach((col) => { if (col.kind !== 'text') col.sum = col.kind === 'check' ? 'checked' : 'sum'; });
    }
    done();
  }

  function drawBar() {
    const list = it.filters || [];
    bar.hidden = !list.length;
    if (!list.length) { bar.replaceChildren(); return; }
    const total = it.rows.length - (it.header ? 1 : 0);
    const clear = h('button', { class: 'tbl-chip on', title: 'Clear filters', onclick: () => { closePop(); applyFilters([]); } },
      icon('list-filter', 13), `Filtered: ${bodyRows().length} of ${total} rows`, icon('x', 13));
    bar.replaceChildren(clear, ...list.map((f) => {
      const col = it.cols.find((x) => x.id === f.col);
      const b = h('button', { class: 'tbl-chip', title: 'Edit filter' }, `${colName(col).replace(/^column /, 'Column ')} ${FILTERS[f.op][0]}${FILTERS[f.op][1] ? ` ${f.value.trim() || '…'}` : ''}`);
      b.addEventListener('click', () => editFilter(col, b.getBoundingClientRect()));
      return b;
    }));
  }

  function applyFilters(list) {
    keep.clear();
    setFilters(it, list);
    c.change();
    draw();
  }

  function editFilter(col, rect) {
    closePop();
    if (bar.hidden) rect = new DOMRect(rect.x, rect.y + 34, rect.width, rect.height); // the bar is about to push the table down
    const others = () => (it.filters || []).filter((f) => f.col !== col.id);
    closePop = openFilter({
      rect, name: colName(col), kind: col.kind, filters: (it.filters || []).filter((f) => f.col === col.id),
      onChange: (list) => applyFilters([...others(), ...list.map((f) => ({ col: col.id, ...f }))]),
      onClose: () => {
        closePop = () => {};
        const active = activeFilters(it);
        if (active.length !== (it.filters || []).length) applyFilters(active);
      },
    });
  }

  function sortBtn(col) {
    const b = h('button', { class: 'tbl-sort', tabindex: '-1', 'data-col': col.id });
    b.addEventListener('click', () => sortBy(col, sorted && sorted.id === col.id && sorted.dir === 1 ? -1 : 1));
    drawSort(b);
    return b;
  }
  function drawSort(b) {
    const dir = sorted && sorted.id === b.dataset.col ? sorted.dir : 0;
    b.classList.toggle('on', !!dir);
    b.title = dir === 1 ? 'Sort descending' : 'Sort ascending';
    b.setAttribute('aria-label', b.title);
    b.replaceChildren(icon(dir === 1 ? 'arrow-up' : dir === -1 ? 'arrow-down' : 'arrow-up-down', 13));
  }
  const markSorted = () => table.querySelectorAll('.tbl-sort').forEach(drawSort);

  function sortBy(col, dir) {
    sortRows(it, col.id, dir);
    done();
    sorted = { id: col.id, dir };
    markSorted();
  }

  // ---------- writing a formula: labels, highlights, click to use a cell ----------

  let marked = [];
  function showRefs() {
    marked.forEach((td) => td.classList.remove('tbl-ref'));
    marked = [];
    const on = !!editing && editing.el.value.startsWith('=') && !isHeader(it, it.rows.indexOf(editing.row));
    box.classList.toggle('tbl-fxmode', on);
    if (!on) { fxLayer.replaceChildren(); return; }
    const real = shown.map((r) => it.rows.indexOf(r));
    // They open the column and row menus, as the handles they replace do.
    const label = (cls, style, text, title, open) => {
      const b = h('button', { class: cls, style, title, tabindex: '-1' }, text);
      b.addEventListener('mousedown', (e) => e.preventDefault()); // keep the formula focused, or the label goes away
      b.addEventListener('click', () => open(b));
      return b;
    };
    const letters = [...(table.rows[0] ? table.rows[0].cells : [])].slice(0, it.cols.length).map((td, i) => label('tbl-fx-c',
      { left: `${td.offsetLeft}px`, width: `${td.offsetWidth}px` }, colLetters(i), 'Column options', (b) => openColMenu(i, b)));
    const nums = real.map((r, i) => label('tbl-fx-r',
      { top: `${table.rows[i].offsetTop}px`, height: `${Math.min(34, table.rows[i].offsetHeight)}px` }, String(r + 1), 'Row options', (b) => openRowMenu(i, b)));
    fxLayer.replaceChildren(...letters, ...nums);
    const mark = (i, ci) => { const td = table.rows[i] && table.rows[i].cells[ci]; if (td) { td.classList.add('tbl-ref'); marked.push(td); } };
    for (const ref of formulaRefs(editing.el.value)) {
      const ci = ref.name != null ? it.cols.findIndex((x) => it.header && sameName(it.rows[0].cells[x.id], ref.name)) : -1;
      if (ref.name != null) { if (ci >= 0) mark(0, ci); continue; }
      real.forEach((r, i) => {
        if (r >= ref.r1 && r <= ref.r2) for (let k = ref.c1; k <= Math.min(ref.c2, it.cols.length - 1); k++) mark(i, k);
      });
    }
  }

  // After an operator, "(" or ",", clicking a cell writes its name instead of moving there.
  // Shift+click right after a cell makes it a range.
  let pick = null; // { td, range } from pointerdown to click
  wrap.addEventListener('pointerdown', (e) => {
    pick = null;
    const td = e.target.closest && e.target.closest('.tbl-cell');
    if (!editing || !td || e.button !== 0 || e.target.closest('.tbl-sort') || td.contains(editing.el) || !box.classList.contains('tbl-fxmode')) return;
    const before = editing.el.value.slice(0, editing.el.selectionStart);
    const range = e.shiftKey && /[A-Za-z]\$?\d+$/.test(before);
    if (!range && !/[=(,;+\-*/^&<>:]\s*$/.test(before)) return;
    pick = { td, range };
    if (e.target === td) e.stopPropagation(); // or the cell would take the focus
  }, true);
  wrap.addEventListener('mousedown', (e) => {
    if (!pick || !editing) return;
    e.preventDefault();
    e.stopPropagation();
    const { el } = editing;
    const { td, range } = pick;
    const r = it.rows.indexOf(shown[td.parentElement.rowIndex]);
    const name = isHeader(it, r) ? cellStr(it.rows[r].cells[it.cols[td.cellIndex].id]) : '';
    const byName = !range && name.trim() && it.cols.filter((x) => sameName(it.rows[r].cells[x.id], name)).length === 1;
    el.setRangeText((range ? ':' : '') + (byName ? nameRef(name) : cellName(r, td.cellIndex)), el.selectionStart, el.selectionEnd, 'end');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, true);
  wrap.addEventListener('click', (e) => { if (pick) { pick = null; e.preventDefault(); e.stopPropagation(); } }, true);

  function applyWidths() {
    it.cols.forEach((col, i) => { if (cols[i]) cols[i].style.width = `${col.w}px`; });
    table.style.width = `${tableWidth(it) + 1}px`;
    let x = 0;
    rzLayer.replaceChildren(...it.cols.map((col, i) => {
      x += col.w;
      const rz = h('div', { class: 'tbl-rz', style: { left: `${x - 3}px` }, title: 'Drag to resize' });
      rz.addEventListener('pointerdown', (e) => startColResize(e, i));
      return rz;
    }));
    syncW();
  }

  /** Keep the item's width equal to its columns, and the Space card with it. */
  function syncW() {
    it.w = tableWidth(it) + PAD_W;
    if (space) {
      const f = box.closest('.sitem');
      if (f && f.style.width !== `${it.w}px`) f.style.width = `${it.w}px`;
    }
  }

  // ---------- hover handles ----------

  function setHover(r, ci) {
    if (r < 0 || ci < 0) return;
    hover = { r, c: ci };
    placeHandles();
  }

  function placeHandles() {
    const tr = table.rows[hover.r];
    const td = tr && shown[hover.r] && tr.cells[hover.c];
    if (!td) { colHandle.hidden = true; rowHandle.hidden = true; return; }
    colHandle.hidden = false;
    rowHandle.hidden = false;
    colHandle.style.left = `${td.offsetLeft + td.offsetWidth / 2 - 12}px`;
    rowHandle.style.top = `${tr.offsetTop + Math.min(tr.offsetHeight / 2, 17) - 12}px`;
  }

  wrap.addEventListener('pointerover', (e) => {
    const td = e.target.closest && e.target.closest('td, th');
    if (!td || !td.classList.contains('tbl-cell') || !table.contains(td)) return;
    setHover(td.parentElement.rowIndex, td.cellIndex);
  });

  // ---------- focus and keys ----------

  function focusEl(el, where = 'end') {
    if (!el) return;
    el.focus({ preventScroll: true });
    if (el.tagName === 'TEXTAREA') {
      const n = where === 'start' ? 0 : el.value.length;
      el.setSelectionRange(n, n);
    }
    // Space pans on its own; only scroll in Tidy, where the page and the table can scroll.
    if (!space) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function go(ri, ci, where) {
    const row = shown[clamp(ri, 0, shown.length - 1)];
    if (!row) return;
    const col = it.cols[clamp(ci, 0, it.cols.length - 1)];
    focusEl(els.get(key(row, col)), where);
  }

  /** Is the caret on the first or last line of the textarea, as wrapped on screen? */
  function caretEdges(el) {
    if (!probe) probe = h('textarea', { class: 'tbl-tx tbl-probe', rows: 1, tabindex: '-1', 'aria-hidden': 'true' });
    el.parentNode.append(probe);
    probe.style.width = `${el.offsetWidth}px`;
    const height = (t) => { probe.value = t; probe.style.height = 'auto'; return probe.scrollHeight; };
    const hb = height(el.value.slice(0, el.selectionStart));
    const out = { first: hb <= height(''), last: hb >= height(el.value) };
    probe.remove();
    return out;
  }

  function onKey(e, el, row, col) {
    if (e.isComposing) return;
    const ri = shown.indexOf(row);
    const ci = it.cols.indexOf(col);
    const lastC = it.cols.length - 1;
    const lastR = shown.length - 1;
    const ta = el.tagName === 'TEXTAREA';
    const s = ta ? el.selectionStart : 0;
    const en = ta ? el.selectionEnd : 0;
    const len = ta ? el.value.length : 0;
    const mods = e.ctrlKey || e.metaKey || e.altKey;

    if (e.key === 'Tab' && !mods) {
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) {
        if (ci > 0) go(ri, ci - 1, 'end');
        else if (ri > 0) go(ri - 1, lastC, 'end');
      } else if (ci < lastC) go(ri, ci + 1, 'end');
      else if (ri < lastR) go(ri + 1, 0, 'end');
      else addRow(it.rows.length, 0);
      return;
    }
    if (e.key === 'Enter' && !mods) {
      if (e.shiftKey) { if (!ta) e.preventDefault(); return; } // line break inside the cell
      e.preventDefault();
      e.stopPropagation();
      if (ri < lastR) go(ri + 1, ci, 'end');
      else addRow(it.rows.length, ci);
      return;
    }
    if (!ta && !mods) {
      // A focused checkbox isn't a text field: keep Delete and letter keys away
      // from the view's shortcuts (which would delete the table or switch tools).
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        if (row.cells[col.id] !== false) { row.cells[col.id] = false; done({ r: row.id, c: col.id }); }
      }
      if (e.key.length === 1 || e.key === 'Delete' || e.key === 'Backspace') e.stopPropagation();
    }
    if (mods || e.shiftKey || s !== en) return;
    let to = null;
    // In right-to-left text the start of the cell is on its right.
    const [atL, atR] = ta && el.matches(':dir(rtl)') ? [s === len, s === 0] : [s === 0, s === len];
    if (e.key === 'ArrowLeft' && atL && ci > 0) to = [ri, ci - 1, 'end'];
    else if (e.key === 'ArrowRight' && atR && ci < lastC) to = [ri, ci + 1, 'start'];
    else if (e.key === 'ArrowUp' && ri > 0 && (!ta || s === 0 || caretEdges(el).first)) to = [ri - 1, ci, 'end'];
    else if (e.key === 'ArrowDown' && ri < lastR && (!ta || s === len || caretEdges(el).last)) to = [ri + 1, ci, 'end'];
    if (to) {
      e.preventDefault();
      e.stopPropagation();
      go(...to);
    }
  }

  // ---------- changes ----------

  function done(focus) {
    sorted = null;
    syncW();
    c.change();
    draw(focus);
  }

  function addRow(at, focusCi = 0) {
    const row = newRow(it.cols);
    // A new row starts with what the filters ask for, where that's clear.
    for (const f of activeFilters(it)) {
      if (f.op === 'is') row.cells[f.col] = f.value.trim();
      else if (f.op === 'checked') row.cells[f.col] = true;
    }
    keep.add(row.id);
    restructure(it, () => it.rows.splice(at, 0, row));
    done({ r: row.id, c: it.cols[clamp(focusCi, 0, it.cols.length - 1)].id, where: 'start' });
  }

  function addCol(at) {
    const col = newCol(COL_W);
    restructure(it, () => it.cols.splice(at, 0, col));
    it.rows.forEach((r) => { r.cells[col.id] = ''; });
    done({ r: (shown[0] || it.rows[0]).id, c: col.id, where: 'start' });
  }

  function removeRow(row) {
    if (it.rows.length < 2) return;
    restructure(it, () => it.rows.splice(it.rows.indexOf(row), 1));
    done();
  }

  function removeCol(ci) {
    if (it.cols.length < 2) return;
    const col = it.cols[ci];
    restructure(it, () => it.cols.splice(ci, 1));
    it.rows.forEach((r) => { delete r.cells[col.id]; });
    setFilters(it, (it.filters || []).filter((f) => f.col !== col.id));
    hover.c = Math.min(ci, it.cols.length - 1);
    done();
  }

  /** Moves a row past the next one in view, which may skip rows a filter hides. */
  function moveRow(row, d) {
    const vi = shown.indexOf(row) + d;
    const other = shown[vi];
    if (!other || isHeader(it, it.rows.indexOf(other)) || isHeader(it, it.rows.indexOf(row))) return;
    keep.add(row.id);
    restructure(it, () => {
      const to = it.rows.indexOf(other);
      it.rows.splice(it.rows.indexOf(row), 1);
      it.rows.splice(to, 0, row);
    });
    hover.r = vi;
    done();
  }

  function moveCol(ci, d) {
    const to = ci + d;
    if (to < 0 || to >= it.cols.length) return;
    restructure(it, () => {
      const [col] = it.cols.splice(ci, 1);
      it.cols.splice(to, 0, col);
    });
    hover.c = to;
    done();
  }

  /** The first formula in a column and the empty cells in view it could fill, or null. */
  function fillSource(col) {
    if (col.kind === 'check') return null;
    const from = bodyRows().find((r) => isFormula(r.cells[col.id]));
    const empty = from ? bodyRows().filter((r) => !cellStr(r.cells[col.id]).trim()) : [];
    return empty.length ? { from, empty } : null;
  }

  function fillDown(col) {
    const { from, empty } = fillSource(col);
    const at = it.rows.indexOf(from);
    empty.forEach((r) => { r.cells[col.id] = shiftFormula(from.cells[col.id], it.rows.indexOf(r) - at); });
    done();
  }

  function toggleHeader() {
    it.header = !it.header;
    if (it.header) {
      // Header cells are always text.
      const first = it.rows[0];
      it.cols.forEach((col) => { if (typeof first.cells[col.id] === 'boolean') first.cells[col.id] = first.cells[col.id] ? 'Yes' : ''; });
    }
    done();
  }

  function onPaste(e, row, col) {
    const grid = gridFromClipboard(e.clipboardData);
    if (!grid) return;
    e.preventDefault();
    e.stopPropagation();
    const c0 = it.cols.indexOf(col);
    // Rows a filter hides are left alone: what's pasted goes into the rows in view, then new ones.
    const rows = shown.slice(shown.indexOf(row), shown.indexOf(row) + grid.length);
    restructure(it, () => {
      while (it.cols.length < c0 + grid[0].length) {
        const nc = newCol(COL_W);
        it.cols.push(nc);
        it.rows.forEach((r) => { r.cells[nc.id] = ''; });
      }
      while (rows.length < grid.length) { const r = newRow(it.cols); it.rows.push(r); rows.push(r); }
    });
    grid.forEach((vals, i) => {
      const ri = it.rows.indexOf(rows[i]);
      keep.add(rows[i].id);
      vals.forEach((v, k) => {
        const cc = it.cols[c0 + k];
        rows[i].cells[cc.id] = cellValue(it, cc, ri, v);
      });
    });
    done({ r: rows[rows.length - 1].id, c: it.cols[c0 + grid[0].length - 1].id, where: 'end' });
    if (grid.cut) toast(CUT_MSG);
  }

  // ---------- column resize ----------

  let resizing = false;
  function startColResize(e, i) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const col = it.cols[i];
    const scale = box.getBoundingClientRect().width / (box.offsetWidth || 1) || 1;
    const sx = e.clientX;
    const w0 = col.w;
    let raf = 0;
    resizing = true;
    document.body.classList.add('tbl-resizing');
    const move = (ev) => {
      col.w = clamp(Math.round(w0 + (ev.clientX - sx) / scale), MIN_COL_W, MAX_COL_W);
      applyWidths();
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; placeHandles(); });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('tbl-resizing');
      resizing = false;
      placeHandles();
      if (col.w !== w0) c.change();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  // Resizing the Space card scales the columns to fit it. Watch the frame's
  // style rather than its layout, so this works the moment the width is set.
  let mo = null;
  let base = null; // column widths when this resize began
  let baseTimer = 0;
  function fitToFrame(f) {
    if (resizing) return;
    const w = parseFloat(f.style.width);
    if (!Number.isFinite(w)) return;
    const target = Math.round(w) - PAD_W;
    if (Math.abs(target - tableWidth(it)) <= 1) return;
    if (!base || base.length !== it.cols.length) base = it.cols.map((col) => col.w);
    clearTimeout(baseTimer);
    baseTimer = setTimeout(() => { base = null; }, 600);
    const sum0 = base.reduce((a, b) => a + b, 0) || 1;
    it.cols.forEach((col, i) => { col.w = clamp(Math.round((base[i] * target) / sum0), MIN_COL_W, MAX_COL_W); });
    const last = it.cols[it.cols.length - 1];
    last.w = clamp(last.w + target - tableWidth(it), MIN_COL_W, MAX_COL_W);
    applyWidths(); // if the columns can't get that narrow, this widens the card back
    placeHandles();
  }
  if (space) {
    queueMicrotask(() => {
      const f = box.closest('.sitem');
      if (!f) return;
      mo = new MutationObserver(() => fitToFrame(f));
      mo.observe(f, { attributes: true, attributeFilter: ['style'] });
    });
  }

  // ---------- menus ----------

  const at = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.bottom + 4, flipY: r.top };
  };

  /** Column and row menus are long: let them grow past the usual menu height, inside the window. */
  function menu(anchor, entries) {
    openMenu(at(anchor), entries);
    const m = document.body.lastElementChild;
    if (!m || !m.classList.contains('menu')) return;
    m.classList.add('tbl-menu');
    const r = m.getBoundingClientRect();
    const a = anchor.getBoundingClientRect();
    let y = a.bottom + 4;
    if (y + r.height > innerHeight - 8) y = Math.max(8, Math.min(a.top - r.height - 4, innerHeight - r.height - 8));
    m.style.top = `${Math.round(y)}px`;
  }

  colHandle.addEventListener('click', () => openColMenu(hover.c, colHandle));
  rowHandle.addEventListener('click', () => openRowMenu(hover.r, rowHandle));

  function openColMenu(ci, anchor) {
    const col = it.cols[ci];
    if (!col) return;
    const kinds = [['text', 'Text', 'type'], ['number', 'Number', 'hash'], ['check', 'Checkbox', 'square-check']];
    const kind = kinds.find(([k]) => k === col.kind);
    const rect = anchor.getBoundingClientRect();
    const fill = fillSource(col);
    const more = tableColumnMenus.flatMap((fn) => fn({ it, col, rows: bodyRows(), rect, mode: c.mode }) || []);
    const entries = [
      { label: 'Sort ascending', icon: 'arrow-down-a-z', onClick: () => sortBy(col, 1) },
      { label: 'Sort descending', icon: 'arrow-up-z-a', onClick: () => sortBy(col, -1) },
      { label: 'Filter…', icon: 'list-filter', onClick: () => editFilter(col, rect) },
      { label: 'Summary', icon: 'sigma', children: () => sumEntries(col) },
      {
        label: `Type: ${kind[1].toLowerCase()}`, icon: kind[2],
        children: () => kinds.map(([k, label, ic]) => ({ label, icon: ic, active: col.kind === k, onClick: () => { setColKind(it, col.id, k); done(); } })),
      },
      'sep',
      ...(fill ? [{ label: 'Fill formula down', icon: 'arrow-down-to-line', onClick: () => fillDown(col) }] : []),
      ...more,
      ...(fill || more.length ? ['sep'] : []),
      { label: 'Insert left', icon: 'arrow-left-to-line', onClick: () => addCol(ci) },
      { label: 'Insert right', icon: 'arrow-right-to-line', onClick: () => addCol(ci + 1) },
    ];
    if (ci > 0) entries.push({ label: 'Move left', icon: 'move-left', onClick: () => moveCol(ci, -1) });
    if (ci < it.cols.length - 1) entries.push({ label: 'Move right', icon: 'move-right', onClick: () => moveCol(ci, 1) });
    if (it.cols.length > 1) entries.push('sep', { label: 'Delete column', icon: 'trash-2', danger: true, onClick: () => removeCol(ci) });
    menu(anchor, entries);
  }

  function openRowMenu(vi, anchor) {
    const row = shown[vi];
    if (!row) return;
    const ri = it.rows.indexOf(row);
    const head = isHeader(it, ri);
    const first = it.header ? 1 : 0;
    const entries = [];
    if (!head) entries.push({ label: 'Insert above', icon: 'arrow-up-to-line', onClick: () => addRow(ri) });
    entries.push({ label: 'Insert below', icon: 'arrow-down-to-line', onClick: () => addRow(ri + 1) });
    if (!head && vi > first) entries.push({ label: 'Move up', icon: 'move-up', onClick: () => moveRow(row, -1) });
    if (!head && vi < shown.length - 1) entries.push({ label: 'Move down', icon: 'move-down', onClick: () => moveRow(row, 1) });
    if (it.rows.length > 1) entries.push('sep', { label: 'Delete row', icon: 'trash-2', danger: true, onClick: () => removeRow(row) });
    menu(anchor, entries);
  }

  moreBtn.addEventListener('click', () => {
    menu(moreBtn, [
      { label: 'Header row', icon: it.header ? 'square-check' : 'square', onClick: toggleHeader },
      { label: 'Summary row', icon: it.summary ? 'square-check' : 'square', onClick: toggleSummary },
      { label: 'Formula help', icon: 'square-function', onClick: () => { const r = moreBtn.getBoundingClientRect(); closePop(); closePop = openFormulaHelp(r); } },
      'sep',
      { label: 'Delete table', icon: 'trash-2', danger: true, onClick: () => c.remove && c.remove() },
    ]);
  });

  addRowBtn.addEventListener('click', () => addRow(it.rows.length, 0));
  addColBtn.addEventListener('click', () => addCol(it.cols.length));

  draw();
  box.cnFocus = () => go(0, 0, 'end');
  box.cnDestroy = () => { closePop(); cancelAnimationFrame(recalcRaf); if (mo) mo.disconnect(); clearTimeout(baseTimer); };
  return box;
}
