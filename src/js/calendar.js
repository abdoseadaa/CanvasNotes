// Calendar view: the board's tasks by due date, a month or a week at a time.
// With "All boards" on, dated tasks from every board show too; changes to
// those are written to their own board (patchTask in due.js).
//
// Nothing here is stored on the board. The month you're on is remembered while
// the app runs; month/week, "All boards" and the side list on this PC.

import { h, iconBtn } from './dom.js';
import { icon } from './icons.js';
import { api, emit, on } from './api.js';
import { openMenu, toast } from './ui.js';
import { boardTasks, addDays, addMonths, byDue, dayDate, fmtTimeOf, isOverdue, isoDate, monthWeeks, parseDue, setDue, weekStart } from './due-core.js';
import { addTask, allTasks, closePopover, firstDay, flash, fullDate, openDuePicker, patchTask, patchWithUndo, popover, removeTask, showTask, tick, tickTask, weekdays } from './due.js';
import { appendItems, showOnPage } from './kanban.js';
import { setRich } from './rich.js';
import { mentionedDrawing } from './draw-card.js';

const PREFS = 'cn.calendar';
const prefs = (() => {
  const d = { view: 'month', all: false, side: true };
  try { const v = JSON.parse(localStorage.getItem(PREFS) || '{}'); return { view: v.view === 'week' ? 'week' : 'month', all: v.all === true, side: v.side !== false }; } catch { return d; }
})();
const savePrefs = () => { try { localStorage.setItem(PREFS, JSON.stringify(prefs)); } catch { /* only a preference */ } };
const cursors = new Map(); // board id -> ISO day the calendar is on

const ENTRY_H = 24; // height of an entry in a month cell, with its gap
const HEAD_H = 32; // the day number above them

