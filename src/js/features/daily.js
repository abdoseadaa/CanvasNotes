// Daily notes: one page per day, opened with one click.
//
// A daily note is an ordinary board with board.extra.daily = 'YYYY-MM-DD'
// (local date). The date is copied to its library entry (meta.daily), so notes
// are found without reading boards. The title is only a title: renaming the
// board changes nothing.
// Only this person's own boards count: a board of someone else could claim to be
// today's note, and what's typed there would go to them.
//   board.extra.carried   day whose unfinished tasks were carried over or dismissed
//   settings().dailyFolder    folder new daily notes go to
//   settings().dailyTemplate  { kind: 'built-in' | 'template' | 'board', id }

import { h, iconBtn } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, emit, settings, registerCommand, registerSettings } from '../api.js';
import { newItem, placeBelow, estimateH, uid } from '../model.js';
import { toast, closeMenu } from '../ui.js';
import { tidyTopHooks } from '../tidy.js';
import { addSideLink } from '../side-links.js';
import { isForeign } from '../shared-boards.js';
import { BUILT_IN, userTemplates, freshCopy } from './templates.js';

const KEYS = 'Ctrl+Shift+T';

// ---------- dates ----------

const pad = (n) => String(n).padStart(2, '0');
const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayKey = () => keyOf(new Date());
/** Noon, so daylight saving never moves it to another day. */
const dateOf = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d, 12); };
const isKey = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && keyOf(dateOf(v)) === v;
const fmt = (key, opts) => dateOf(key).toLocaleDateString(undefined, opts);
const longDate = (key) => fmt(key, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
const dayName = (key) => {
  const diff = Math.round((dateOf(key) - dateOf(todayKey())) / 86400000);
  if (Math.abs(diff) > 1) return longDate(key);
  const s = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(diff, 'day');
  return s.charAt(0).toLocaleUpperCase() + s.slice(1);
};

/** 1 (Monday) to 7 (Sunday). */
function firstWeekday() {
  try {
    const l = new Intl.Locale(navigator.language);
    const w = l.getWeekInfo ? l.getWeekInfo() : l.weekInfo;
    if (w && w.firstDay) return w.firstDay;
  } catch { /* use Monday */ }
  return 1;
}

// ---------- finding notes ----------

/** 'YYYY-MM-DD' -> library entry. If two boards share a day, the one edited last. */
function notes() {
  const out = new Map();
  for (const m of api.library().boards) {
    if (!isKey(m.daily) || isForeign(m.id)) continue;
    const other = out.get(m.daily);
    if (!other || (m.updatedAt || 0) > (other.updatedAt || 0)) out.set(m.daily, m);
  }
  return out;
}

/** The day of the open board, or null. */
function dayOfBoard(b = api.board()) {
  if (!b || isForeign(b.id)) return null;
  if (b.extra && isKey(b.extra.daily)) return b.extra.daily;
  const m = api.library().boards.find((x) => x.id === b.id);
  return m && isKey(m.daily) ? m.daily : null;
}

/** Fills in library dates that are missing, e.g. after library.json was lost. */
async function repair() {
  let list = [];
  try { list = await window.cn.invoke('x:daily:list'); } catch (err) { console.error(err); return; }
  let changed = false;
  for (const { id, daily } of list) {
    const m = api.library().boards.find((x) => x.id === id);
    if (m && !isForeign(id) && isKey(daily) && m.daily !== daily) { m.daily = daily; changed = true; }
  }
  if (changed) { api.saveLibrary(); refreshNav(); }
}

// ---------- opening and creating ----------

/** The folder for daily notes. Made once; if it was deleted, notes go to the top level. */
function folder() {
  const lib = api.library();
  const s = settings();
  if (!Array.isArray(lib.folders)) lib.folders = [];
  if (s.dailyFolder) return lib.folders.some((f) => f.id === s.dailyFolder) ? s.dailyFolder : null;
  const top = [...lib.folders.filter((f) => !f.parent), ...lib.boards.filter((b) => !b.folder)].map((x) => x.order).filter(Number.isFinite);
  const f = { id: uid(), name: 'Daily notes', parent: null, collapsed: true, order: top.length ? Math.max(...top) + 1 : 0 };
  lib.folders.push(f);
  s.dailyFolder = f.id;
  return f.id;
}

/** { items, extra, mode } from the chosen template, or null for a blank page. */
async function fromTemplate() {
  const t = settings().dailyTemplate;
  if (!t || !t.id) return null;
  if (t.kind === 'built-in') {
    const tpl = BUILT_IN.find((x) => x.id === t.id);
    if (!tpl) return null;
    const { items } = tpl.build();
    items.forEach((it) => { it.auto = true; });
    return { items, mode: tpl.mode };
  }
  let src = null;
  if (t.kind === 'template') src = userTemplates().find((x) => x.id === t.id);
  else if (api.library().boards.some((b) => b.id === t.id)) src = await api.loadBoard(t.id);
  if (!src || src.locked || !Array.isArray(src.items)) {
    toast(src && src.locked ? 'The board used as the daily template is locked, so this page is blank.' : 'The daily note template is gone, so this page is blank.', 7000);
    return null;
  }
  const copy = await freshCopy(JSON.parse(JSON.stringify(src.items)), src.extra);
  if (copy.extra) { delete copy.extra.daily; delete copy.extra.carried; }
  return { items: copy.items, extra: copy.extra, mode: src.mode };
}

let opening = null;

/** Opens the note for a day, making it if there is none. */
export function openDay(key = todayKey()) {
  if (opening) return opening;
  opening = (async () => {
    let have = notes().get(key);
    if (!have) { await repair(); have = notes().get(key); }
    if (have) { await api.openBoard(have.id); return; }
    const t = (await fromTemplate()) || {};
    const title = longDate(key);
    const b = await api.createBoard({
      title: title.charAt(0).toLocaleUpperCase() + title.slice(1), items: t.items || [], mode: ['space', 'kanban', 'calendar', 'draw'].includes(t.mode) ? t.mode : 'tidy',
      extra: { ...(t.extra || {}), daily: key }, open: false,
    });
    const m = api.library().boards.find((x) => x.id === b.id);
    m.daily = key;
    m.folder = folder();
    await api.saveLibrary();
    api.refreshSidebar();
    emit('library:changed', api.library());
    await api.openBoard(b.id);
  })().catch((err) => { console.error(err); toast('The daily note couldn\'t be opened.'); }).finally(() => { opening = null; });
  return opening;
}

// ---------- unfinished tasks ----------

const openRows = (b) => (b && !b.locked && Array.isArray(b.items) ? b.items : [])
  .filter((it) => it.type === 'checklist').flatMap((it) => it.rows || []).filter((r) => r && !r.done && String(r.text || '').trim());

/** The last note before `key`, if it still has open checklist rows. */
async function leftOver(key) {
  const days = [...notes().keys()].filter((k) => k < key).sort();
  const last = days[days.length - 1];
  if (!last) return null;
  const b = await api.loadBoard(notes().get(last).id);
  const rows = openRows(b);
  return rows.length ? { day: last, rows } : null;
}

function carryOver(board, left) {
  if (api.board() !== board) return;
  const list = newItem('checklist', {
    title: `From ${fmt(left.day, { weekday: 'long', day: 'numeric', month: 'long' })}`,
    // `from`: the row this one replaces, so its due date doesn't count twice.
    rows: left.rows.map((r) => ({ ...structuredClone(r), id: uid(), done: false, from: r.id })),
  });
  // On top of the page; in Space below everything, where it covers nothing.
  const blank = board.items.every((it) => it.type === 'text' && !String(it.text || '').trim());
  if (blank && board.items[0]) {
    list.x = board.items[0].x;
    list.y = board.items[0].y;
    board.items[0].y += estimateH(list) + 16;
  } else Object.assign(list, placeBelow(board));
  board.items.unshift(list);
  board.extra = { ...(board.extra || {}), carried: left.day };
  api.change();
  api.rerender();
  toast(left.rows.length === 1 ? 'Carried over 1 task' : `Carried over ${left.rows.length} tasks`, 6000, { label: 'Undo', onClick: () => api.undo() });
}

// ---------- the bar on top of a daily note ----------

let nav = null; // { el, board }

function navEl(board, floating) {
  const el = h('div', { class: `daily-nav${floating ? ' floating' : ''}`, role: 'navigation', 'aria-label': 'Daily notes' });
  nav = { el, board };
  paintNav();
  offerLeftOver(el, board);
  return el;
}

function paintNav() {
  if (!nav) return;
  const key = dayOfBoard(nav.board);
  if (!key) { nav.el.replaceChildren(); return; }
  const today = todayKey();
  const days = [...notes().keys()].sort();
  const prev = days.filter((k) => k < key).pop() || null;
  let next = days.find((k) => k > key) || null;
  // Today is always reachable, even before its note exists.
  if (key < today && (!next || next > today)) next = today;
  const step = (name, k, none, label) => {
    const b = iconBtn(name, k ? `${label}: ${dayName(k)}` : none, () => k && openDay(k));
    if (!k) b.disabled = true;
    return b;
  };
  const dateBtn = h('button', { class: 'daily-date', title: 'Choose a day', 'aria-haspopup': 'dialog', onclick: () => openCalendar(dateBtn, key) },
    icon('calendar-days', 15), h('span', {}, Math.abs(dateOf(key) - dateOf(today)) < 1.5 * 86400000 ? `${dayName(key)}, ${fmt(key, { day: 'numeric', month: 'long' })}` : fmt(key, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' })), icon('chevron-down', 13));
  const row = h('div', { class: 'daily-row' }, step('chevron-left', prev, 'No earlier daily note', 'Previous'), dateBtn, step('chevron-right', next, 'No later daily note', 'Next'),
    key === today ? null : h('button', { class: 'daily-today', onclick: () => openDay() }, 'Go to today'));
  const offer = nav.el.querySelector('.daily-offer');
  nav.el.replaceChildren(...[row, offer].filter(Boolean));
}

const refreshNav = () => { if (nav && nav.el.isConnected) paintNav(); };

async function offerLeftOver(el, board) {
  const key = dayOfBoard(board);
  if (key !== todayKey()) return;
  let left = null;
  try { left = await leftOver(key); } catch (err) { console.error(err); }
  if (!left || api.board() !== board || !nav || nav.el !== el) return;
  if (board.extra && board.extra.carried === left.day) return;
  const n = left.rows.length;
  const box = h('div', { class: 'daily-offer' },
    h('span', {}, `${n} unfinished ${n === 1 ? 'task' : 'tasks'} from ${fmt(left.day, { weekday: 'long', day: 'numeric', month: 'long' })}`),
    h('button', { class: 'daily-carry', onclick: () => carryOver(board, left) }, 'Carry over'),
    iconBtn('x', 'Dismiss', () => {
      if (api.board() !== board) return;
      board.extra = { ...(board.extra || {}), carried: left.day };
      box.remove();
      api.change();
    }));
  el.append(box);
}

// ---------- calendar ----------

let cal = null;

function closeCalendar() {
  if (!cal) return;
  document.removeEventListener('pointerdown', cal.off, true);
  document.removeEventListener('keydown', cal.key, true);
  cal.el.remove();
  cal = null;
}

function openCalendar(anchor, selected = dayOfBoard() || todayKey()) {
  closeMenu();
  if (cal) { closeCalendar(); return; }
  let month = dateOf(selected);
  let focus = selected;
  const el = h('div', { class: 'popover daily-cal', role: 'dialog', 'aria-label': 'Daily notes' });
  const first = firstWeekday();

  function draw(moveFocus) {
    const y = month.getFullYear();
    const m = month.getMonth();
    const have = notes();
    const today = todayKey();
    const lead = (new Date(y, m, 1, 12).getDay() - (first % 7) + 7) % 7;
    const count = new Date(y, m + 1, 0).getDate();
    // 5 January 2025 was a Sunday.
    const heads = Array.from({ length: 7 }, (_, i) => new Date(2025, 0, 5 + ((first + i) % 7), 12));
    const go = (d) => { month = new Date(y, m + d, 1, 12); focus = keyOf(month); draw(); };
    const days = Array.from({ length: count }, (_, i) => {
      const key = `${String(y).padStart(4, '0')}-${pad(m + 1)}-${pad(i + 1)}`;
      const on = have.has(key);
      return h('button', {
        class: `dcal-day${on ? ' has' : ''}${key === today ? ' today' : ''}${key === selected ? ' on' : ''}`, 'data-day': key, tabindex: key === focus ? '0' : '-1',
        title: on ? longDate(key) : `New note for ${longDate(key)}`, 'aria-label': `${longDate(key)}${on ? '' : ', no note yet'}`, 'aria-current': key === today ? 'date' : null,
        onclick: () => { closeCalendar(); openDay(key); },
      }, (i + 1).toLocaleString(undefined, { useGrouping: false }));
    });
    el.replaceChildren(
      h('div', { class: 'dcal-head' },
        h('div', { class: 'dcal-month' }, month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })),
        iconBtn('chevron-left', 'Previous month', () => go(-1)), iconBtn('chevron-right', 'Next month', () => go(1))),
      h('div', { class: 'dcal-grid' },
        heads.map((d) => h('span', { class: 'dcal-wd', 'aria-hidden': 'true' }, d.toLocaleDateString(undefined, { weekday: 'short' }))),
        Array.from({ length: lead }, () => h('span')), days),
      h('button', { class: 'dcal-today', onclick: () => { closeCalendar(); openDay(); } }, 'Today'));
    if (moveFocus) { const b = el.querySelector(`[data-day="${focus}"]`); if (b) b.focus(); }
  }

  el.addEventListener('keydown', (e) => {
    const d = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (!d || !e.target.closest('.dcal-day')) return;
    e.preventDefault();
    e.stopPropagation();
    const t = dateOf(focus);
    t.setDate(t.getDate() + d);
    focus = keyOf(t);
    month = new Date(t.getFullYear(), t.getMonth(), 1, 12);
    draw(true);
  });
  month = new Date(month.getFullYear(), month.getMonth(), 1, 12);
  document.body.append(el);
  draw(true);
  const r = anchor.getBoundingClientRect();
  el.style.left = `${Math.round(Math.max(8, Math.min(r.left, innerWidth - el.offsetWidth - 8)))}px`;
  el.style.top = `${Math.round(Math.max(8, Math.min(r.bottom + 6, innerHeight - 340)))}px`;
  const off = (e) => { if (!el.contains(e.target) && !anchor.contains(e.target)) closeCalendar(); };
  const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeCalendar(); anchor.focus(); } };
  setTimeout(() => document.addEventListener('pointerdown', off, true));
  document.addEventListener('keydown', key, true);
  cal = { el, off, key };
}

