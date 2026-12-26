// Sync in the page: Settings > Account, the cloud in the top bar, and merging
// what other PCs changed. main/features/sync.js talks to the server and asks
// this module to put changes into boards (x:sync:ask), because only the page
// knows what is typed and not saved yet.
//
// The board on screen is redrawn after a merge, so that waits for a pause:
// not while typing, dragging, recording, playing something or with a menu
// open. The caret and the scroll position stay where they were.

import { h, iconBtn } from '../dom.js';
import { icon } from '../icons.js';
import { api, emit, fileMissing, on, registerCommand, registerSettingsTab } from '../api.js';
import { flush, isUnsaved, scheduleSave } from '../store.js';
import { isMenuOpen, toast } from '../ui.js';
import { itemText } from '../model.js';
import { merger } from '../sync-core.js';
import { intoLibrary, libraryBoard } from '../sync-library.js';
import { syncMeta } from './boardlook.js';
import { busy as working } from './lock.js';
import { ago, restoreBoard } from './trash.js';
import { openSettings } from './settings.js';
import { invitesCard } from './share.js';
import { isForeign } from '../shared-boards.js';
import { applyTheme } from './themes.js';

const PAUSE = 1500;

let st = { state: 'off', problems: [] };
export const syncState = () => st;
/** Called when the state changed. */
export const watchers = new Set();
let force = false; // the person asked for the changes now

const $view = () => document.getElementById('view');
const metaOf = (id) => api.library().boards.find((m) => m.id === id) || null;
const nameOf = (id) => { const m = metaOf(id); return (m && m.title) || 'Untitled'; };

/** Calls the main process. Resolves with { ok, value } or { ok: false, code, error }. */
export const call = (name, ...args) => window.cn.invoke(`x:sync:${name}`, ...args)
  .catch((err) => { console.error(err); return { ok: false, code: 'failed', error: 'That didn\'t work. Try again.' }; });

// ---------- is someone in the middle of something ----------

