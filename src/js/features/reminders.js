// Due dates outside the views: block menu entries, typing "@tomorrow 3pm",
// the Upcoming page, opening what a notification points at, and the setting.
// Notifications themselves come from main/features/reminders.js.

import { addSideLink } from '../side-links.js';
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, registerCommand, registerItemActions, registerSettings, settings } from '../api.js';
import { toast } from '../ui.js';
import { atHooks } from '../rich.js';
import { addDays, byDue, fmtDue, isOverdue, isoDate, parseDue, parseWhen, setDone, setDue, startsWhen } from '../due-core.js';
import { allTasks, dueChip, openDuePicker, paintDue, patchWithUndo, showTask, tick, tickTask } from '../due.js';

// ---------- setting a date ----------

const datable = (items) => items.length > 0 && items.every((it) => it.type === 'text' || it.type === 'sticky');

/** Where to open the picker for items: their chip or block in the view. */
function rectOf(it) {
  const el = document.querySelector(`#view [data-id="${CSS.escape(it.id)}"], #view [data-card="${CSS.escape(it.id)}"]`);
  const at = el && (el.querySelector('.due-slot > *') || el.querySelector('.blk-body') || el);
  const r = at ? at.getBoundingClientRect() : { left: innerWidth / 2, top: 120, bottom: 120 };
  return { left: r.left, top: Math.max(60, r.top), bottom: Math.min(innerHeight - 40, Math.max(60, r.bottom)) };
}

function dateItems(items) {
  openDuePicker(rectOf(items[0]), items[0], (v) => {
    for (const it of items) setDue(it, v.due, v.repeat);
    paintDue();
    api.change();
  });
}

registerItemActions((items) => {
  if (!datable(items)) return [];
  const dated = items.some((it) => it.due);
  const tasks = items.every((it) => it.due || typeof it.status === 'string');
  const done = items.every((it) => it.done);
  return [
    { heading: 'Task' },
    { label: dated ? 'Change due date…' : 'Due date…', icon: 'calendar', task: true, onClick: () => dateItems(items) },
    ...(tasks ? [{
      label: done ? 'Mark as not done' : 'Mark as done', icon: 'circle-check', task: true,
      onClick: () => { for (const it of items) if (items.length === 1) tick(it, !done); else setDone(it, !done); paintDue(); api.change(); },
    }] : []),
  ].map((a) => ({ ...a, task: true }));
});

// The to-do or block you were last typing in, for the shortcut and command.
let lastSlot = null;
const slotOf = (el) => {
  const box = el && el.closest && el.closest('.cl-row, .kb-card, .txwrap, .sticky');
  return box ? box.querySelector('.due-slot') : null;
};

function dateHere() {
  const ae = document.activeElement;
  const slot = slotOf(ae) || lastSlot;
  if (slot && slot.isConnected && slot.cnOpen) slot.cnOpen();
  else toast('Click a to-do or a block first.');
}

/** "@tomorrow 3pm" in the board link menu (rich.js) sets the date of that to-do or block. */
function atDate(q, root) {
  const slot = slotOf(root);
  const due = slot && slot.cnTarget && parseWhen(q);
  if (!due) return null;
  return {
    title: `Due ${fmtDue(due).replace(/^(Today|Tomorrow)/, (s) => s.toLowerCase())}`,
    icon: 'calendar',
    group: 'Due date',
    run: () => { setDue(slot.cnTarget, due); slot.cnPaint(); api.change(); },
  };
}

atDate.keepOpen = startsWhen;

// ---------- upcoming ----------

let page = null;

function closeUpcoming() {
  if (!page) return;
  const p = page;
  page = null;
  document.removeEventListener('keydown', p.key, true);
  p.offs.forEach((off) => off());
  p.el.remove();
  paintSide();
}

