// Due dates in the page: the date chip on rows and blocks, the date picker,
// and changing a task on any board. The rules are in due-core.js.

import { h } from './dom.js';
import { icon } from './icons.js';
import { api, emit } from './api.js';
import { isViewOnly } from './shared-boards.js';
import { sayViewOnly } from './view-only.js';
import { closeMenu, placeFloating, toast } from './ui.js';
import { newItem, placeBelow, uid } from './model.js';
import { flush, scheduleSave } from './store.js';
import {
  addDays, addMonths, boardTasks, dayDate, fmtDue, isOverdue, isoDate, monthWeeks, parseDue, repeatOf, setDone, setDue,
} from './due-core.js';

// ---------- locale ----------

/** First day of the week where the user is; 0 is Sunday. */
export const firstDay = (() => {
  try {
    const l = new Intl.Locale(new Intl.DateTimeFormat().resolvedOptions().locale);
    return (l.getWeekInfo ? l.getWeekInfo() : l.weekInfo).firstDay % 7;
  } catch { return 1; }
})();

/** Weekday names in the order the week runs. */
export const weekdays = (style) => Array.from({ length: 7 }, (_, i) => new Date(2023, 0, 1 + ((firstDay + i) % 7), 12).toLocaleDateString(undefined, { weekday: style }));

export const fullDate = (iso) => dayDate(iso).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

// ---------- popovers ----------

let openPop = null;

/** Shows `el` as a popover next to `rect`. Esc or a click outside closes it. Returns close(). */
export function popover(rect, el, onClose) {
  closeMenu();
  if (openPop) openPop();
  const back = document.activeElement;
  document.body.append(el);
  placeFloating(el, { x: rect.left, y: rect.bottom + 6, flipY: rect.top });
  let open = true;
  const close = (refocus) => {
    if (!open) return;
    open = false;
    openPop = null;
    document.removeEventListener('pointerdown', off, true);
    document.removeEventListener('keydown', key, true);
    const inside = el.contains(document.activeElement);
    el.remove();
    if (refocus !== false && inside && back && back.isConnected) back.focus({ preventScroll: true });
    if (onClose) onClose();
  };
  const off = (e) => { if (!el.contains(e.target)) close(false); };
  const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
  setTimeout(() => { if (open) document.addEventListener('pointerdown', off, true); });
  document.addEventListener('keydown', key, true);
  openPop = close;
  return close;
}

export const closePopover = () => { if (openPop) openPop(false); };

// ---------- date picker ----------

const REPEAT_LABEL = { daily: 'Every day', weekly: 'Every week', monthly: 'Every month' };

/** value: { due, repeat }. onChange({ due, repeat }) runs on every change; due is null for "Remove". opts.repeat: false leaves out repeating. */
export function openDuePicker(rect, value, onChange, opts = {}) {
  const p = parseDue(value.due);
  let date = p ? p.date : null;
  let time = p ? p.time : null;
  let repeat = p ? repeatOf(value) : null;
  let cursor = date || isoDate(); // the day the keyboard is on
  let close = () => {};

  const send = () => onChange({ due: date ? (time ? `${date}T${time}` : date) : null, repeat: date ? repeat : null });
  const pick = (iso, done = true) => { date = iso; cursor = iso; send(); if (done) close(); else draw(); };

  const quick = h('div', { class: 'due-quick' }, [['Today', 0], ['Tomorrow', 1], ['Next week', 7]].map(([label, n]) => h('button', {
    onclick: () => pick(addDays(isoDate(), n)),
  }, label)));
  const title = h('span', { class: 'due-month' });
  const grid = h('div', { class: 'due-grid', role: 'grid', 'aria-label': 'Choose a day' });
  const step = (n) => { cursor = addMonths(cursor, n); draw(); };
  const timeIn = h('input', { type: 'time', class: 'due-time', 'aria-label': 'Time', value: time || '' });
  timeIn.addEventListener('change', () => {
    time = /^\d\d:\d\d$/.test(timeIn.value) ? timeIn.value : null;
    if (!date) date = cursor;
    send();
    draw();
  });
  const noTime = h('button', { class: 'ibtn', title: 'All day', 'aria-label': 'Remove the time', onclick: () => { time = null; timeIn.value = ''; send(); draw(); } }, icon('x', 14));
  const rep = h('select', { class: 'due-repeat', 'aria-label': 'Repeat' },
    h('option', { value: '' }, 'Doesn\'t repeat'),
    Object.entries(REPEAT_LABEL).map(([v, l]) => h('option', { value: v }, l)));
  rep.value = repeat || '';
  rep.addEventListener('change', () => { repeat = rep.value || null; if (!date) date = cursor; send(); draw(); });
  const remove = h('button', { class: 'due-remove', onclick: () => { date = null; send(); close(); } }, icon('calendar-x', 14), 'Remove date');

  const el = h('div', { class: 'popover due-pop', role: 'dialog', 'aria-label': opts.repeat === false ? 'Date' : 'Due date' },
    quick,
    h('div', { class: 'due-nav' }, title,
      h('button', { class: 'ibtn', title: 'Previous month', 'aria-label': 'Previous month', onclick: () => step(-1) }, icon('chevron-left', 16)),
      h('button', { class: 'ibtn', title: 'Next month', 'aria-label': 'Next month', onclick: () => step(1) }, icon('chevron-right', 16))),
    grid,
    h('label', { class: 'due-line' }, icon('clock', 15), h('span', {}, 'Time'), timeIn, noTime),
    opts.repeat === false ? null : h('label', { class: 'due-line' }, icon('repeat', 15), h('span', {}, 'Repeat'), rep),
    remove);

  function draw(focus) {
    const today = isoDate();
    title.textContent = dayDate(cursor).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    noTime.hidden = !time;
    remove.hidden = !date;
    grid.replaceChildren(
      ...weekdays('narrow').map((d) => h('span', { class: 'due-wd', 'aria-hidden': 'true' }, d)),
      ...monthWeeks(cursor, firstDay).flat().map((iso) => h('button', {
        class: `due-day${iso.slice(0, 7) !== cursor.slice(0, 7) ? ' out' : ''}${iso === today ? ' today' : ''}${iso === date ? ' on' : ''}`,
        'aria-label': fullDate(iso), 'aria-pressed': String(iso === date), tabindex: iso === cursor ? '0' : '-1', 'data-day': iso,
        onclick: () => pick(iso),
      }, String(+iso.slice(8)))));
    if (focus) grid.querySelector('[tabindex="0"]').focus();
  }
  grid.addEventListener('keydown', (e) => {
    const n = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (n) cursor = addDays(cursor, n);
    else if (e.key === 'PageUp' || e.key === 'PageDown') cursor = addMonths(cursor, e.key === 'PageUp' ? -1 : 1);
    else return;
    e.preventDefault();
    draw(true);
  });

  draw();
  close = popover(rect, el);
  grid.querySelector('[tabindex="0"]').focus({ preventScroll: true });
}