let lastInput = 0;
let pointer = false;
let composing = false;
function watchInput() {
  const typed = (e) => { if (e.target.closest && e.target.closest('#view, #board-title')) lastInput = Date.now(); };
  window.addEventListener('input', typed, true);
  window.addEventListener('keydown', typed, true);
  window.addEventListener('pointerdown', () => { pointer = true; }, true);
  for (const t of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(t, (e) => { if (t !== 'blur' || e.target === window) pointer = false; }, true);
  window.addEventListener('compositionstart', () => { composing = true; }, true);
  window.addEventListener('compositionend', () => { composing = false; }, true);
}

function busy() {
  if (pointer || composing || working()) return true;
  if (force) return false;
  const v = $view();
  if (Date.now() - lastInput < PAUSE || isMenuOpen() || document.querySelector('.menu, .palette, .modal:not(.sh-modal), .lightbox')) return true;
  if (document.body.classList.contains('dw-open') || (document.activeElement && document.activeElement.closest('.dw'))) return true;
  if ([...v.querySelectorAll('audio, video')].some((m) => !m.paused && !m.ended && !m.muted)) return true;
  // A video or web page someone opened would start over. One that opens by itself (data-auto) counts only while it's in use.
  return [...v.querySelectorAll('iframe')].some((f) => !f.dataset.auto || f === document.activeElement);
}

// ---------- staying where you are ----------

const FIELDS = 'textarea, input, [contenteditable="true"]';
const itemEl = (id) => $view().querySelector(`[data-id="${CSS.escape(id)}"]`);

function caretOf() {
  const ae = document.activeElement;
  if (!ae) return null;
  if (ae.id === 'board-title') return { el: () => ae, a: ae.selectionStart, b: ae.selectionEnd };
  const card = ae.closest('#view [data-id]');
  if (!card || !ae.matches(FIELDS)) return null;
  const n = [...card.querySelectorAll(FIELDS)].indexOf(ae);
  const { id } = card.dataset;
  const el = () => { const c = itemEl(id); return c && c.querySelectorAll(FIELDS)[n]; };
  if (!ae.isContentEditable) { let a = null; let b = null; try { a = ae.selectionStart; b = ae.selectionEnd; } catch { /* a date or a checkbox */ } return { el, a, b }; }
  const sel = getSelection();
  if (!sel.rangeCount || !ae.contains(sel.anchorNode) || !ae.contains(sel.focusNode)) return { el, a: null, b: null };
  const at = (node, off) => { const r = document.createRange(); r.selectNodeContents(ae); r.setEnd(node, off); return r.toString().length; };
  return { el, a: at(sel.anchorNode, sel.anchorOffset), b: at(sel.focusNode, sel.focusOffset) };
}

function putCaret(c) {
  const el = c && c.el();
  if (!el) return;
  el.focus({ preventScroll: true });
  if (c.a == null) return;
  if (!el.isContentEditable) { try { el.setSelectionRange(Math.min(c.a, el.value.length), Math.min(c.b, el.value.length)); } catch { /* no text in it */ } return; }
  const find = (n) => {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let last = null;
    for (let t = w.nextNode(); t; t = w.nextNode()) { if (n <= t.length) return [t, n]; n -= t.length; last = t; }
    return last ? [last, last.length] : [el, 0];
  };
  getSelection().setBaseAndExtent(...find(c.a), ...find(c.b));
}

/** Runs fn, which redraws the board, and puts the caret and the page back. */
function stay(fn) {
  const caret = caretOf();
  const page = $view().querySelector('.tidy-scroll');
  let mark = null;
  if (page) {
    const top = page.getBoundingClientRect().top;
    const rows = [...page.querySelectorAll('[data-id]')].filter((el) => el.getBoundingClientRect().bottom > top);
    mark = { top: page.scrollTop, rows: rows.slice(0, 30).map((el) => [el.dataset.id, el.getBoundingClientRect().top]) };
  }
  fn();
  const back = () => {
    const now = $view().querySelector('.tidy-scroll');
    if (!mark || !now) return;
    if (!now.scrollTop) now.scrollTop = mark.top;
    // What was at the top may have moved, when something above it changed.
    for (const [id, y] of mark.rows) { const el = itemEl(id); if (el) { now.scrollTop += el.getBoundingClientRect().top - y; return; } }
  };
  back();
  putCaret(caret);
  requestAnimationFrame(back);
}

// ---------- what the main process asks for ----------

const live = (id) => { const b = api.board(); return b && b.id === id ? b : null; };

function addToLibrary(b, meta = {}) {
  const lib = api.library();
  if (!metaOf(b.id)) {
    const place = lib.elsewhere && Object.hasOwn(lib.elsewhere, b.id) ? lib.elsewhere[b.id] : {}; // where it is on the other PCs
    lib.boards.unshift({ ...place, ...meta, id: b.id, title: b.title, updatedAt: b.updatedAt, mode: b.mode });
    if (lib.elsewhere) delete lib.elsewhere[b.id];
  }
  const m = metaOf(b.id);
  if (!isForeign(b.id) && b.extra && /^\d{4}-\d\d-\d\d$/.test(b.extra.daily)) m.daily = b.extra.daily;
  syncMeta(b);
}

async function applyLive(b, work) {
  if (busy()) return 'busy';
  const m = merger(work, b);
  if (m) {
    stay(() => api.mergeContent(m, work.mark));
    syncMeta(b);
  }
  await flush();
  return isUnsaved(b.id) ? 'busy' : 'ok';
}

/** Folders, stickers, templates and settings, which sync as a board of their own (sync-library.js). */
async function applyLibrary(work) {
  const renaming = document.activeElement && document.activeElement.closest('.side-rename');
  if (pointer || composing || renaming || (!force && (isMenuOpen() || document.querySelector('.modal')))) return 'busy';
  const lib = api.library();
  const now = libraryBoard(lib, work.id);
  const m = merger(work, now);
  if (!m) return 'ok';
  const look = () => JSON.stringify([lib.theme, lib.palettes]);
  const page = () => { const s = lib.settings || {}; return JSON.stringify([s.background, s.pageWidth, s.ruler, s.spaceMinimap]); };
  const was = [look(), page()];
  const unused = intoLibrary(lib, m(now));
  lib.sync = work.mark;
  if (look() !== was[0]) applyTheme();
  api.refreshSidebar();
  await api.saveLibrary();
  emit('library:changed', lib);
  if (page() !== was[1]) redrawSoon();
  if (unused.length) { await flush(); await window.cn.invoke('x:templates:delete-media', unused); } // only what no board uses
  return 'ok';
}

let redraw = null;
/** Draws the open board again, in the next pause. */
function redrawSoon() {
  clearTimeout(redraw);
  redraw = setTimeout(() => { if (busy()) redrawSoon(); else if (api.board()) stay(() => api.rerender()); }, 700);
}

/** A picture or recording from another PC is here now. */
function fileArrived(name) {
  const b = api.board();
  const s = api.library().settings || {};
  if (b && JSON.stringify([b.items, b.extra, s.background]).includes(`"${name}"`)) redrawSoon();
}

async function apply(work) {
  if (work.id === `library-${st.account}`) return applyLibrary(work);
  if (live(work.id)) return applyLive(live(work.id), work);
  await flush();
  const b = await window.cn.loadBoard(work.id);
  if (live(work.id)) return applyLive(live(work.id), work); // opened in the meantime
  if (!b || b.locked || !Array.isArray(b.items)) return 'gone';
  addToLibrary(b);
  const m = merger(work, b);
  if (m) {
    const next = m(b);
    Object.assign(b, { title: next.title, createdAt: next.createdAt, items: next.items, sync: work.mark });
    if (next.extra) b.extra = next.extra; else delete b.extra;
    scheduleSave(b);
    await flush();
    if (isUnsaved(b.id)) return 'busy';
    syncMeta(b);
    api.refreshSidebar();
    emit('library:changed', api.library());
  }
  const now = live(work.id); // opened while it was written, from a copy read before that
  return now && now !== b && (now.sync || '') !== work.mark ? applyLive(now, work) : 'ok';
}

/** What the main process may ask for, by name. Features can add to it. */
export const answers = {
  apply,
  async create({ board: b, shared }) {
    if (metaOf(b.id) && await window.cn.loadBoard(b.id)) return false;
    await window.cn.saveBoard(b);
    addToLibrary(b, shared ? { shared } : {});
    await api.saveLibrary();
    api.refreshSidebar();
    emit('library:changed', api.library());
    return true;
  },
  async trash({ id, why }) {
    if (!metaOf(id)) return window.cn.invoke('x:trash:move', id, {});
    if (live(id) && busy()) return false;
    await api.deleteBoard(id, { elsewhere: true, why });
    return !metaOf(id);
  },
  restore: (id) => restoreBoard(id, { same: true }),
};

// One at a time: two of these at once could both redraw the same board.
let queue = Promise.resolve();
function answer(n, kind, data) {
  queue = queue.then(async () => {
    let r = null;
    try { r = Object.hasOwn(answers, kind) ? await answers[kind](data) : null; } catch (err) { console.error('Sync', kind, err); }
    window.cn.invoke('x:sync:answer', n, r);
  });
}

// ---------- the cloud in the top bar ----------

const when = (t) => (t ? ago(t) : 'not yet');
const LOOK = {
  idle: { ic: 'cloud', text: () => `Synced ${when(st.at)}` },
  syncing: { ic: 'cloud-upload', text: () => 'Syncing' },
  waiting: { ic: 'cloud-download', text: () => 'Changes from another PC are waiting. Click to show them.' },
  offline: { ic: 'cloud-off', text: () => 'Offline. Your changes are saved on this PC and sync when the server can be reached.' },
  error: { ic: 'cloud-alert', text: () => 'Syncing didn\'t work. It tries again on its own.' },
  setup: { ic: 'cloud-alert', text: () => 'Sync isn\'t on yet. Click to finish.' },
  'signed-out': { ic: 'cloud-alert', text: () => 'You\'re signed out, so nothing syncs. Click to sign in.' },
};

const count = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
const size = (n) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1).replace('.0', '')} GB` : n >= 1024 ** 2 ? `${Math.round(n / 1024 ** 2)} MB` : `${Math.ceil(n / 1024)} KB`);
const moving = (up, down) => (up && down ? `Sending ${count(up, 'file')}, getting ${down}` : up ? `Sending ${count(up, 'file')}` : `Getting ${count(down, 'file')}`);
let fileMax = 100 * 1024 ** 2; // the biggest file the server takes, until it says so itself
const FILE_WHY = {
  'file-too-big': (n) => `${count(n, 'file')} over ${size(fileMax)}, so ${n === 1 ? 'it stays' : 'they stay'} on this PC`,
  'owner-full': (n) => `The owner of a shared board has no space left for files, so ${count(n, 'file')} ${n === 1 ? 'stays' : 'stay'} on this PC`,
  'files-full': (n) => `Your space for files is full, so ${count(n, 'file')} ${n === 1 ? 'stays' : 'stay'} on this PC`,
  'disk-full': (n) => `This PC's disk is almost full, so ${count(n, 'file')} ${n === 1 ? 'wasn\'t' : 'weren\'t'} fetched`,
};
/** What's going on with media files: how many are on their way, and what went wrong, as text. */
function files() {
  const f = st.files;
  if (!f) return { up: 0, down: 0, trouble: [] };
  const trouble = Object.entries(f.problems).map(([code, n]) => (Object.hasOwn(FILE_WHY, code) ? FILE_WHY[code](n) : `${count(n, 'file')} couldn't be synced. It tries again on its own.`));
  if (f.error === 'files-off' || f.error === 'storage-down') trouble.push('The server can\'t take files right now, so they wait on this PC');
  return { up: f.up, down: f.down, trouble };
}