function openUpcoming() {
  if (page) { closeUpcoming(); return; }
  if (document.activeElement) document.activeElement.blur();
  const list = h('div', { class: 'up-list' });
  const back = h('button', { class: 'up-back', onclick: closeUpcoming }, icon('arrow-left', 16), h('span', {}, 'Back to the board'));
  const el = h('section', { class: 'up-page', 'aria-label': 'Upcoming' },
    h('div', { class: 'up-bar' }, back),
    h('div', { class: 'up-scroll' }, h('div', { class: 'up-col' }, h('h1', {}, 'Upcoming'), list)));
  document.getElementById('main').append(el);
  const key = (e) => { if (e.key === 'Escape' && !document.querySelector('.popover, .menu, .modal, .palette')) { e.preventDefault(); e.stopPropagation(); closeUpcoming(); } };
  document.addEventListener('keydown', key, true);

  const draw = async () => {
    const tasks = (await allTasks()).filter((t) => t.due && !t.done).sort(byDue);
    if (!page) return;
    const today = isoDate();
    const week = addDays(today, 7);
    const day = (t) => t.due.slice(0, 10);
    const groups = [
      ['Overdue', tasks.filter((t) => isOverdue(t.due))],
      ['Today', tasks.filter((t) => !isOverdue(t.due) && day(t) === today)],
      ['Next 7 days', tasks.filter((t) => day(t) > today && day(t) <= week)],
    ].filter(([, l]) => l.length);
    const later = tasks.filter((t) => day(t) > week).length;
    const top = el.querySelector('.up-scroll').scrollTop;
    list.replaceChildren(
      ...groups.map(([name, l]) => h('section', { class: 'up-group' },
        h('h2', { class: name === 'Overdue' ? 'over' : null }, name, h('span', { class: 'kb-count' }, String(l.length))),
        l.map(row))),
      groups.length ? '' : h('div', { class: 'up-empty' }, h('b', {}, 'Nothing due in the next 7 days'),
        'Point at a to-do and click the calendar to give it a date, or use the menu of a text block or sticky.'),
      later ? h('div', { class: 'up-later' }, `${later} more ${later === 1 ? 'task is' : 'tasks are'} due later. See ${later === 1 ? 'it' : 'them'} in the calendar with "All boards" on.`) : '');
    el.querySelector('.up-scroll').scrollTop = top;
  };

  function row(t) {
    const check = h('button', { class: 'cl-check', role: 'checkbox', 'aria-checked': 'false', 'aria-label': 'Done', onclick: () => tickTask(t, true) }, icon('check', 12));
    const chip = dueChip(t, () => openDuePicker(chip.getBoundingClientRect(), t, (v) => {
      t.due = v.due;
      t.repeat = v.repeat;
      patchWithUndo(t, (o) => setDue(o, v.due, v.repeat), v.due ? `Due ${fmtDue(v.due)}` : 'Removed the date');
    }));
    return h('div', { class: 'up-row' }, check,
      h('button', { class: 'up-text', title: 'Open its board', onclick: () => { closeUpcoming(); showTask(t); } },
        h('span', {}, t.text.trim().replace(/\s+/g, ' ') || 'Untitled'),
        h('small', {}, [...new Set([t.board.title || 'Untitled', t.list])].filter(Boolean).join(' · '))),
      chip);
  }

  page = { el, key, offs: [on('tasks:changed', draw), on('board:opened', closeUpcoming), on('board:locked', closeUpcoming), window.cn.on('x:reminders:changed', draw)] };
  paintSide();
  draw();
  back.focus({ preventScroll: true });
}

// ---------- sidebar ----------

let sideBtn = null;
let sideCount = null;

async function paintSide() {
  if (!sideBtn) return;
  sideBtn.classList.toggle('active', !!page);
  const today = isoDate();
  const n = (await allTasks()).filter((t) => t.due && !t.done && t.due.slice(0, 10) <= today).length;
  sideCount.textContent = n ? String(n) : '';
  sideBtn.title = n ? `${n} due today or overdue` : 'Due dates on all boards';
}

let sideTimer = null;
const paintSideSoon = () => { clearTimeout(sideTimer); sideTimer = setTimeout(paintSide, 900); };

// ---------- setting ----------

const config = () => { const r = settings().reminders; return { on: !(r && r.on === false), time: r && /^\d\d:\d\d$/.test(r.time) ? r.time : '09:00' }; };

