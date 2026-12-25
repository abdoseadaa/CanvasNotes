// Block selection in Tidy. Each block is its own editor, so a text selection
// can't cross blocks; instead, a drag that leaves its first block (or starts
// in the page margin) selects whole blocks. Shift+click selects a range, and
// Ctrl+A selects the page once the current block's text is all selected.
// Selected blocks can be copied, cut, deleted or sent to an AI action, and
// copied blocks paste back in as blocks.

import { h } from './dom.js';
import { icon } from './icons.js';
import { itemText, uid } from './model.js';
import { sanitizeHTML } from './rich.js';
import { getItemActions } from './api.js';
import { dbPrint, dbTable } from './db-print.js';
import { codeFence, mathFence, codeHtml, mathHtml, requestAsCode } from './code-text.js';
import { openMenu, toast } from './ui.js';

const MIME = 'application/x-canvasnotes-blocks+json';
const NO_DRAG = 'button, input, select, textarea, video, audio, iframe, canvas, a[href], .gutter, .b-table, .b-drawing, .tbl, .db, .free-drag > .blk-body, .stk-size, .rq-res, .rq-panel';

/**
 * opts: { board, ctx, scroller, col, rows (Map id -> row), removeBlock(it, save), insertItems(items) }
 * Returns { destroy() }.
 */