let btn = null;
function paintButton() {
  const look = LOOK[st.state];
  btn.hidden = !look;
  if (!look) return;
  const { up, down, trouble } = files();
  let { ic } = look;
  let text = look.text();
  if (st.state === 'idle') {
    if (st.problems.length) { ic = 'cloud-alert'; text = 'Some notes aren\'t synced. Click to see which.'; }
    else if (up || down) { ic = up ? 'cloud-upload' : 'cloud-download'; text = moving(up, down); }
    else if (trouble.length) { ic = 'cloud-alert'; text = 'Some files aren\'t synced. Click to see why.'; }
  }
  btn.replaceChildren(icon(ic, 16));
  btn.title = text;
  btn.setAttribute('aria-label', text);
  btn.dataset.state = st.state;
}
async function showNow() {
  force = true;
  try { await call('now'); } finally { force = false; }
}

/** Keeps who has which board in the library (shared-boards.js). */
function noteShares() {
  if (!st.shares) return; // the server hasn't said yet
  const changed = [];
  for (const m of api.library().boards) {
    const now = Object.hasOwn(st.shares, m.id) ? st.shares[m.id] : null;
    // A board of someone else that isn't in the list goes to the trash (main/sync/engine.js). Until then it's still theirs.
    if (JSON.stringify(m.shared || null) === JSON.stringify(now) || (!now && isForeign(m.id))) continue;
    if (now) m.shared = now; else delete m.shared;
    changed.push(m.id);
  }
  if (!changed.length) return;
  api.saveLibrary();
  changed.forEach((id) => api.accessChanged(id));
  emit('sharing:changed');
}