// ---------- midnight ----------

let lastDay = null;

/** Runs every minute and when the window comes back, so sleep doesn't matter. */
function checkDay() {
  const now = todayKey();
  if (now === lastDay) return;
  const before = lastDay;
  lastDay = now;
  if (before) emit('day:changed');
  closeCalendar();
  refreshNav();
  // Never switch pages by itself: you may be in the middle of a sentence.
  if (before && dayOfBoard() === before) toast('It\'s a new day', 15000, { label: 'Open today', onClick: () => openDay() });
}

// ---------- settings ----------

function settingsRow() {
  const cur = settings().dailyTemplate;
  const value = (kind, id) => `${kind}:${id}`;
  const group = (label, list) => (list.length ? h('optgroup', { label }, list.map(([v, l]) => h('option', { value: v }, l))) : null);
  const mine = userTemplates().map((t) => [value('template', t.id), t.name]);
  const boards = api.library().boards.filter((b) => !b.daily && !b.locked).map((b) => [value('board', b.id), b.title || 'Untitled']);
  const sel = h('select', { class: 'ai-select daily-tpl', 'aria-label': 'Daily note template' },
    h('option', { value: '' }, 'Blank page'),
    group('Your templates', mine),
    group('Templates', BUILT_IN.map((t) => [value('built-in', t.id), t.name])),
    group('Boards', boards));
  sel.value = cur && cur.id ? value(cur.kind, cur.id) : '';
  if (sel.selectedIndex < 0) sel.value = '';
  sel.addEventListener('change', () => {
    const i = sel.value.indexOf(':');
    if (i < 0) delete settings().dailyTemplate;
    else settings().dailyTemplate = { kind: sel.value.slice(0, i), id: sel.value.slice(i + 1) };
    api.saveLibrary();
  });
  return h('div', { class: 'set-row daily-set' },
    h('span', { class: 'set-text' }, h('span', { class: 'set-label' }, 'Daily note template'), h('span', { class: 'set-hint' }, 'New daily notes start as a copy of it')), sel);
}