export function setupBlockSelect(opts) {
  const { board, ctx, scroller, col, rows } = opts;
  const sel = new Set();
  let anchor = null; // item id the range starts from
  let drag = null;

  const rowList = () => [...col.querySelectorAll(':scope > .blk')];
  const itemOf = (id) => board.items.find((i) => i.id === id);
  const selected = () => board.items.filter((it) => sel.has(it.id));
  const rowOfEl = (el) => (el && el.closest ? el.closest('.tidy > .blk') : null);

  // ---------- the bar ----------

  const count = h('span', { class: 'tsel-count' });
  const aiBtn = h('button', { class: 'tsel-btn tsel-ai', title: 'AI actions', onclick: () => aiMenu() }, icon('sparkles', 15), h('span', {}, 'AI'));
  const bar = h('div', { class: 'tsel-bar', role: 'toolbar', 'aria-label': 'Selected blocks' },
    count,
    h('div', { class: 'tsel-sep' }),
    aiBtn,
    h('button', { class: 'tsel-btn', title: 'Copy (Ctrl+C)', onclick: () => copy(false) }, icon('copy', 15)),
    h('button', { class: 'tsel-btn danger', title: 'Delete (Del)', onclick: () => removeSelected() }, icon('trash-2', 15)));
  bar.addEventListener('pointerdown', (e) => e.preventDefault());
  document.body.append(bar);

  function placeBar() {
    if (!sel.size) { bar.classList.remove('show'); return; }
    const first = rowList().find((r) => sel.has(r.dataset.id));
    if (!first) { bar.classList.remove('show'); return; }
    bar.classList.add('show');
    const body = first.querySelector('.blk-body') || first;
    const r = body.getBoundingClientRect();
    const sr = scroller.getBoundingClientRect();
    const bh = bar.offsetHeight;
    const y = Math.max(sr.top + 8, Math.min(r.top - bh - 8, sr.bottom - bh - 8));
    bar.style.left = `${Math.round(Math.max(sr.left + 8, r.left))}px`;
    bar.style.top = `${Math.round(y)}px`;
  }

  function paint() {
    for (const [id, row] of rows) row.classList.toggle('blk-selected', sel.has(id));
    const n = sel.size;
    count.textContent = n === 1 ? '1 block' : `${n} blocks`;
    const acts = n ? getItemActions(selected(), { mode: 'tidy', board }) : [];
    aiBtn.hidden = !acts.length;
    col.classList.toggle('has-blk-sel', n > 0);
    placeBar();
  }

  function setSel(ids) {
    sel.clear();
    for (const id of ids) sel.add(id);
    paint();
  }

  function clear() {
    if (!sel.size) return;
    sel.clear();
    anchor = null;
    paint();
  }

  /** Leaves text editing so keys go to the selection, not an editor. */
  function leaveText() {
    const ae = document.activeElement;
    if (ae && col.contains(ae)) ae.blur();
    const s = window.getSelection();
    if (s) s.removeAllRanges();
    scroller.focus({ preventScroll: true });
  }

  function selectRange(a, b) {
    const list = rowList().map((r) => r.dataset.id);
    const i = list.indexOf(a);
    const j = list.indexOf(b);
    if (i < 0 || j < 0) return;
    setSel(list.slice(Math.min(i, j), Math.max(i, j) + 1));
  }

  function selectAll() {
    anchor = null;
    leaveText();
    setSel(rowList().map((r) => r.dataset.id));
  }

  // ---------- drag ----------

  const docY = (clientY) => clientY + scroller.scrollTop - scroller.getBoundingClientRect().top;

  function rowsBetween(y1, y2) {
    const top = Math.min(y1, y2);
    const bot = Math.max(y1, y2);
    return rowList().filter((r) => {
      const rr = r.getBoundingClientRect();
      const a = docY(rr.top);
      const b = docY(rr.bottom);
      return b > top && a < bot;
    }).map((r) => r.dataset.id);
  }

  function onPointerDown(e) {
    if (e.button !== 0) return;
    const t = e.target;
    if (bar.contains(t) || (t.closest && t.closest('.menu, .popover'))) return;
    if (!scroller.contains(t)) { clear(); return; }
    const row = rowOfEl(t);

    // Shift+click on another block: select the range from the current block.
    if (e.shiftKey && row) {
      const ae = document.activeElement;
      const from = anchor || (rowOfEl(ae) && rowOfEl(ae).dataset.id);
      if (from && from !== row.dataset.id) {
        e.preventDefault();
        anchor = from;
        leaveText();
        selectRange(from, row.dataset.id);
        return;
      }
    }
    clear();
    if (row && t.closest(NO_DRAG)) return;
    if (!row && t.closest && t.closest('.tidy-tail, .tidy-top, button, input')) return;
    drag = { startY: docY(e.clientY), x: e.clientX, y: e.clientY, row: row ? row.dataset.id : null, on: false };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
  }

  function onPointerMove(e) {
    if (!drag) return;
    const y = docY(e.clientY);
    if (!drag.on) {
      if (drag.row) {
        // Still inside the first block: that's an ordinary text selection.
        const r = rows.get(drag.row);
        if (!r) return;
        const rr = r.getBoundingClientRect();
        if (e.clientY >= rr.top && e.clientY <= rr.bottom) return;
      } else if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) {
        return;
      }
      drag.on = true;
      document.body.classList.add('tsel-dragging');
      leaveText();
    }
    const s = window.getSelection();
    if (s && s.rangeCount) s.removeAllRanges();
    setSel(rowsBetween(drag.startY, y));
    const sr = scroller.getBoundingClientRect();
    if (e.clientY < sr.top + 40) scroller.scrollTop -= 14;
    else if (e.clientY > sr.bottom - 40) scroller.scrollTop += 14;
  }

  function onPointerUp() {
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    if (drag && drag.on) {
      document.body.classList.remove('tsel-dragging');
      anchor = drag.row || [...sel][0] || null;
      scroller.focus({ preventScroll: true });
    }
    drag = null;
  }

  const noSelectWhileDragging = (e) => { if (drag && drag.on) e.preventDefault(); };

  // ---------- keys ----------

  const inTextField = (el) => el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

  /** Keys and the clipboard belong to a drawing being edited. */
  const inDrawing = () => document.body.classList.contains('dw-open') || !!(document.activeElement && document.activeElement.closest('.dw'));

  function onKey(e) {
    if (e.defaultPrevented || e.isComposing || inDrawing()) return;
    const ae = document.activeElement;
    const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
    const k = e.key.toLowerCase();

    if (mod && k === 'a' && !e.shiftKey) {
      if (document.querySelector('.modal, .palette, .ai-page')) return;
      if (sel.size) { e.preventDefault(); selectAll(); return; }
      const rt = ae && ae.closest && ae.closest('.rt');
      if (rt && col.contains(rt) && rt.cnEditor) {
        const ed = rt.cnEditor;
        const c = ed.caret();
        const all = !ed.length() || (c && c.start === 0 && c.end === ed.length());
        if (all) { e.preventDefault(); selectAll(); }
        return; // first press: the editor selects its own text
      }
      if (ae && ae.closest && ae.closest('.rq-scroll')) return; // the answer selects its own text
      if (!inTextField(ae) && (!ae || ae === document.body || scroller.contains(ae))) { e.preventDefault(); selectAll(); }
      return;
    }

    if (!sel.size || inTextField(ae) || document.querySelector('.modal, .ai-page')) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); clear(); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeSelected(); return; }
    if (mod && (k === 'c' || k === 'x')) { e.preventDefault(); copy(k === 'x'); return; }
    if (e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const list = rowList().map((r) => r.dataset.id);
      const idx = list.map((id, i) => (sel.has(id) ? i : -1)).filter((i) => i >= 0);
      const a = anchor && list.includes(anchor) ? anchor : list[idx[0]];
      const ai = list.indexOf(a);
      const far = list.indexOf(a) === idx[0] ? idx[idx.length - 1] : idx[0];
      const to = Math.max(0, Math.min(list.length - 1, far + (e.key === 'ArrowUp' ? -1 : 1)));
      anchor = a;
      setSel(list.slice(Math.min(ai, to), Math.max(ai, to) + 1));
      const r = rows.get(list[to]);
      if (r) r.scrollIntoView({ block: 'nearest' });
    }
  }

  // ---------- actions ----------

  function removeSelected() {
    const items = selected();
    if (!items.length) return;
    for (const it of items) opts.removeBlock(it, false);
    clear();
    ctx.change();
    toast(items.length === 1 ? 'Deleted 1 block' : `Deleted ${items.length} blocks`, 5000);
  }

  function aiMenu() {
    const acts = getItemActions(selected(), { mode: 'tidy', board });
    if (!acts.length) return;
    const r = aiBtn.getBoundingClientRect();
    openMenu({ x: r.left, y: r.bottom + 4, flipY: r.top, fit: true }, acts);
  }

  function copy(cut) {
    const items = selected();
    if (!items.length) return;
    // One code or math block copies as it is; among other blocks it is fenced.
    const text = items.length === 1 && ['code', 'math'].includes(items[0].type) ? items[0].text || items[0].tex || '' : items.map(plainBlock).filter((s) => s !== null).join('\n');
    const html = items.map(htmlBlock).join('');
    const json = JSON.stringify(items.filter((it) => it.type !== 'arrow'));
    const onCopy = (ev) => {
      ev.preventDefault();
      ev.clipboardData.setData('text/plain', text);
      ev.clipboardData.setData('text/html', html);
      ev.clipboardData.setData(MIME, json);
    };
    document.addEventListener('copy', onCopy, true);
    let ok = false;
    try { ok = document.execCommand('copy'); } finally { document.removeEventListener('copy', onCopy, true); }
    if (!ok) { toast("Couldn't copy."); return; }
    if (cut) removeSelected();
    else toast(items.length === 1 ? 'Copied 1 block' : `Copied ${items.length} blocks`, 2500);
  }

  // Blocks copied here paste back in as blocks, after the current line.
  function onPaste(e) {
    if (inDrawing()) return;
    const items = pastedBlocks(e.clipboardData);
    if (!items) return;
    const ae = document.activeElement;
    if (ae && ae.closest && ae.closest('.popover, .modal, .palette, .ai-page, #board-title')) return;
    if (ae && ae.closest && ae.closest('.b-table, .b-code, .b-math, .b-request')) return;
    if (!items.length) return;
    e.preventDefault();
    e.stopPropagation();
    clear();
    opts.insertItems(items);
  }

  // ---------- wiring ----------

  scroller.tabIndex = -1;
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('selectstart', noSelectWhileDragging, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('paste', onPaste, true);
  scroller.addEventListener('scroll', placeBar);
  window.addEventListener('resize', placeBar);

  return {
    clear,
    destroy() {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('selectstart', noSelectWhileDragging, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('paste', onPaste, true);
      window.removeEventListener('resize', placeBar);
      onPointerUp();
      document.body.classList.remove('tsel-dragging');
      bar.remove();
    },
  };
}

/** Copied blocks as new items, or null if the clipboard has none. */
export function pastedBlocks(dt) {
  if (!dt || ![...dt.types].includes(MIME)) return null;
  let list;
  try { list = JSON.parse(dt.getData(MIME)); } catch { return null; }
  if (!Array.isArray(list)) return null;
  const ids = new Map(); // a chart copied with its table follows the copy
  const out = list.filter((it) => it && typeof it === 'object' && typeof it.type === 'string' && it.type !== 'arrow').map((it) => {
    const n = structuredClone(it);
    n.id = uid();
    ids.set(it.id, n.id);
    if (Array.isArray(n.rows)) n.rows.forEach((r) => { if (r && typeof r === 'object') r.id = uid(); });
    delete n.h;
    delete n.locked;
    return n;
  });
  for (const n of out) if (n.type === 'chart' && ids.has(n.table)) n.table = ids.get(n.table);
  for (const n of out) if (n.type === 'db' && n.link && ids.has(n.link.request)) n.link.request = ids.get(n.link.request);
  return out;
}

// ---------- copied text ----------

const MARK = { h1: '# ', h2: '## ', bullet: '- ', quote: '> ' };

function plainBlock(it) {
  if (it.type === 'text') return (MARK[it.style] || '') + (it.text || '');
  if (it.type === 'checklist') {
    return [it.title || '', ...(it.rows || []).map((r) => `- [${r.done ? 'x' : ' '}] ${r.text || ''}`)].filter(Boolean).join('\n');
  }
  if (it.type === 'divider') return '---';
  if (it.type === 'code') return codeFence(it);
  if (it.type === 'request') return codeFence(requestAsCode(it));
  if (it.type === 'math') return mathFence(it);
  const t = itemText(it);
  return t || null;
}

function el(tag, text) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  return e;
}