export function setState(v) {
  st = v;
  noteShares();
  fileMissing.synced = v.state !== 'off';
  paintButton();
  watchers.forEach((fn) => fn());
}

// ---------- Settings > Account ----------

const card = (title, hint, ...kids) => h('section', { class: 'ai-card st-card' },
  h('div', { class: 'st-head' }, h('h2', {}, title), hint ? h('p', { class: 'ai-hint' }, hint) : null), kids);
const WAIT = (s) => (s > 5400 ? `${Math.ceil(s / 3600)} hours` : s > 90 ? `${Math.ceil(s / 60)} minutes` : `${s} seconds`);
export const problem = (r) => (r.code === 'offline' ? 'The server can\'t be reached. Check your internet connection.'
  : r.code === 'not-found' ? 'The sync server doesn\'t have this yet. It needs an update first.'
  : r.code === 'slow-down' ? `Too many tries. Wait ${r.retryAfter ? WAIT(r.retryAfter) : 'a moment'}.` : r.error);

function signInCard(done) {
  const err = h('p', { class: 'sy-err', role: 'alert' });
  const field = (label, attrs, hint) => {
    const input = h('input', { class: 'pop-input', spellcheck: 'false', ...attrs });
    return { input, el: h('label', { class: 'ai-field sy-field' }, h('div', { class: 'ai-field-label' }, label), input, hint ? h('p', { class: 'ai-hint' }, hint) : null) };
  };
  const mail = field('Email', { type: 'email', autocomplete: 'email', maxlength: '200', value: st.email || '' });
  const code = field('Code', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '7', class: 'pop-input sy-code' });
  const pc = field('Name of this PC', { type: 'text', maxlength: '80', value: (st.device && st.device.name) || st.pc || '' }, 'So you know which one it is in the list of your PCs.');
  const note = h('p', { class: 'ai-hint sy-note' });
  const go = h('button', { class: 'ai-btn', type: 'submit' }, 'Continue');
  const other = h('button', {
    class: 'ai-link', type: 'button',
    onclick: () => {
      if (at === 2) { step(1); return; }
      if (!mail.input.value.trim()) { err.textContent = 'Type your email first.'; mail.input.focus(); return; }
      note.textContent = '';
      step(2);
    },
  }, 'I have a code');
  let at = 1;
  function step(n) {
    at = n;
    err.textContent = '';
    mail.input.disabled = n === 2;
    code.el.hidden = pc.el.hidden = n !== 2;
    note.hidden = n !== 2 || !note.textContent;
    other.textContent = n === 2 ? 'Use another email' : 'I have a code';
    go.textContent = n === 2 ? 'Sign in' : 'Continue';
    (n === 2 ? code : mail).input.focus();
  }
  const form = h('form', {
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      if (go.disabled) return;
      err.textContent = '';
      go.disabled = true;
      const r = at === 1 ? await call('code', mail.input.value) : await call('sign-in', mail.input.value, code.input.value, pc.input.value);
      go.disabled = false;
      if (at === 1 && (r.ok || r.code === 'mail-off')) {
        note.textContent = r.ok ? `If there is an account for ${mail.input.value.trim()}, a code is on its way. It works for a few minutes.`
          : 'The server can\'t send emails yet. Get a code from whoever runs it, and type it here.';
        step(2);
      } else if (r.ok) { setState(r.value); done(); } else { err.textContent = problem(r); (at === 1 ? mail : code).input.select(); }
    },
  }, mail.el, note, code.el, pc.el, err, h('div', { class: 'sy-actions' }, go, other));
  setTimeout(() => step(1));
  return card(st.state === 'signed-out' ? 'Sign in again' : 'Sign in', st.state === 'signed-out'
    ? 'This PC was signed out. Your boards are still here, and syncing goes on where it stopped.'
    : 'Sign in with the same email on each PC, and your boards are on all of them. They\'re also saved on every PC, so you can work offline.', form);
}