export function renderCalendar(container, board, ctx) {
  let cursor = cursors.get(board.id) || isoDate();
  let tasks = []; // everything shown, dated or not
  let others = []; // dated tasks on other boards
  let adding = null; // day with an open "add a task" box
  let drag = null;
  let alive = true;
  let today = isoDate();

  const title = h('h2', { class: 'cal-title', 'aria-live': 'polite' });
  const viewBtns = ['month', 'week'].map((v) => h('button', { 'data-v': v, onclick: () => { prefs.view = v; savePrefs(); draw(); } }, v === 'month' ? 'Month' : 'Week'));
  const allBtn = h('button', { class: 'view-btn', title: 'Show dated tasks from every board', onclick: () => { prefs.all = !prefs.all; savePrefs(); draw(); loadOthers(); } }, icon('layers', 15), h('span', {}, 'All boards'));
  const sideBtn = h('button', { class: 'view-btn', title: 'To-dos without a date', onclick: () => { prefs.side = !prefs.side; savePrefs(); draw(); } }, icon('inbox', 15), h('span', {}, 'Unscheduled'));
  const heads = h('div', { class: 'cal-heads' });
  const grid = h('div', { class: 'cal-grid', role: 'grid' });
  const side = h('aside', { class: 'cal-side', 'aria-label': 'Unscheduled' });
  const root = h('div', { class: 'cal', tabindex: '-1' },
    h('div', { class: 'view-head' },
      h('button', { class: 'view-btn', title: 'Today (T)', onclick: () => go(isoDate()) }, 'Today'),
      iconBtn('chevron-left', 'Previous (Page up)', () => step(-1)),
      iconBtn('chevron-right', 'Next (Page down)', () => step(1)),
      title,
      h('div', { class: 'view-seg', role: 'group', 'aria-label': 'Show' }, viewBtns),
      allBtn, sideBtn),
    h('div', { class: 'cal-main' }, h('div', { class: 'cal-body' }, heads, grid), side));
  container.append(root);

  // ---------- data ----------

  const mine = () => boardTasks(board).map((t) => ({ ...t, boardId: board.id }));

  async function loadOthers() {
    if (!prefs.all) { others = []; return; }
    const list = await allTasks();
    if (!alive) return;
    others = list.filter((t) => t.boardId !== board.id);
    if (!drag && !adding) draw();
  }

  const onDay = (iso) => tasks.filter((t) => t.due && t.due.slice(0, 10) === iso).sort(byDue);

  // ---------- drawing ----------

  function weeks() {
    if (prefs.view === 'month') return monthWeeks(cursor, firstDay);
    const start = weekStart(cursor, firstDay);
    return [Array.from({ length: 7 }, (_, i) => addDays(start, i))];
  }

  function heading(ws) {
    if (prefs.view === 'month') return dayDate(cursor).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).formatRange(dayDate(ws[0][0]), dayDate(ws[0][6]));
  }

  function draw(focus) {
    cursors.set(board.id, cursor);
    today = isoDate();
    const active = document.activeElement;
    const back = focus || (grid.contains(active) ? (active.dataset.day ? 'day' : active.dataset.key && `key:${active.dataset.key}`) : null);
    tasks = [...mine(), ...(prefs.all ? others : [])];
    const ws = weeks();
    title.textContent = heading(ws);
    viewBtns.forEach((b) => { const v = b.dataset.v === prefs.view; b.classList.toggle('on', v); b.setAttribute('aria-pressed', String(v)); });
    for (const [b, v] of [[allBtn, prefs.all], [sideBtn, prefs.side]]) { b.classList.toggle('on', v); b.setAttribute('aria-pressed', String(v)); }
    root.classList.toggle('no-side', !prefs.side);
    root.classList.toggle('week', prefs.view === 'week');
    heads.replaceChildren(...weekdays('short').map((d) => h('span', {}, d)));
    grid.style.gridTemplateRows = `repeat(${ws.length}, minmax(0, 1fr))`;
    const room = prefs.view === 'week' ? Infinity : Math.max(1, Math.floor((grid.clientHeight / ws.length - HEAD_H) / ENTRY_H));
    grid.replaceChildren(...ws.flat().map((iso) => dayCell(iso, room)));
    drawSide();
    if (back === 'day') { const c = grid.querySelector(`[data-day="${cursor}"]`); if (c) c.focus({ preventScroll: true }); }
    else if (back) { const e = grid.querySelector(`[data-key="${CSS.escape(back.slice(4))}"]`); if (e) e.focus({ preventScroll: true }); }
  }

  function dayCell(iso, room) {
    const list = onDay(iso);
    const shown = list.length > room ? list.slice(0, room - 1) : list;
    const more = list.length - shown.length;
    const out = prefs.view === 'month' && iso.slice(0, 7) !== cursor.slice(0, 7);
    const n = +iso.slice(8);
    const cell = h('div', {
      class: `cal-day${out ? ' out' : ''}${iso === today ? ' today' : ''}`, role: 'gridcell', 'data-day': iso,
      tabindex: iso === cursor ? '0' : '-1', 'aria-label': `${fullDate(iso)}${list.length ? `, ${list.length} ${list.length === 1 ? 'task' : 'tasks'}` : ''}`,
    },
    h('div', { class: 'cal-num' }, h('span', {}, n === 1 && prefs.view === 'month' ? dayDate(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : String(n))),
    h('div', { class: 'cal-list' },
      adding === iso ? compose(iso) : null,
      shown.map((t) => entry(t)),
      more ? h('button', { class: 'cal-more', onclick: (e) => openDay(iso, e.currentTarget.closest('.cal-day')) }, `${more} more`) : null));
    cell.addEventListener('click', (e) => {
      if (e.target.closest('button, input, .cal-entry') || adding === iso) return;
      cursor = iso;
      adding = iso;
      draw();
    });
    return cell;
  }

  function entry(t, inSide = false) {
    try { return makeEntry(t, inSide); } catch (err) { console.warn(`Task ${t.key} can't be shown`, err); return null; }
  }

  function makeEntry(t, inSide) {
    const time = fmtTimeOf(t.due);
    const over = t.due && !t.done && isOverdue(t.due);
    const other = t.boardId !== board.id;
    const pic = mentionedDrawing(t.o && t.o.html);
    const check = h('button', { class: `cl-check${t.done ? ' on' : ''}`, role: 'checkbox', 'aria-checked': String(t.done), 'aria-label': 'Done', tabindex: '-1', onclick: () => toggle(t) }, icon('check', 10));
    const el = h('div', {
      class: `cal-entry${t.done ? ' done' : ''}${over ? ' over' : ''}${other ? ' other' : ''}`, role: 'button', tabindex: inSide ? '0' : '-1', 'data-key': t.key,
      title: `${t.text.slice(0, 300)}${time ? `\n${time}` : ''}${other ? `\n${t.board.title || 'Untitled'}` : ''}`,
      oncontextmenu: (e) => { e.preventDefault(); e.stopPropagation(); menu(t, { x: e.clientX, y: e.clientY }); },
    }, check, h('span', { class: 'cal-text' }, time && !inSide ? h('b', {}, time) : null, t.text.trim().replace(/\s+/g, ' ') || 'Untitled',
      other ? h('i', {}, t.board.title || 'Untitled') : null), t.repeat ? icon('repeat', 11) : null,
      pic ? h('a', { class: 'cal-draw', 'data-board': pic.board, 'data-item': pic.item, 'aria-label': 'Open the drawing', onclick: (e) => { e.stopPropagation(); emit('drawing:clicked', pic); } }, icon('pencil', 11)) : null);
    el.addEventListener('pointerdown', (e) => { if (e.button === 0 && !e.target.closest('button, a')) startDrag(e, t, el); });
    el.addEventListener('keydown', (e) => { if (e.target === el) entryKey(e, t, el); });
    return el;
  }

  function drawSide() {
    if (!prefs.side) { side.replaceChildren(); return; }
    const top = side.querySelector('.cal-loose') ? side.querySelector('.cal-loose').scrollTop : 0;
    const list = tasks.filter((t) => !t.due && !t.done && t.boardId === board.id);
    side.replaceChildren(
      h('div', { class: 'cal-side-head' }, 'Unscheduled', h('span', { class: 'kb-count' }, String(list.length))),
      h('div', { class: 'cal-loose' }, list.slice(0, 300).map((t) => entry(t, true)),
        list.length ? null : h('div', { class: 'cal-empty' }, 'Every to-do on this board has a date.')),
      h('div', { class: 'cal-tip' }, 'Drag a to-do onto a day, or back here to remove its date.'));
    side.querySelector('.cal-loose').scrollTop = top;
  }

  /** Everything on one day, when a month cell has no room for it. */
  function openDay(iso, cell) {
    popover(cell.getBoundingClientRect(), h('div', { class: 'popover cal-pop', role: 'dialog', 'aria-label': fullDate(iso) },
      h('div', { class: 'pop-title' }, fullDate(iso)), h('div', { class: 'cal-pop-list' }, onDay(iso).map((t) => entry(t)))));
  }

  // ---------- adding ----------

  function compose(iso) {
    const input = h('input', { class: 'cal-input', placeholder: 'Add a task', maxlength: '500', 'aria-label': `New task on ${fullDate(iso)}` });
    let open = true;
    const add = () => {
      const text = input.value.trim();
      if (!text) return false;
      addTask(board, text, { due: iso });
      ctx.change();
      return true;
    };
    input.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter') { e.preventDefault(); open = false; const more = add(); if (!more) adding = null; draw(more ? null : 'day'); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); open = false; adding = null; draw('day'); }
    });
    input.addEventListener('blur', () => {
      if (!open || !input.isConnected) return;
      open = false;
      add();
      if (adding === iso) adding = null;
      setTimeout(() => { if (alive) draw(); });
    });
    requestAnimationFrame(() => { if (input.isConnected) input.focus({ preventScroll: true }); });
    return input;
  }

  // ---------- changing ----------

  /** Edits here undo with Ctrl+Z; on another board a toast offers it. */
  async function patch(t, fn, message) {
    closePopover();
    if (t.boardId === board.id) await patchTask(t, fn);
    else await patchWithUndo(t, fn, message);
  }

  function toggle(t) {
    closePopover();
    if (t.boardId === board.id) return patchTask(t, (o) => tick(o, !o.done));
    return tickTask(t, !t.done);
  }

  function setDay(t, iso) {
    const p = parseDue(t.due);
    if (p && iso === p.date) return null;
    return patch(t, (o) => setDue(o, iso && p && p.time ? `${iso}T${p.time}` : iso), iso ? `Moved to ${fullDate(iso)}` : 'Removed the date');
  }

  function pickDate(t, el) {
    openDuePicker(el.getBoundingClientRect(), t.o || t, (v) => {
      // The picker stays open while the time or repeat changes, so no toast per step.
      patchTask(t, (o) => setDue(o, v.due, v.repeat));
    });
  }

  function rename(t, el) {
    const input = h('input', { class: 'pop-input', value: t.text.replace(/\s+/g, ' '), maxlength: '2000', 'aria-label': 'Task' });
    const close = popover(el.getBoundingClientRect(), h('div', { class: 'popover cal-edit', role: 'dialog', 'aria-label': 'Edit task' }, input));
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      const v = input.value.trim();
      close();
      if (v && v !== t.text) patch(t, (o) => setRich(o, { text: v }), 'Changed the task');
    });
    input.focus();
    input.select();
  }

  function menu(t, at) {
    const el = root.querySelector(`[data-key="${CSS.escape(t.key)}"]`) || grid;
    const own = t.boardId === board.id;
    closePopover();
    openMenu(at, [
      { heading: own ? t.text.trim().slice(0, 40) || 'Untitled' : t.board.title || 'Untitled' },
      { label: t.done ? 'Mark as not done' : 'Mark as done', icon: 'check', onClick: () => toggle(t) },
      { label: 'Edit text', icon: 'pencil', onClick: () => rename(t, el) },
      { label: 'Due date…', icon: 'calendar', onClick: () => pickDate(t, el) },
      { label: own ? 'Show in page' : 'Open its board', icon: own ? 'layout-list' : 'file-text', onClick: () => (own ? showOnPage(board, t.itemId, t.rowId) : showTask(t)) },
      t.due ? { label: 'Remove date', icon: 'calendar-x', onClick: () => setDay(t, null) } : null,
      ...(own ? ['sep', {
        label: 'Delete', icon: 'trash-2', danger: true,
        onClick: () => { removeTask(board, t); ctx.change(); draw(); toast('Deleted the task', 5000, { label: 'Undo', onClick: () => api.undo() }); },
      }] : []),
    ].filter(Boolean));
  }

  // ---------- dragging ----------

  function startDrag(e, t, el) {
    const x0 = e.clientX;
    const y0 = e.clientY;
    const r = el.getBoundingClientRect();
    let ghost = null;
    let over = null;
    const aim = (ev) => {
      const hit = document.elementFromPoint(ev.clientX, ev.clientY);
      const next = hit && (hit.closest('.cal-day') || (t.due && hit.closest('.cal-side')));
      if (next === over) return;
      if (over) over.classList.remove('drop');
      over = next || null;
      if (over) over.classList.add('drop');
    };
    const mv = (ev) => {
      if (!ghost) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
        closePopover();
        ghost = el.cloneNode(true);
        ghost.classList.add('kb-ghost');
        ghost.style.width = `${Math.min(r.width, 220)}px`;
        document.body.append(ghost);
        document.body.classList.add('grabbing');
        el.classList.add('dragging');
      }
      ev.preventDefault();
      ghost.style.transform = `translate(${ev.clientX - Math.min(x0 - r.left, 200)}px, ${ev.clientY - y0 + r.top}px)`;
      aim(ev);
    };
    const stop = () => {
      window.removeEventListener('pointermove', mv, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', stop, true);
      window.removeEventListener('keydown', esc, true);
      if (ghost) ghost.remove();
      if (over) over.classList.remove('drop');
      document.body.classList.remove('grabbing');
      el.classList.remove('dragging');
      drag = null;
    };
    const up = (ev) => {
      const moved = !!ghost;
      if (moved) aim(ev);
      const to = over;
      stop();
      if (!moved) { menu(t, { x: r.left, y: r.bottom + 4, flipY: r.top }); return; }
      if (to) setDay(t, to.dataset.day || null);
    };
    const esc = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); stop(); } };
    window.addEventListener('pointermove', mv, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', stop, true);
    window.addEventListener('keydown', esc, true);
    drag = stop;
  }

  // ---------- moving around ----------

  function go(iso, focus) { cursor = iso; draw(focus); }
  function step(n, focus) { go(prefs.view === 'week' ? addDays(cursor, 7 * n) : addMonths(cursor, n), focus); }

  function entryKey(e, t, el) {
    const r = el.getBoundingClientRect();
    if (e.key === 'Enter' || e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) menu(t, { x: r.left, y: r.bottom + 4, flipY: r.top });
    else if (e.key === ' ') toggle(t);
    else if (t.due && e.ctrlKey && /^Arrow/.test(e.key)) setDay(t, addDays(t.due.slice(0, 10), { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key]));
    else if (t.due && !e.ctrlKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      const list = [...el.parentElement.querySelectorAll('.cal-entry')];
      const to = list[list.indexOf(el) + (e.key === 'ArrowUp' ? -1 : 1)];
      if (to) to.focus(); else if (e.key === 'ArrowUp' && el.closest('.cal-day')) el.closest('.cal-day').focus();
    } else if (e.key === 'Escape' && el.closest('.cal-day')) el.closest('.cal-day').focus();
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  // On a day: arrows move, Enter adds, Alt+Down goes into the day's tasks.
  function onKey(e) {
    const day = e.target.dataset && e.target.dataset.day;
    if (e.ctrlKey || e.metaKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    if (e.key === 'PageUp' || e.key === 'PageDown') step(e.key === 'PageUp' ? -1 : 1, 'day');
    else if (e.key.toLowerCase() === 't' && !e.altKey) go(isoDate(), 'day');
    else if (day && e.altKey && e.key === 'ArrowDown') { const f = e.target.querySelector('.cal-entry'); if (f) f.focus(); }
    else if (day && !e.altKey && /^Arrow/.test(e.key)) go(addDays(day, { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key]), 'day');
    else if (day && (e.key === 'Enter' || e.key === ' ')) { adding = day; cursor = day; draw(); }
    else return;
    e.preventDefault();
  }
  root.addEventListener('keydown', onKey);

  // ---------- wiring ----------

  let size = 0;
  const ro = new ResizeObserver(() => {
    if (grid.clientHeight === size || drag || adding) return;
    size = grid.clientHeight;
    draw();
  });
  ro.observe(grid);
  const offs = [
    on('tasks:changed', () => { if (!drag && !adding) draw(); loadOthers(); }),
    window.cn.on('x:reminders:changed', () => loadOthers()),
  ];
  const midnight = setInterval(() => { if (isoDate() !== today && !drag && !adding) { if (cursor === today) cursor = isoDate(); draw(); } }, 30000);

  draw();
  loadOthers();

  return {
    reveal(id) {
      const t = mine().find((x) => x.key === id || x.itemId === id);
      if (!t || (!t.due && (t.done || !prefs.side))) { showOnPage(board, id); return; }
      if (t.due) go(t.due.slice(0, 10));
      const el = root.querySelector(`[data-key="${CSS.escape(t.key)}"]`);
      if (el) flash(el);
      else if (!t.due) showOnPage(board, id);
      else openDay(t.due.slice(0, 10), grid.querySelector(`[data-day="${t.due.slice(0, 10)}"]`));
    },
    insertItems(items) {
      if (!items.length) return;
      appendItems(board, items, ctx, true);
      draw();
    },
    destroy() {
      alive = false;
      if (drag) drag();
      ro.disconnect();
      clearInterval(midnight);
      offs.forEach((off) => off());
    },
  };
}