function richEl(tag, it) {
  const e = el(tag);
  if (it.html) e.innerHTML = sanitizeHTML(it.html); // allowlisted markup only
  else e.textContent = it.text || '';
  return e;
}

function htmlBlock(it) {
  let node;
  if (it.type === 'text') {
    const tag = { h1: 'h1', h2: 'h2', quote: 'blockquote' }[it.style] || 'p';
    if (it.style === 'bullet') { node = el('ul'); node.append(richEl('li', it)); } else node = richEl(tag, it);
  } else if (it.type === 'checklist') {
    node = el('div');
    if (it.title) node.append(el('p', it.title));
    const ul = el('ul');
    for (const r of it.rows || []) ul.append(el('li', `${r.done ? '☑' : '☐'} ${r.text || ''}`));
    node.append(ul);
  } else if (it.type === 'divider') {
    node = el('hr');
  } else if (it.type === 'code') {
    node = codeHtml(it);
  } else if (it.type === 'request') {
    node = codeHtml(requestAsCode(it));
  } else if (it.type === 'math') {
    node = mathHtml(it);
  } else if (it.type === 'table') {
    node = el('table');
    for (const line of itemText(it).split('\n')) {
      const tr = el('tr');
      for (const cell of line.split('\t')) tr.append(el('td', cell));
      node.append(tr);
    }
  } else if (it.type === 'db') {
    node = dbTable(dbPrint(it));
  } else {
    const t = itemText(it);
    node = el('p', t);
  }
  return node.outerHTML;
}