// ---------- the chip ----------

/** The chip's look for a due date: '' | 'over' | 'today' | 'done'. */
const dueState = (o) => (o.done ? 'done' : isOverdue(o.due) ? 'over' : parseDue(o.due).date === isoDate() ? 'today' : '');

export function dueChip(o, onclick) {
  const repeat = repeatOf(o);
  return h(onclick ? 'button' : 'span', {
    class: `due-chip ${dueState(o)}`, onclick,
    title: `Due ${fullDate(parseDue(o.due).date)}${repeat ? `, ${REPEAT_LABEL[repeat].toLowerCase()}` : ''}`,
  }, icon(repeat ? 'repeat' : 'calendar', 12), fmtDue(o.due));
}

/**
 * Where a row or block (`o`) shows its due date.
 *   change   called after the date changes
 *   add      show a calendar button when there's no date (CSS shows it on hover)
 *   onPaint  called when the task may have changed elsewhere (e.g. ticked in Upcoming)
 * The element has cnTarget, cnPaint() and cnOpen().
 */
export function dueSlot(o, { change, add = false, onPaint = null }) {
  const el = h('span', { class: 'due-slot', contenteditable: 'false' });
  let sig = null;
  const open = () => openDuePicker((el.firstChild || el.parentElement).getBoundingClientRect(), o, (v) => {
    setDue(o, v.due, v.repeat);
    el.cnPaint();
    change();
  });
  el.cnTarget = o;
  el.cnOpen = open;
  el.cnPaint = () => {
    if (onPaint) onPaint();
    const has = !!parseDue(o.due);
    const now = has ? `${fmtDue(o.due)}|${repeatOf(o)}|${dueState(o)}` : '';
    if (now === sig) return;
    sig = now;
    el.replaceChildren(...(has ? [dueChip(o, open)] : add ? [h('button', { class: 'due-add', title: 'Due date (Ctrl+Shift+D)', 'aria-label': 'Add a due date', onclick: open }, icon('calendar-plus', 14))] : []));
  };
  el.cnPaint();
  return el;
}

/** Updates every date chip on screen: after a change made elsewhere, and as time passes. */
export function paintDue() {
  document.querySelectorAll('.due-slot').forEach((el) => { if (el.cnPaint) el.cnPaint(); });
}

/** Ticks or unticks a task on the open board. Says so when a repeating one moves on. */
export function tick(o, done) {
  const next = setDone(o, done);
  if (next) toast(`Done. Next: ${fmtDue(next)}`, 5000, { label: 'Undo', onClick: () => api.undo() });
  return next;
}

// ---------- tasks on any board ----------

const find = (board, t) => boardTasks(board).find((x) => x.itemId === t.itemId && x.rowId === t.rowId)
  // A block without a date or column isn't a task, but can still be changed.
  || (t.rowId ? null : (() => { const it = (board.items || []).find((i) => i && i.id === t.itemId); return it ? { o: it, it } : null; })());