// ---------- setup ----------

export function setup() {
  const calBtn = iconBtn('calendar-days', 'Daily notes calendar', () => openCalendar(calBtn));
  const todayBtn = addSideLink({ id: 'daily-btn', label: 'Today', icon: 'calendar-check', title: `Open today's note (${KEYS})`, order: 10, onclick: () => openDay(), extra: calBtn });
  registerCommand({ id: 'daily.today', label: 'Open today\'s note', icon: 'calendar-check', keys: KEYS, run: () => openDay() });
  registerCommand({ id: 'daily.calendar', label: 'Daily notes calendar', icon: 'calendar-days', run: () => openCalendar(nav && nav.el.isConnected ? nav.el.querySelector('.daily-date') || calBtn : todayBtn) });
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey || e.key.toLowerCase() !== 't' || e.defaultPrevented) return;
    if (document.querySelector('.tpl-backdrop, .pal-backdrop, .recorder')) return;
    e.preventDefault();
    openDay();
  });

  tidyTopHooks.push(({ board }) => (dayOfBoard(board) ? navEl(board, false) : null));
  on('view:rendered', ({ mode, board }) => {
    if (mode === 'space' && dayOfBoard(board)) document.getElementById('view').append(navEl(board, true));
  });
  on('board:opened', (b) => {
    // A restored or copied-in board brings its date along.
    const m = api.library().boards.find((x) => x.id === b.id);
    if (m && !isForeign(b.id) && b.extra && isKey(b.extra.daily) && m.daily !== b.extra.daily) { m.daily = b.extra.daily; api.saveLibrary(); }
    refreshNav();
  });
  on('board:trashed', refreshNav);
  on('library:changed', refreshNav);
  registerSettings({ tab: 'planning', id: 'daily', title: 'Daily notes', order: 20, kw: 'journal today', render: settingsRow });

  lastDay = todayKey();
  setInterval(checkDay, 30000);
  window.addEventListener('focus', checkDay);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkDay(); });
  setTimeout(repair, 3000);
}
