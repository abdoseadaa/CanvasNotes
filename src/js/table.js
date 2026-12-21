// Table item: a grid of plain-text, number and checkbox cells.
// The data helpers live in table-model.js; this file is the widget both views use.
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
  MAX_PASTE_ROWS, MAX_PASTE_COLS,
} from './table-model.js';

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
  const wrap = h('div', { class: 'tbl-wrap' }, table, rzLayer, colHandle, rowHandle);
  const addRowBtn = h('button', { class: 'tbl-add tbl-add-row', title: 'Add row', 'aria-label': 'Add row' }, icon('plus', 14));
  const addColBtn = h('button', { class: 'tbl-add tbl-add-col', title: 'Add column', 'aria-label': 'Add column' }, icon('plus', 14));
  const moreBtn = h('button', { class: 'tbl-more', title: 'Table options', 'aria-label': 'Table options' }, icon('ellipsis', 14));
  const box = h('div', { class: `card tbl${space ? ' in-space' : ''}` },
    h('div', { class: 'tbl-in' }, wrap, addRowBtn, addColBtn, moreBtn));

  let els = new Map(); // "rowId colId" -> textarea or checkbox button
  let cols = []; // <col> elements
  let hover = { r: 0, c: 0 };
  let probe = null;
  const key = (row, col) => `${row.id} ${col.id}`;

  // ---------- drawing ----------

  function draw(focus) {
    els = new Map();
    cols = it.cols.map((col) => h('col', { style: { width: `${col.w}px` } }));
    const body = h('tbody', {}, it.rows.map((row, ri) => h('tr', { class: isHeader(it, ri) ? 'tbl-head' : null },
      it.cols.map((col, ci) => cellEl(row, col, ri, ci)))));
    table.replaceChildren(h('colgroup', {}, cols), body);
    applyWidths();
    requestAnimationFrame(placeHandles);
    if (focus) {
      const row = it.rows.find((r) => r.id === focus.r) || it.rows[0];
      const col = it.cols.find((cc) => cc.id === focus.c) || it.cols[0];
      focusEl(els.get(key(row, col)), focus.where || 'end');
    }
    hover.r = Math.min(hover.r, it.rows.length - 1);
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
        c.change();
      });
    } else {
      el = h('textarea', {
        class: 'tbl-tx', rows: 1, dir: 'auto', spellcheck: 'true', placeholder: head ? `Column ${ci + 1}` : null,
        'aria-label': head ? `Column ${ci + 1} name` : `Row ${ri + 1}, column ${ci + 1}`,
      });
      el.value = cellStr(row.cells[col.id]);
      el.addEventListener('input', () => { row.cells[col.id] = el.value; placeHandles(); c.change(); });
      el.addEventListener('paste', (e) => onPaste(e, row, col));
    }
    el.addEventListener('keydown', (e) => onKey(e, el, row, col));
    el.addEventListener('focus', () => setHover(it.rows.indexOf(row), it.cols.indexOf(col)));
    td.addEventListener('pointerdown', (e) => {
      if (e.target !== td || e.button !== 0) return;
      e.preventDefault();
      focusEl(el, 'end');
    });
    td.append(el);
    els.set(key(row, col), el);
    return td;
  }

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
    const td = tr && tr.cells[hover.c];
    if (!td) { colHandle.hidden = true; rowHandle.hidden = true; return; }
    colHandle.hidden = false;
    rowHandle.hidden = false;
    colHandle.style.left = `${td.offsetLeft + td.offsetWidth / 2 - 12}px`;
    rowHandle.style.top = `${tr.offsetTop + Math.min(tr.offsetHeight / 2, 17) - 12}px`;
  }

  wrap.addEventListener('pointerover', (e) => {
    const td = e.target.closest && e.target.closest('td, th');
    if (!td || !table.contains(td)) return;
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
    const row = it.rows[clamp(ri, 0, it.rows.length - 1)];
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
    const ri = it.rows.indexOf(row);
    const ci = it.cols.indexOf(col);
    const lastC = it.cols.length - 1;
    const lastR = it.rows.length - 1;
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
      else addRow(lastR + 1, 0);
      return;
    }
    if (e.key === 'Enter' && !mods) {
      if (e.shiftKey) { if (!ta) e.preventDefault(); return; } // line break inside the cell
      e.preventDefault();
      e.stopPropagation();
      if (ri < lastR) go(ri + 1, ci, 'end');
      else addRow(lastR + 1, ci);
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
    syncW();
    c.change();
    draw(focus);
  }

  function addRow(at, focusCi = 0) {
    const row = newRow(it.cols);
    it.rows.splice(at, 0, row);
    done({ r: row.id, c: it.cols[clamp(focusCi, 0, it.cols.length - 1)].id, where: 'start' });
  }

  function addCol(at) {
    const col = newCol(COL_W);
    it.cols.splice(at, 0, col);
    it.rows.forEach((r) => { r.cells[col.id] = ''; });
    done({ r: it.rows[0].id, c: col.id, where: 'start' });
  }

  function removeRow(ri) {
    if (it.rows.length < 2) return;
    it.rows.splice(ri, 1);
    hover.r = Math.min(ri, it.rows.length - 1);
    done();
  }

  function removeCol(ci) {
    if (it.cols.length < 2) return;
    const [col] = it.cols.splice(ci, 1);
    it.rows.forEach((r) => { delete r.cells[col.id]; });
    hover.c = Math.min(ci, it.cols.length - 1);
    done();
  }

  function moveRow(ri, d) {
    const to = ri + d;
    const first = it.header ? 1 : 0;
    if (ri < first || to < first || to >= it.rows.length) return;
    const [row] = it.rows.splice(ri, 1);
    it.rows.splice(to, 0, row);
    hover.r = to;
    done();
  }

  function moveCol(ci, d) {
    const to = ci + d;
    if (to < 0 || to >= it.cols.length) return;
    const [col] = it.cols.splice(ci, 1);
    it.cols.splice(to, 0, col);
    hover.c = to;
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
    const r0 = it.rows.indexOf(row);
    const c0 = it.cols.indexOf(col);
    while (it.cols.length < c0 + grid[0].length) {
      const nc = newCol(COL_W);
      it.cols.push(nc);
      it.rows.forEach((r) => { r.cells[nc.id] = ''; });
    }
    while (it.rows.length < r0 + grid.length) it.rows.push(newRow(it.cols));
    grid.forEach((vals, i) => vals.forEach((v, k) => {
      const cc = it.cols[c0 + k];
      it.rows[r0 + i].cells[cc.id] = cellValue(it, cc, r0 + i, v);
    }));
    done({ r: it.rows[r0 + grid.length - 1].id, c: it.cols[c0 + grid[0].length - 1].id, where: 'end' });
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

  colHandle.addEventListener('click', () => {
    const ci = hover.c;
    const col = it.cols[ci];
    if (!col) return;
    const kinds = [['text', 'Text', 'type'], ['number', 'Number', 'hash'], ['check', 'Checkbox', 'square-check']];
    const entries = [{ heading: 'Type' }];
    for (const [k, label, ic] of kinds) {
      entries.push({ label, icon: ic, active: col.kind === k, onClick: () => { setColKind(it, col.id, k); done(); } });
    }
    entries.push('sep',
      { label: 'Sort ascending', icon: 'arrow-down-a-z', onClick: () => { sortRows(it, col.id, 1); done(); } },
      { label: 'Sort descending', icon: 'arrow-up-z-a', onClick: () => { sortRows(it, col.id, -1); done(); } },
      'sep',
      { label: 'Insert left', icon: 'arrow-left-to-line', onClick: () => addCol(ci) },
      { label: 'Insert right', icon: 'arrow-right-to-line', onClick: () => addCol(ci + 1) });
    if (ci > 0) entries.push({ label: 'Move left', icon: 'move-left', onClick: () => moveCol(ci, -1) });
    if (ci < it.cols.length - 1) entries.push({ label: 'Move right', icon: 'move-right', onClick: () => moveCol(ci, 1) });
    if (it.cols.length > 1) entries.push('sep', { label: 'Delete column', icon: 'trash-2', danger: true, onClick: () => removeCol(ci) });
    menu(colHandle, entries);
  });

  rowHandle.addEventListener('click', () => {
    const ri = hover.r;
    if (!it.rows[ri]) return;
    const head = isHeader(it, ri);
    const first = it.header ? 1 : 0;
    const entries = [];
    if (!head) entries.push({ label: 'Insert above', icon: 'arrow-up-to-line', onClick: () => addRow(ri) });
    entries.push({ label: 'Insert below', icon: 'arrow-down-to-line', onClick: () => addRow(ri + 1) });
    if (!head && ri > first) entries.push({ label: 'Move up', icon: 'move-up', onClick: () => moveRow(ri, -1) });
    if (!head && ri < it.rows.length - 1) entries.push({ label: 'Move down', icon: 'move-down', onClick: () => moveRow(ri, 1) });
    if (it.rows.length > 1) entries.push('sep', { label: 'Delete row', icon: 'trash-2', danger: true, onClick: () => removeRow(ri) });
    menu(rowHandle, entries);
  });

  moreBtn.addEventListener('click', () => {
    menu(moreBtn, [
      { label: 'Header row', icon: it.header ? 'square-check' : 'square', onClick: toggleHeader },
      'sep',
      { label: 'Delete table', icon: 'trash-2', danger: true, onClick: () => c.remove && c.remove() },
    ]);
  });

  addRowBtn.addEventListener('click', () => addRow(it.rows.length, 0));
  addColBtn.addEventListener('click', () => addCol(it.cols.length));

  draw();
  box.cnFocus = () => go(0, 0, 'end');
  box.cnDestroy = () => { if (mo) mo.disconnect(); clearTimeout(baseTimer); };
  return box;
}