function startCard(done) {
  const err = h('p', { class: 'sy-err', role: 'alert' });
  const start = (move) => async () => {
    btns.forEach((b) => { b.disabled = true; });
    err.textContent = '';
    if (move) yes.textContent = 'Moving…';
    await flush();
    const r = await call('start', move);
    if (r.ok && r.value.restarting) { document.body.append(h('div', { class: 'sy-cover', role: 'status' }, 'Restarting CanvasNotes…')); return; }
    btns.forEach((b) => { b.disabled = false; });
    if (move) yes.textContent = 'Move and start syncing';
    if (r.ok) { setState(r.value); done(); } else err.textContent = problem(r);
  };
  const yes = h('button', { class: 'ai-btn', onclick: start(true) }, 'Move and start syncing');
  const no = h('button', { class: 'btn', onclick: start(false) }, `Keep it in ${st.cloud}`);
  const btns = [yes, no];
  return card(`Your library is in ${st.cloud}`, `${st.cloud} and CanvasNotes would both sync the same files, and one could put an old copy over a new one. Moving the library avoids that. CanvasNotes restarts once.`,
    h('dl', { class: 'sy-paths' }, h('dt', {}, 'Now'), h('dd', {}, st.lib), h('dt', {}, 'New'), h('dd', {}, st.to)),
    h('p', { class: 'ai-hint' }, 'The old folder stays as it is, as a copy. Your boards are also backed up before the first sync.'),
    err, h('div', { class: 'sy-actions' }, yes, no));
}

const WHY = {
  'locked-elsewhere': 'Has a password on another PC, so this copy no longer syncs',
  'item-too-big': 'One block is over 8 MB, so that block isn\'t synced',
  'too-big': 'Too big to sync',
  'board-full': 'The board is too big to sync all of it',
  'account-full': 'Your space on the server is full',
  'too-many-boards': 'You have as many boards on the server as it takes',
  'bad-input': 'Something on it can\'t be synced',
};

