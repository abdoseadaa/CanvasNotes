// Kanban view: the board's tasks as cards in columns.
//
// Cards aren't copies. A card is a checklist row, or a text block or sticky
// that was put here or has a due date (boardTasks in due-core.js). Everything
// else on the board stays on the page, so a long page doesn't flood the columns.
//
//   board.extra.kanban = {
//     columns: [{ id, name, color, done? }],  missing until the columns are changed
//     order: [task keys],                     cards not listed follow in page order
//     list: checklist id,                     where new cards are added
//   }
//   row.status / it.status = column id
//
// `done` is the truth for finished tasks and `status` for the rest, so ticking
// a to-do anywhere puts it in the done column and unticking brings it back.

import { h, iconBtn } from './dom.js';
import { icon } from './icons.js';
import { brokenWidget } from './widgets.js';
import { api, emit, getItemActions, on } from './api.js';
import { openMenu, toast } from './ui.js';
import { estimateH, placeBelow, uid } from './model.js';
import { contentSegs, createEditor, setRich, toStored } from './rich.js';
import { boardTasks, setDone } from './due-core.js';
import { drawingPicture, mentionedDrawing } from './draw-card.js';
import { addTask, dueSlot, flash, popover, removeTask, showTask, tick } from './due.js';

const DEFAULTS = [
  { id: 'todo', name: 'To do', color: 'gray' },
  { id: 'doing', name: 'Doing', color: 'blue' },
  { id: 'done', name: 'Done', color: 'green', done: true },
];
export const COLUMN_COLORS = ['gray', 'yellow', 'pink', 'blue', 'green', 'purple'];
const MAX_COLUMNS = 20;

// ---------- data ----------

const kanbanOf = (board) => (board.extra && board.extra.kanban && typeof board.extra.kanban === 'object' ? board.extra.kanban : {});

/** The board's columns, checked. The defaults until someone changes them. */
export function boardColumns(board) {
  const seen = new Set();
  const list = (Array.isArray(kanbanOf(board).columns) ? kanbanOf(board).columns : [])
    .filter((c) => c && typeof c.id === 'string' && c.id && !seen.has(c.id) && seen.add(c.id))
    .map((c) => ({ id: c.id, name: (typeof c.name === 'string' && c.name ? c.name : 'Column').slice(0, 60), color: COLUMN_COLORS.includes(c.color) ? c.color : 'gray', ...(c.done ? { done: true } : {}) }));
  return list.length ? list : DEFAULTS.map((c) => ({ ...c }));
}

/** The column a task is in. */
export function columnOf(o, cols) {
  const own = cols.find((c) => c.id === o.status);
  if (o.done) return own && own.done ? own : cols.find((c) => c.done) || own || cols[0];
  return own && !own.done ? own : cols.find((c) => !c.done) || cols[0];
}

function store(board) {
  if (!board.extra || typeof board.extra !== 'object') board.extra = {};
  if (!board.extra.kanban || typeof board.extra.kanban !== 'object') board.extra.kanban = {};
  return board.extra.kanban;
}

/** Puts a task in a column. Returns the next date if it repeats and was completed. */
export function putIn(o, col, cols) {
  let next = null;
  // Without a done column, moving a card says nothing about it being finished.
  if (cols.some((c) => c.done) && !!o.done !== !!col.done) next = setDone(o, !!col.done);
  if (!next) o.status = col.id;
  return next;
}

/** Cards by column id, in the order they show. */
function cardsByColumn(board, cols) {
  const at = new Map((Array.isArray(kanbanOf(board).order) ? kanbanOf(board).order : []).map((k, i) => [k, i]));
  const tasks = boardTasks(board).map((t, i) => ({ ...t, rank: at.has(t.key) ? at.get(t.key) : 1e6 + i }));
  tasks.sort((a, b) => a.rank - b.rank);
  const by = new Map(cols.map((c) => [c.id, []]));
  for (const t of tasks) by.get(columnOf(t.o, cols).id).push(t);
  return by;
}

/** Text and stickies that could be cards but aren't. */
const loose = (board) => board.items.filter((i) => (i.type === 'sticky' || (i.type === 'text' && i.style !== 'h1' && i.style !== 'h2'))
  && typeof i.text === 'string' && i.text.trim() && typeof i.status !== 'string' && !i.due);