function settingsRow() {
  const c = config();
  const save = () => { settings().reminders = { ...c }; api.saveLibrary(); window.cn.invoke('x:reminders:config', c).catch((err) => console.error(err)); };
  const input = h('input', { type: 'checkbox', class: 'switch-input' });
  input.checked = c.on;
  const time = h('input', { type: 'time', class: 'due-time', value: c.time, 'aria-label': 'Time for all-day reminders' });
  const at = h('label', { class: 'set-row rem-time' }, h('span', { class: 'set-text' }, h('span', { class: 'set-label' }, 'All-day reminders at')), time);
  at.hidden = !c.on;
  input.addEventListener('change', () => { c.on = input.checked; at.hidden = !c.on; save(); });
  time.addEventListener('change', () => { if (/^\d\d:\d\d$/.test(time.value)) { c.time = time.value; save(); } });
  return h('div', {},
    h('label', { class: 'set-row' },
      h('span', { class: 'set-text' }, h('span', { class: 'set-label' }, 'Remind me when something is due'),
        h('span', { class: 'set-hint' }, 'Only works while CanvasNotes is running, open or in the tray. Anything missed shows once at the next start.')),
      input, h('span', { class: 'switch', 'aria-hidden': 'true' })),
    at);
}

// ---------- setup ----------

export function setup() {
  atHooks.push(atDate);
  registerSettings({ tab: 'planning', id: 'reminders', title: 'Due dates', order: 10, kw: 'notification alert', render: settingsRow });
  // Upcoming covers the board, so opening one (even the one underneath) closes it.
  const { openBoard } = api;
  api.openBoard = (...args) => { closeUpcoming(); return openBoard(...args); };
  registerCommand({ id: 'task.upcoming', label: 'Upcoming', icon: 'calendar-clock', run: () => { if (!page) openUpcoming(); } });
  registerCommand({ id: 'task.due', label: 'Set a due date', icon: 'calendar', keys: 'Ctrl+Shift+D', run: dateHere });

  document.addEventListener('focusin', (e) => {
    const slot = e.target.closest && e.target.closest('#view') && slotOf(e.target);
    if (slot) lastSlot = slot;
  });
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || !e.ctrlKey || !e.shiftKey || e.altKey || e.key.toLowerCase() !== 'd') return;
    if (!slotOf(document.activeElement)) return;
    e.preventDefault();
    e.stopPropagation();
    dateHere();
  }, true);

  const nav = document.getElementById('board-list');
  if (nav) {
    sideCount = h('span', { class: 'side-due' });
    sideBtn = addSideLink({ id: 'upcoming-btn', label: 'Upcoming', icon: 'calendar-clock', order: 15, onclick: openUpcoming });
    sideBtn.append(sideCount);
  }
  on('board:changed', paintSideSoon);
  on('tasks:changed', paintSideSoon);
  on('board:opened', paintSideSoon);
  on('board:trashed', paintSideSoon);
  window.cn.on('x:reminders:changed', paintSideSoon);
  // "Today" turns into "Yesterday", and a time passes.
  setInterval(() => { paintDue(); paintSide(); }, 60000);

  // A clicked notification. The first board has to open before another can.
  const go = (t) => {
    if (!t || typeof t !== 'object') return;
    if (t.upcoming) { if (!page) openUpcoming(); return; }
    if (!api.library().boards.some((b) => b.id === t.boardId)) { toast('That board isn\'t here any more.'); return; }
    closeUpcoming();
    showTask(t);
  };
  let opened = false;
  let waiting = null;
  const first = on('board:opened', () => { opened = true; first(); if (waiting) { const t = waiting; waiting = null; setTimeout(() => go(t), 100); } });
  const receive = (t) => { if (opened) go(t); else waiting = t; };
  window.cn.on('x:reminders:open', receive);
  window.cn.invoke('x:reminders:config', config()).catch(() => {});
  window.cn.invoke('x:reminders:ready').then(receive).catch(() => {});
}