function statusCard() {
  const look = h('div', { class: 'sy-status' });
  const list = h('div');
  const media = h('div');
  let used = '';
  const ask = () => call('storage').then((r) => { if (r.ok && Number.isFinite(r.value.used)) { used = `${size(r.value.used)} of ${size(r.value.max)} for files used`; if (r.value.maxFile > 0) fileMax = r.value.maxFile; for (const el of document.querySelectorAll('.sy-max')) el.textContent = size(fileMax); paint(); } });
  const sync = h('button', { class: 'btn', onclick: async () => { sync.disabled = true; await showNow(); sync.disabled = false; ask(); } }, 'Sync now');
  const paint = () => {
    const l = LOOK[st.state] || LOOK.idle;
    const text = st.state === 'waiting' ? 'Changes from another PC are waiting for a pause in your work' : l.text();
    look.replaceChildren(icon(l.ic, 20), h('div', { class: 'set-text' }, h('span', { class: 'set-label' }, text), h('span', { class: 'set-hint' }, st.email)), sync);
    sync.textContent = st.state === 'waiting' ? 'Show them now' : 'Sync now';
    const f = files();
    const note = f.up || f.down ? moving(f.up, f.down) : used;
    media.replaceChildren(
      ...(note ? [h('div', { class: 'set-row dim sy-pc' }, icon(f.up || f.down ? 'refresh-cw' : 'image', 18), h('span', { class: 'set-text' }, h('span', { class: 'set-label' }, note)))] : []),
      ...f.trouble.map((t) => h('div', { class: 'set-row dim sy-pc' }, icon('triangle-alert', 18), h('span', { class: 'set-text' }, h('span', { class: 'set-label' }, t)))));
    list.replaceChildren(...st.problems.filter((p) => metaOf(p.id)).map((p) => h('button', { class: 'st-hit', onclick: () => api.openBoard(p.id) },
      icon('triangle-alert', 16), h('span', { class: 'set-text' }, h('span', { class: 'set-label' }, nameOf(p.id)), h('span', { class: 'set-hint' }, WHY[p.code] || 'Not synced')), icon('chevron-right', 15))));
  };
  paint();
  ask();
  return { el: card('Sync', null, look, media, list), paint };
}

function pcsCard() {
  const list = h('div', {}, h('p', { class: 'ai-hint' }, 'Loading…'));
  async function paint() {
    const r = await call('devices');
    if (!r.ok) { list.replaceChildren(h('p', { class: 'ai-hint' }, problem(r))); return; }
    list.replaceChildren(...r.value.map((d) => h('div', { class: 'set-row dim sy-pc' }, icon('monitor', 18),
      h('span', { class: 'set-text' }, h('span', { class: 'set-label' }, d.name), h('span', { class: 'set-hint' }, d.current ? 'This PC' : `Last here ${ago(Date.parse(d.lastSeenAt))}`)),
      d.current ? null : h('button', {
        class: 'ai-link danger',
        onclick: async () => {
          if (!window.confirm(`Sign out ${d.name}?\n\nIt stops syncing. The boards on it stay there.`)) return;
          const x = await call('device-remove', d.id);
          if (!x.ok) toast(problem(x));
          paint();
        },
      }, 'Sign out'))));
  }
  paint();
  return card('Your PCs', null, list);
}

/** What a conflict kept, as text. */
function kept(v) {
  if (v == null) return '(empty)';
  if (typeof v !== 'object') return String(v);
  if (typeof v.type === 'string') return itemText(v);
  const texts = [];
  JSON.stringify(v, (k, x) => { if (typeof x === 'string' && k !== 'id' && x.trim()) texts.push(x); return x; });
  return texts.join(' · ') || JSON.stringify(v);
}