export const inKanban = (it) => typeof it.status === 'string' || !!it.due;

export function addToKanban(board, items) {
  const first = columnOf({}, boardColumns(board));
  for (const it of items) if (typeof it.status !== 'string') it.status = first.id;
}

/** Things pasted or dropped in a view that isn't the page or the canvas go to the end of the page. */
export function appendItems(board, items, ctx, asTasks) {
  let y = null;
  for (const it of items) {
    Object.assign(it, placeBelow(board));
    if (y != null) it.y = Math.max(it.y, y);
    y = it.y + estimateH(it) + 24;
    board.items.push(it);
  }
  const notes = items.filter((it) => it.type === 'text' || it.type === 'sticky');
  if (asTasks) addToKanban(board, notes);
  ctx.change();
  const shown = asTasks ? notes.length + items.filter((it) => it.type === 'checklist').length : 0;
  if (shown < items.length) {
    toast('Added at the end of the page', 5000, { label: 'Show', onClick: () => showOnPage(board, items[items.length - 1].id) });
  }
}

export function showOnPage(board, itemId, rowId) {
  api.setMode('tidy');
  requestAnimationFrame(() => showTask({ boardId: board.id, itemId, rowId }));
}

// ---------- view ----------

const places = new Map(); // board id -> { left, tops } so undo and view switches keep the scroll