/** Dated tasks on all boards. The open board's come from the page, so they're never behind. */
export async function allTasks() {
  const list = await window.cn.invoke('x:reminders:list').catch((err) => { console.error(err); return []; });
  const lib = api.library();
  const open = api.board();
  const meta = new Map((lib ? lib.boards : []).map((b) => [b.id, b]));
  const out = list.filter((t) => meta.has(t.boardId) && (!open || t.boardId !== open.id));
  if (open) out.push(...boardTasks(open).filter((t) => t.due).map((t) => ({ ...t, boardId: open.id })));
  return out.map((t) => ({ ...t, board: meta.get(t.boardId) || { id: t.boardId, title: 'Untitled' } }));
}

/**
 * Changes a task on any board: fn(o) edits the row or item. Resolves with its
 * state before the change ({ due, repeat, ... }), or null if it's gone.
 */
export async function patchTask(t, fn) {
  if (isViewOnly(t.boardId)) { sayViewOnly(true); return null; }
  const before = (o) => structuredClone({ due: o.due, repeat: o.repeat, repeatDay: o.repeatDay, status: o.status, done: o.done });
  const live = () => { const b = api.board(); return b && b.id === t.boardId ? b : null; };
  const onLive = () => {
    const hit = find(live(), t);
    if (!hit) return null;
    const was = before(hit.o);
    fn(hit.o);
    api.change();
    paintDue();
    emit('tasks:changed');
    return was;
  };
  let was = null;
  if (live()) was = onLive();
  else {
    await flush();
    const b = await window.cn.loadBoard(t.boardId);
    const hit = b && !b.locked && Array.isArray(b.items) ? find(b, t) : null;
    if (hit && live()) was = onLive(); // opened meanwhile
    else if (hit) {
      was = before(hit.o);
      fn(hit.o);
      scheduleSave(b);
      await flush();
      // Opened while it was being written: that copy may be the old one.
      if (live()) onLive();
      emit('tasks:changed');
    }
  }
  if (!was) toast('That task isn\'t there any more.');
  return was;
}

const restore = (o, was) => { for (const [k, v] of Object.entries(was)) { if (v === undefined) delete o[k]; else o[k] = v; } };

/** patchTask with a toast that offers Undo (other boards have no undo history here). */
export async function patchWithUndo(t, fn, message) {
  const was = await patchTask(t, fn);
  if (was) toast(typeof message === 'function' ? message() : message, 5000, { label: 'Undo', onClick: () => patchTask(t, (o) => restore(o, was)) });
  return was;
}

/** Ticks a task on any board. */
export function tickTask(t, done) {
  let next = null;
  return patchWithUndo(t, (o) => { next = setDone(o, done); }, () => (next ? `Done. Next: ${fmtDue(next)}` : done ? 'Done' : 'Marked as not done'));
}

/** Opens a task's board and shows the task there. */
export async function showTask(t) {
  await api.openBoard(t.boardId || (api.board() && api.board().id), { reveal: t.itemId });
  if (!t.rowId) return;
  setTimeout(() => {
    const row = document.querySelector(`#view [data-row="${CSS.escape(t.rowId)}"], #view [data-card="${CSS.escape(t.rowId)}"]`);
    if (row) flash(row);
  }, 80);
}

export function flash(el) {
  el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
  el.classList.remove('reveal-flash');
  void el.offsetWidth;
  el.classList.add('reveal-flash');
}

/**
 * Adds a to-do to the board: to the checklist used last for this, the only
 * one, or the one called Tasks. If there's none, a new Tasks checklist is
 * added at the end. Call ctx.change() afterwards.
 */
export function addTask(board, text, props = {}) {
  const lists = board.items.filter((i) => i.type === 'checklist' && Array.isArray(i.rows));
  const saved = board.extra && board.extra.kanban && board.extra.kanban.list;
  let list = lists.find((l) => l.id === saved) || (lists.length === 1 ? lists[0] : lists.find((l) => (l.title || '').trim().toLowerCase() === 'tasks'));
  if (!list) {
    list = newItem('checklist', { title: 'Tasks', rows: [] });
    Object.assign(list, placeBelow(board));
    board.items.push(list);
  }
  const row = { id: uid(), text, done: false, ...props };
  const last = list.rows[list.rows.length - 1];
  if (last && !String(last.text || '').trim() && !last.due) list.rows.pop(); // the blank line at the end
  list.rows.push(row);
  return row;
}

/** Removes a task: the row, or the whole text block or sticky. */
export function removeTask(board, t) {
  if (t.rowId) {
    t.it.rows.splice(t.it.rows.indexOf(t.o), 1);
    // A checklist left with nothing in it goes too.
    if (t.it.rows.length || t.it.title) return;
  }
  board.items.splice(board.items.indexOf(t.it), 1);
}