function conflictsCard() {
  const list = h('div', {}, h('p', { class: 'ai-hint' }, 'Loading…'));
  const clear = h('button', {
    class: 'ai-link', hidden: true,
    onclick: async () => {
      if (!window.confirm('Clear this list?\n\nThe texts in it are deleted from the server. Your boards don\'t change.')) return;
      const r = await call('conflicts-clear');
      if (!r.ok) toast(problem(r));
      paint();
    },
  }, 'Clear the list');
  async function paint() {
    const r = await call('conflicts');
    clear.hidden = !r.ok || !r.value.length;
    if (!r.ok) { list.replaceChildren(h('p', { class: 'ai-hint' }, problem(r))); return; }
    if (!r.value.length) { list.replaceChildren(h('p', { class: 'ai-hint' }, 'Nothing here.')); return; }
    list.replaceChildren(...r.value.slice(0, 30).map((c) => {
      const text = kept(c.value);
      return h('div', { class: 'sy-lost' },
        h('div', { class: 'set-hint' }, `${nameOf(c.board)} · ${ago(Date.parse(c.at))}`),
        h('div', { class: 'sy-text', dir: 'auto' }, text.length > 400 ? `${text.slice(0, 400)}…` : text),
        h('div', { class: 'sy-row' },
          h('button', { class: 'ai-link', onclick: async () => { await navigator.clipboard.writeText(text); toast('Copied', 1500); } }, 'Copy'),
          metaOf(c.board) ? h('button', { class: 'ai-link', onclick: () => api.openBoard(c.board, c.item ? { reveal: c.item } : {}) }, 'Open board') : null));
    }));
  }
  paint();
  return card('Changed on two PCs', 'When two PCs change the same text, the later one stays. What it replaced is kept here for 90 days.', list, clear);
}

function aboutCard(done) {
  const out = h('button', {
    class: 'btn', onclick: async () => {
      if (!window.confirm('Sign out on this PC?\n\nSyncing stops. Your boards stay on this PC and on the server.')) return;
      out.disabled = true;
      await flush();
      const r = await call('sign-out');
      out.disabled = false;
      if (r.ok) { setState((await call('state')).value); done(); } else toast(problem(r));
    },
  }, 'Sign out');
  return card('Good to know', null,
    h('ul', { class: 'sy-list' },
      h('li', {}, 'Boards sync, with their images, recordings and other files up to ', h('span', { class: 'sy-max' }, size(fileMax)), ' each. So do folders, stickers, templates, the theme and most settings.'),
      h('li', {}, 'The microphone, reminders and AI settings are each PC\'s own.'),
      h('li', {}, 'Boards with a password don\'t sync. If you add one to a board that did, it\'s deleted from the server, but your other PCs keep the copy they have.'),
      h('li', {}, 'People you share a board with see everything on it, and its files count toward the space of its owner.'),
      h('li', {}, 'AI keys and request tokens never leave this PC.')),
    h('div', { class: 'sy-actions' }, out, st.backup ? h('button', { class: 'ai-link', onclick: () => call('show-backup') }, 'Open the backup from before syncing') : null));
}

/** A copy of what the server has, and deleting the account. */
function dataCard(done) {
  const box = h('div');
  const err = h('p', { class: 'sy-err', role: 'alert' });
  const save = h('button', {
    class: 'btn', onclick: async () => {
      err.textContent = '';
      save.disabled = true;
      save.textContent = 'Saving…';
      const r = await call('export');
      save.disabled = false;
      save.textContent = 'Save a copy';
      if (!r.ok) err.textContent = problem(r); else if (!r.value.canceled) toast('Saved', 2000);
    },
  }, 'Save a copy');
  const row = (label, hint, ...btns) => h('div', { class: 'set-row dim sy-pc' }, h('span', { class: 'set-text' }, h('span', { class: 'set-label' }, label), h('span', { class: 'set-hint' }, hint)), btns);

  function start() {
    err.textContent = '';
    box.replaceChildren(
      row('What the server has', 'Your boards, your PCs and the list of your files, as one JSON file. The files themselves are in your library folder.', save),
      row('Delete account', 'Deletes your boards and files from the server and signs out all your PCs.', h('button', { class: 'ai-link danger', onclick: ask }, 'Delete account')), err);
  }
  function ask() {
    err.textContent = '';
    const send = h('button', {
      class: 'btn', onclick: async () => {
        err.textContent = '';
        send.disabled = true;
        const r = await call('delete-code');
        send.disabled = false;
        if (r.ok || (r.code === 'slow-down' && r.retryAfter <= 60)) confirm(); else err.textContent = problem(r);
      },
    }, 'Email me a code');
    box.replaceChildren(
      h('p', { class: 'set-label' }, 'Delete your account?'),
      h('ul', { class: 'sy-list' },
        h('li', {}, 'Your boards, files and settings are deleted from the server, also for people you share them with. This can\'t be undone.'),
        h('li', {}, 'What\'s on this PC and your other PCs stays there, and no longer syncs.'),
        h('li', {}, 'Backups of the server are kept for 14 days, so it takes that long until every copy is gone.'),
        h('li', {}, 'To come back, you need a new invitation.')),
      err, h('div', { class: 'sy-actions' }, send, h('button', { class: 'ai-link', onclick: start }, 'Cancel')));
    send.focus();
  }
  function confirm() {
    const code = h('input', { class: 'pop-input sy-code', type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '7', spellcheck: 'false', 'aria-label': 'Code' });
    const go = h('button', { class: 'btn sy-danger', type: 'submit' }, 'Delete account');
    box.replaceChildren(h('form', {
      novalidate: true,
      onsubmit: async (e) => {
        e.preventDefault();
        if (go.disabled) return;
        err.textContent = '';
        go.disabled = true;
        const r = await call('delete-account', code.value);
        go.disabled = false;
        if (r.ok) { setState(r.value); done(); toast('Your account is deleted. Your boards are still on this PC.', 6000); } else { err.textContent = problem(r); code.select(); }
      },
    }, h('p', { class: 'ai-hint' }, `A code was sent to ${st.email}. Type it here to delete the account.`), h('label', { class: 'ai-field sy-field' }, h('div', { class: 'ai-field-label' }, 'Code'), code),
    err, h('div', { class: 'sy-actions' }, go, h('button', { class: 'ai-link', type: 'button', onclick: start }, 'Cancel'))));
    code.focus();
  }
  start();
  return card('Your data', null, box);
}