export function renderKanban(container, board, ctx) {
  let cols = [];
  let by = new Map();
  let adding = null; // column id with an open "add card" box
  let drag = null;
  let endEdit = null;

  const track = h('div', { class: 'kb-track' });
  const notesBtn = h('button', { class: 'view-btn kb-addnotes', onclick: () => openNotes() }, icon('sticky-note', 15), 'Add notes');
  const sum = h('span', { class: 'view-sum' });
  const root = h('div', { class: 'kb', tabindex: '-1' }, h('div', { class: 'view-head' }, sum, notesBtn), track);
  container.append(root);

  const cardEl = (key) => track.querySelector(`[data-card="${CSS.escape(key)}"]`);
  const colEl = (id) => track.querySelector(`[data-col="${CSS.escape(id)}"]`);
  const colOfKey = (key) => cols.find((c) => by.get(c.id).some((t) => t.key === key));

  function changed(focusKey) {
    ctx.change();
    draw(focusKey);
  }

  function draw(focusKey) {
    if (endEdit) endEdit();
    const active = document.activeElement;
    const key = focusKey || (root.contains(active) && active.dataset.card);
    const was = track.children.length
      ? { left: track.scrollLeft, tops: Object.fromEntries([...track.querySelectorAll('.kb-col')].map((c) => [c.dataset.col, c.querySelector('.kb-cards').scrollTop])) }
      : places.get(board.id) || { left: 0, tops: {} };
    cols = boardColumns(board);
    by = cardsByColumn(board, cols);
    track.replaceChildren(...cols.map(columnEl), cols.length < MAX_COLUMNS
      ? h('button', { class: 'kb-newcol', onclick: addColumn }, icon('plus', 15), 'Add column') : '');
    track.scrollLeft = was.left;
    for (const c of cols) if (was.tops[c.id]) colEl(c.id).querySelector('.kb-cards').scrollTop = was.tops[c.id];
    const all = [...by.values()].flat();
    const done = all.filter((t) => t.done).length;
    sum.textContent = all.length ? `${done} of ${all.length} done` : 'Cards are the to-dos on this board';
    notesBtn.hidden = !loose(board).length;
    const el = key && cardEl(key);
    if (el) { el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
  }

  // ---------- cards ----------

  function textEl(t) {
    const el = h('div', { class: 'rt kb-text' });
    const v = toStored(contentSegs(t.o.html, t.o.text)); // sanitized by the rich text module
    if (v.html) el.innerHTML = v.html; else el.textContent = v.text;
    el.querySelectorAll('a[data-board]').forEach((a) => a.classList.add('rt-board'));
    return el;
  }

  function cardFor(t) {
    // One bad card must not empty the board.
    try { return makeCard(t); } catch (err) { console.warn(`Card ${t.key} can't be shown`, err); return h('div', { class: 'kb-card', role: 'listitem', 'data-card': t.key }, brokenWidget()); }
  }

  function makeCard(t) {
    const { o } = t;
    const pic = mentionedDrawing(o.html);
    const check = h('button', { class: `cl-check${o.done ? ' on' : ''}`, role: 'checkbox', 'aria-checked': String(!!o.done), 'aria-label': 'Done', tabindex: '-1' }, icon('check', 12));
    check.addEventListener('click', () => toggle(t));
    const el = h('div', {
      class: `kb-card${o.done ? ' done' : ''}${t.kind === 'sticky' ? ` sticky-card c-${o.color || 'yellow'}` : ''}`,
      role: 'listitem', tabindex: '0', 'data-card': t.key,
      'aria-label': `${t.text.slice(0, 200)}${o.done ? ', done' : ''}`,
      oncontextmenu: (e) => { if (e.target.closest('[contenteditable="true"]')) return; e.preventDefault(); cardMenu(t, { x: e.clientX, y: e.clientY }); },
    },
    check,
    h('div', { class: 'kb-main' }, textEl(t), pic ? drawingPicture(pic) : null,
      h('div', { class: 'kb-foot' },
        dueSlot(o, { change: () => changed(t.key), add: true }),
        t.list ? h('span', { class: 'kb-list', title: `In the checklist "${t.list}"` }, t.list) : null)),
    iconBtn('ellipsis', 'Card options', (e) => { const r = e.currentTarget.getBoundingClientRect(); cardMenu(t, { x: r.left, y: r.bottom + 4, flipY: r.top }); }, 'kb-more'));
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button, [contenteditable="true"]')) return;
      startCardDrag(e, t, el);
    });
    el.addEventListener('click', (e) => { if (e.target.closest('a')) e.preventDefault(); });
    el.addEventListener('keydown', (e) => { if (e.target === el) cardKey(e, t); });
    return el;
  }

  function toggle(t) {
    tick(t.o, !t.o.done);
    changed(t.key);
  }

  function editCard(t) {
    const el = cardEl(t.key);
    if (!el || el.classList.contains('editing')) return;
    if (endEdit) endEdit();
    const { o } = t;
    const old = { html: o.html, text: o.text };
    const ed = createEditor({ html: o.html, text: o.text, className: 'tx kb-text', placeholder: 'Card', onChange: (v) => { setRich(o, v); ctx.change(); } });
    el.querySelector('.kb-text').replaceWith(ed.root);
    el.classList.add('editing');
    const finish = (refocus) => {
      if (endEdit !== finish) return;
      endEdit = null;
      // An emptied card gets its text back; Delete removes cards.
      if (!String(o.text || '').trim()) { setRich(o, old); ctx.change(); }
      t.text = o.text;
      el.classList.remove('editing');
      ed.root.replaceWith(textEl(t));
      if (refocus === true) el.focus({ preventScroll: true });
    };
    endEdit = finish;
    ed.root.addEventListener('keydown', (e) => {
      if (e.isComposing || e.defaultPrevented) return;
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(true); }
    });
    // Menus, the date picker and the formatting bar take focus for a moment.
    ed.root.addEventListener('blur', () => setTimeout(() => {
      if (document.activeElement !== ed.root && !document.querySelector('.popover, .menu')) finish();
    }, 150));
    ed.focus('end');
  }

  function cardMenu(t, at) {
    const col = columnOf(t.o, cols);
    const note = !t.rowId;
    const acts = note ? getItemActions([t.it], { mode: 'kanban', board }).filter((a) => !a.task) : [];
    openMenu(at, [
      { label: 'Edit', icon: 'pencil', onClick: () => editCard(t) },
      { label: 'Due date…', icon: 'calendar', onClick: () => openDue(t) },
      { label: 'Move to', icon: 'arrow-right-left', children: () => cols.map((c) => ({ label: c.name, icon: c.done ? 'circle-check' : 'circle', active: c === col, onClick: () => move(t, c.id, by.get(c.id).length) })) },
      { label: 'Show in page', icon: 'layout-list', onClick: () => showOnPage(board, t.itemId, t.rowId) },
      note && !t.due ? { label: 'Take off Kanban', icon: 'circle-minus', onClick: () => { delete t.o.status; delete t.o.done; changed(); } } : null,
      ...(acts.length ? ['sep', ...acts] : []),
      'sep',
      { label: 'Delete', icon: 'trash-2', danger: true, onClick: () => remove(t) },
    ].filter(Boolean));
  }

  function openDue(t) {
    const el = cardEl(t.key);
    if (el) el.querySelector('.due-slot').cnOpen();
  }

  function remove(t) {
    const list = by.get(colOfKey(t.key).id);
    const i = list.findIndex((x) => x.key === t.key);
    const next = list[i + 1] || list[i - 1];
    removeTask(board, t);
    changed(next && next.key);
    toast('Deleted the card', 5000, { label: 'Undo', onClick: () => api.undo() });
  }

  // ---------- moving ----------

  /** Moves a card to a place in a column (index among the other cards there). */
  function move(t, colId, index) {
    const col = cols.find((c) => c.id === colId);
    if (!col) return;
    const lists = cols.map((c) => ({ id: c.id, keys: by.get(c.id).map((x) => x.key).filter((k) => k !== t.key) }));
    const next = putIn(t.o, col, cols);
    const target = lists.find((l) => l.id === (next ? columnOf(t.o, cols).id : colId));
    target.keys.splice(next ? target.keys.length : index, 0, t.key);
    store(board).order = lists.flatMap((l) => l.keys);
    changed(t.key);
    if (next) toast(`Done. It repeats, so it's back in ${columnOf(t.o, cols).name} for the next date.`, 5000, { label: 'Undo', onClick: () => api.undo() });
  }

  function cardKey(e, t) {
    if (e.altKey || e.metaKey) return;
    const ci = cols.findIndex((c) => by.get(c.id).some((x) => x.key === t.key));
    const list = by.get(cols[ci].id);
    const i = list.findIndex((x) => x.key === t.key);
    const k = e.key;
    if (/^Arrow/.test(k)) {
      e.preventDefault();
      const dx = k === 'ArrowLeft' ? -1 : k === 'ArrowRight' ? 1 : 0;
      const dy = k === 'ArrowUp' ? -1 : k === 'ArrowDown' ? 1 : 0;
      if (e.ctrlKey) {
        if (dx && cols[ci + dx]) move(t, cols[ci + dx].id, Math.min(i, by.get(cols[ci + dx].id).length));
        else if (dy && list[i + dy]) move(t, cols[ci].id, i + dy);
        return;
      }
      let to = dy ? list[i + dy] : null;
      // Left and right skip empty columns.
      for (let c = ci + dx; dx && !to && cols[c]; c += dx) { const l = by.get(cols[c].id); to = l[Math.min(i, l.length - 1)]; }
      if (to) { const el = cardEl(to.key); el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
      return;
    }
    if (k === 'ContextMenu' || (k === 'F10' && e.shiftKey)) { e.preventDefault(); const r = cardEl(t.key).getBoundingClientRect(); cardMenu(t, { x: r.left + 12, y: r.bottom + 4, flipY: r.top }); return; }
    if (e.ctrlKey) return;
    if (k === 'Enter' || k === 'F2') { e.preventDefault(); editCard(t); }
    else if (k === ' ') { e.preventDefault(); toggle(t); }
    else if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); remove(t); }
  }

  /**
   * Runs a pointer drag with a ghost of `el`. over(e) places the marker;
   * drop() runs on release, click() if the pointer never moved.
   */
  function startDrag(e, el, { over, drop, click }) {
    const x0 = e.clientX;
    const y0 = e.clientY;
    const r = el.getBoundingClientRect();
    let ghost = null;
    let last = e;
    let raf = 0;
    const scroll = () => {
      const tr = track.getBoundingClientRect();
      if (last.clientX < tr.left + 50) track.scrollLeft -= 12;
      else if (last.clientX > tr.right - 50) track.scrollLeft += 12;
      const under = document.elementFromPoint(last.clientX, last.clientY);
      const list = under && under.closest('.kb-cards');
      if (list) {
        const lr = list.getBoundingClientRect();
        if (last.clientY < lr.top + 36) list.scrollTop -= 9;
        else if (last.clientY > lr.bottom - 36) list.scrollTop += 9;
      }
      over(last);
      raf = requestAnimationFrame(scroll);
    };
    const mv = (ev) => {
      last = ev;
      if (!ghost) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
        ghost = el.cloneNode(true);
        ghost.classList.add('kb-ghost');
        ghost.style.width = `${r.width}px`;
        ghost.style.maxHeight = `${Math.min(r.height, 260)}px`;
        document.body.append(ghost);
        document.body.classList.add('grabbing');
        el.classList.add('dragging');
        window.getSelection().removeAllRanges();
        raf = requestAnimationFrame(scroll);
      }
      ev.preventDefault();
      ghost.style.transform = `translate(${ev.clientX - x0 + r.left}px, ${ev.clientY - y0 + r.top}px)`;
      over(ev);
    };
    const stop = () => {
      window.removeEventListener('pointermove', mv, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', stop, true);
      window.removeEventListener('keydown', esc, true);
      cancelAnimationFrame(raf);
      if (ghost) ghost.remove();
      document.body.classList.remove('grabbing');
      el.classList.remove('dragging');
      drag = null;
    };
    const up = (ev) => {
      const moved = !!ghost;
      if (moved) over(ev);
      stop();
      if (moved) drop(); else click(ev);
    };
    const esc = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); const moved = !!ghost; stop(); if (moved) draw(); } };
    window.addEventListener('pointermove', mv, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', stop, true);
    window.addEventListener('keydown', esc, true);
    drag = stop;
  }

  /** The column under the pointer, or the nearest one sideways. */
  function columnAt(x) {
    let best = null;
    for (const el of track.querySelectorAll('.kb-col')) {
      const r = el.getBoundingClientRect();
      const d = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
      if (!best || d < best.d) best = { el, d };
    }
    return best && best.el;
  }

  function startCardDrag(e, t, el) {
    const mark = h('div', { class: 'kb-mark' });
    startDrag(e, el, {
      over: (ev) => {
        const col = columnAt(ev.clientX);
        const cards = [...col.querySelectorAll('.kb-card:not(.dragging)')];
        const before = cards.find((c) => { const r = c.getBoundingClientRect(); return ev.clientY < r.top + r.height / 2; });
        const list = col.querySelector('.kb-cards');
        const next = before || list.querySelector('.kb-hint, .kb-compose');
        if (mark.parentElement !== list || mark.nextElementSibling !== (next || null)) list.insertBefore(mark, next || null);
      },
      drop: () => {
        const col = mark.closest('.kb-col');
        const list = col ? [...mark.parentElement.children].filter((c) => c === mark || (c.matches('.kb-card') && !c.classList.contains('dragging') && c.dataset.card !== t.key)) : [];
        const index = list.indexOf(mark);
        mark.remove();
        if (!col) return;
        const from = colOfKey(t.key);
        if (from.id === col.dataset.col && by.get(from.id).findIndex((x) => x.key === t.key) === index) return;
        move(t, col.dataset.col, index);
      },
      click: (ev) => {
        const link = ev.target.closest && ev.target.closest('a');
        if (link) {
          if (link.dataset.item) emit('drawing:clicked', { board: link.dataset.board, item: link.dataset.item });
          else if (link.dataset.board) api.openBoard(link.dataset.board); else window.cn.openExternal(link.getAttribute('href'));
          return;
        }
        editCard(t);
      },
    });
  }

  // ---------- columns ----------

  function columnEl(c) {
    const list = by.get(c.id);
    const name = h('span', { class: 'kb-name', title: 'Double-click to rename' }, c.name);
    const head = h('div', { class: 'kb-head' },
      h('span', { class: `kb-dot k-${c.color}` }), name, h('span', { class: 'kb-count' }, String(list.length)),
      iconBtn('plus', 'Add a card', () => { adding = c.id; draw(); }, 'kb-tool'),
      iconBtn('ellipsis', 'Column options', (e) => { const r = e.currentTarget.getBoundingClientRect(); columnMenu(c, { x: r.left, y: r.bottom + 4, flipY: r.top }); }, 'kb-tool'));
    head.addEventListener('dblclick', (e) => { if (!e.target.closest('button, input')) renameColumn(c.id); });
    head.addEventListener('contextmenu', (e) => { e.preventDefault(); columnMenu(c, { x: e.clientX, y: e.clientY }); });
    const empty = !list.length && adding !== c.id && c === cols[0] && ![...by.values()].some((l) => l.length)
      ? h('div', { class: 'kb-hint' }, 'To-dos from your checklists show here. Add one below, or tick them off on the page.') : null;
    const el = h('section', { class: 'kb-col', 'data-col': c.id, 'aria-label': c.name },
      head,
      h('div', { class: 'kb-cards', role: 'list' }, list.map(cardFor), empty, adding === c.id ? compose(c) : null),
      adding === c.id ? null : h('button', { class: 'kb-add', onclick: () => { adding = c.id; draw(); } }, icon('plus', 15), 'Add card'));
    head.addEventListener('pointerdown', (e) => { if (e.button === 0 && !e.target.closest('button, input')) startColumnDrag(e, c, el); });
    return el;
  }

  function compose(c) {
    const ta = h('textarea', { class: 'kb-input', rows: '2', placeholder: 'What needs doing?', 'aria-label': `New card in ${c.name}`, maxlength: '2000' });
    let open = true;
    const add = () => {
      const text = ta.value.trim();
      if (!text) return false;
      const row = addTask(board, text);
      putIn(row, c, cols);
      if (c.id === columnOf({}, cols).id) delete row.status;
      // At the bottom of this column, whatever else has been sorted.
      const k = kanbanOf(board);
      if (Array.isArray(k.order)) k.order = [...k.order.filter((x) => x !== row.id), ...boardTasks(board).map((t) => t.key).filter((x) => x !== row.id && !k.order.includes(x)), row.id];
      ctx.change();
      return true;
    };
    ta.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        open = false; // draw() removes this box, which blurs it
        if (!add()) adding = null;
        draw();
      } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); open = false; adding = null; draw(); }
    });
    ta.addEventListener('blur', () => {
      if (!open || !ta.isConnected) return;
      open = false;
      add();
      if (adding === c.id) adding = null;
      setTimeout(() => { if (root.isConnected) draw(); });
    });
    const box = h('div', { class: 'kb-compose' }, ta);
    requestAnimationFrame(() => { if (ta.isConnected) { ta.focus({ preventScroll: true }); box.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } });
    return box;
  }

  /** Saves the columns. `pin` keeps cards where they are when "first column" may mean another one. */
  function saveColumns(next, pin = false) {
    if (pin) for (const l of by.values()) for (const t of l) t.o.status = columnOf(t.o, cols).id;
    store(board).columns = next;
  }

  function startColumnDrag(e, c, el) {
    let index = cols.findIndex((x) => x.id === c.id);
    const from = index;
    startDrag(e, el, {
      over: (ev) => {
        const others = [...track.querySelectorAll('.kb-col')].filter((x) => x !== el);
        const before = others.find((x) => { const r = x.getBoundingClientRect(); return ev.clientX < r.left + r.width / 2; });
        index = before ? others.indexOf(before) : others.length;
        const ref = before || track.querySelector('.kb-newcol');
        if (el.nextElementSibling !== ref) track.insertBefore(el, ref);
      },
      drop: () => { if (index !== from) moveColumn(c, index); else draw(); },
      click: () => {},
    });
  }

  function moveColumn(c, index) {
    const next = cols.filter((x) => x.id !== c.id);
    next.splice(index, 0, cols.find((x) => x.id === c.id));
    saveColumns(next, true);
    changed();
  }

  function addColumn() {
    const c = { id: uid(), name: 'New column', color: COLUMN_COLORS.find((x) => !cols.some((k) => k.color === x)) || 'gray' };
    // Before the done columns at the end, where work in progress belongs.
    const next = [...cols];
    let at = next.length;
    while (at > 0 && next[at - 1].done) at--;
    next.splice(at || next.length, 0, c);
    saveColumns(next);
    changed();
    renameColumn(c.id);
  }

  function renameColumn(id) {
    const c = cols.find((x) => x.id === id);
    const el = colEl(id);
    if (!c || !el) return;
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const input = h('input', { class: 'kb-rename', value: c.name, maxlength: '60', spellcheck: 'false', 'aria-label': 'Column name' });
    let open = true;
    const finish = (save) => {
      if (!open) return;
      open = false;
      const v = input.value.trim();
      if (save && v && v !== c.name) { saveColumns(cols.map((x) => (x.id === id ? { ...x, name: v } : x))); ctx.change(); }
      if (root.isConnected) draw();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
    el.querySelector('.kb-name').replaceWith(input);
    input.focus();
    input.select();
  }

  function columnMenu(c, at) {
    const i = cols.findIndex((x) => x.id === c.id);
    openMenu(at, [
      { label: 'Rename', icon: 'pencil', onClick: () => renameColumn(c.id) },
      {
        label: 'Color', icon: 'palette',
        children: () => COLUMN_COLORS.map((col) => ({ label: col[0].toUpperCase() + col.slice(1), icon: 'circle', active: c.color === col, onClick: () => { saveColumns(cols.map((x) => (x.id === c.id ? { ...x, color: col } : x))); changed(); } })),
      },
      { label: c.done ? 'Stop marking cards done' : 'Mark cards here done', icon: 'circle-check', onClick: () => setDoneColumn(c) },
      i > 0 ? { label: 'Move left', icon: 'arrow-left', onClick: () => moveColumn(c, i - 1) } : null,
      i < cols.length - 1 ? { label: 'Move right', icon: 'arrow-right', onClick: () => moveColumn(c, i + 1) } : null,
      ...(cols.length > 1 ? ['sep', { label: 'Delete column', icon: 'trash-2', danger: true, onClick: () => deleteColumn(c) }] : []),
    ].filter(Boolean));
  }

  /** Makes a column count as done, or stops it; the cards in it follow. */
  function setDoneColumn(c) {
    const next = cols.map((x) => { const y = { ...x }; if (x.id === c.id) { if (c.done) delete y.done; else y.done = true; } return y; });
    const inside = by.get(c.id);
    saveColumns(next, true);
    for (const t of inside) {
      t.o.status = c.id;
      // Not setDone: a repeating card shouldn't jump ahead because of a column setting.
      if (!c.done) t.o.done = true;
      else if (next.some((x) => x.done)) t.o.done = false;
    }
    changed();
  }

  function deleteColumn(c) {
    const i = cols.findIndex((x) => x.id === c.id);
    const inside = by.get(c.id);
    const next = cols.filter((x) => x.id !== c.id);
    // Finished cards go to another done column if there is one, the rest next door.
    const near = cols[i - 1] || cols[i + 1];
    const to = (c.done && next.find((x) => x.done)) || (!c.done && near.done && next.find((x) => !x.done)) || near;
    saveColumns(next, true);
    for (const t of inside) t.o.status = to.id;
    store(board).order = next.flatMap((x) => [...by.get(x.id), ...(x.id === to.id ? inside : [])].map((t) => t.key));
    changed();
    const n = inside.length;
    toast(n ? `Deleted "${c.name}". ${n === 1 ? 'Its card' : `Its ${n} cards`} moved to "${to.name}".` : `Deleted "${c.name}"`, 6000, { label: 'Undo', onClick: () => api.undo() });
  }

  // ---------- notes ----------

  /** A list of the board's stickies and text to put on Kanban. */
  function openNotes() {
    const rows = loose(board).slice(0, 200).map((it) => {
      const box = h('input', { type: 'checkbox' });
      box.addEventListener('change', () => {
        if (box.checked) addToKanban(board, [it]); else { delete it.status; delete it.done; }
        changed();
      });
      return h('label', { class: 'kb-note' }, box, icon(it.type === 'sticky' ? 'sticky-note' : 'type', 14), h('span', {}, it.text.trim().slice(0, 160)));
    });
    popover(notesBtn.getBoundingClientRect(), h('div', { class: 'popover kb-notes', role: 'dialog', 'aria-label': 'Add notes' },
      h('div', { class: 'pop-title' }, 'Add notes from this board'), h('div', { class: 'kb-notes-list' }, rows)));
    const first = document.querySelector('.kb-notes input');
    if (first) first.focus();
  }

  // ---------- wiring ----------

  draw();
  const off = on('tasks:changed', () => { if (!drag && !adding) draw(); });

  return {
    reveal(id) {
      // A whole checklist: every card from it.
      const cards = [...by.values()].flat().filter((x) => x.key === id || x.itemId === id);
      if (!cards.length) { showOnPage(board, id); return; }
      cards.slice().reverse().forEach((t) => flash(cardEl(t.key)));
    },
    insertItems(items) {
      if (!items.length) return;
      appendItems(board, items, ctx, true);
      draw();
    },
    destroy() {
      if (drag) drag();
      if (endEdit) endEdit();
      places.set(board.id, { left: track.scrollLeft, tops: Object.fromEntries([...track.querySelectorAll('.kb-col')].map((c) => [c.dataset.col, c.querySelector('.kb-cards').scrollTop])) });
      off();
    },
  };
}