function mount(body) {
  let paint = null;
  let shown = '';
  let asked = '';
  const inv = () => JSON.stringify((st.invites || []).map((i) => i.id));
  const kind = () => (st.state === 'off' || st.state === 'signed-out' || st.state === 'setup' ? st.state : 'on');
  function draw() {
    shown = kind();
    asked = inv();
    paint = null;
    if (shown === 'off' || shown === 'signed-out') { body.replaceChildren(signInCard(draw)); if (shown === 'signed-out') body.append(aboutCard(draw)); return; }
    if (shown === 'setup') { body.replaceChildren(startCard(draw), aboutCard(draw)); return; }
    const s = statusCard();
    paint = s.paint;
    body.replaceChildren(...((st.invites || []).length ? [invitesCard(draw)] : []), s.el, pcsCard(), conflictsCard(), dataCard(draw), aboutCard(draw));
  }
  const watch = () => { if (kind() !== shown || (shown === 'on' && inv() !== asked)) draw(); else if (paint) paint(); };
  watchers.add(watch);
  const tick = setInterval(() => { if (paint) paint(); }, 20_000); // "2 min ago"
  draw();
  return () => { watchers.delete(watch); clearInterval(tick); };
}

export async function setup() {
  btn = iconBtn('cloud', 'Sync', () => { if (st.state === 'waiting') showNow(); else openSettings('account'); }, 'sy-btn');
  btn.hidden = true;
  document.getElementById('topbar-tools').before(btn);
  btn.addEventListener('pointerenter', paintButton); // the time in its title
  watchInput();
  window.cn.on('x:sync:state', setState);
  window.cn.on('x:sync:ask', answer);
  window.cn.on('x:sync:file', fileArrived);
  registerSettingsTab('account', {
    mount,
    find: () => [
      { label: 'Sync', hint: 'The same boards on all your PCs', kw: 'account sign in login log out cloud server devices offline backup onedrive files images space' },
      { label: 'Your PCs', hint: 'Where you\'re signed in', kw: 'devices computers sign out' },
      { label: 'Your data', hint: 'Save a copy of what the server has, or delete your account', kw: 'export download json delete account remove privacy gdpr' },
      { label: 'Changed on two PCs', hint: 'Texts another PC changed at the same time', kw: 'conflicts lost' },
    ],
  });
  registerCommand({ id: 'sync.now', label: 'Sync now', icon: 'refresh-cw', run: () => { if (st.state === 'off') openSettings('account'); else showNow(); } });
  const moved = () => { if (st.state !== 'off') window.cn.invoke('x:sync:moved'); };
  on('board:trashed', moved);
  on('board:restored', moved);
  // Changes can come in once a board is open.
  const off = on('board:opened', () => { off(); window.cn.invoke('x:sync:ready').then(setState); });
  const offLocked = on('board:locked', () => { offLocked(); window.cn.invoke('x:sync:ready').then(setState); });
}
