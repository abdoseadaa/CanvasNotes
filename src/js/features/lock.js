// Boards with a password: the password screen, the dialogs, the sidebar menu
// entries, and locking after a while without use.
//
// Everything that matters happens in the main process (main/board-store.js):
// passwords only pass through here, and the notes of a locked board never
// reach the page. An unlocked board carries a pass in board.locked, which its
// saves must bring back. Library entries have locked: true for the sidebar.

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, settings, registerBoardMenu, registerCommand, registerSettings } from '../api.js';
import { closeMenu, toast } from '../ui.js';
import { flush, isUnsaved, scheduleSave } from '../store.js';
import { aiBusy } from '../ai-core.js';
import { isForeign, sharedOf } from '../shared-boards.js';

const DEFAULT_MIN = 15;
const MIN_LEN = 6;
const PING_MS = 15000;

const unlocked = new Set();
const busyChecks = [() => !!document.querySelector('.recorder'), () => aiBusy() > 0];

/** fn() => true while boards must stay unlocked, e.g. during a recording. */
export function keepUnlockedWhile(fn) { busyChecks.push(fn); }
/** Something is recording or an AI answer is on its way. */
export const busy = () => busyChecks.some((fn) => { try { return fn(); } catch { return false; } });

const metaOf = (id) => api.library().boards.find((b) => b.id === id) || null;
const nameOf = (meta) => meta.title || 'Untitled';

function setLocked(id, locked) {
  const meta = metaOf(id);
  if (meta) { if (locked) meta.locked = true; else delete meta.locked; }
  api.saveLibrary();
  api.refreshSidebar();
}

async function call(channel, req) {
  try { return (await window.cn.invoke(channel, req)) || { ok: false, error: 'That didn\'t work. Try again.' }; } catch { return { ok: false, error: 'That didn\'t work. Try again.' }; }
}

// ---------- fields ----------

const passField = (label, isNew) => h('input', {
  class: 'pop-input', type: 'password', maxlength: '1000', autocomplete: isNew ? 'new-password' : 'off', 'aria-label': label, placeholder: label,
});

/** Shows an answer's error and keeps the button off while there's a wait. */
function showError(err, btn, r) {
  const until = Date.now() + (r.wait || 0) * 1000;
  btn.disabled = !!r.wait;
  const paint = () => {
    if (!err.isConnected) return;
    const left = Math.ceil((until - Date.now()) / 1000);
    err.textContent = left > 0 ? `${r.error} Try again in ${left} second${left === 1 ? '' : 's'}.` : r.error;
    if (left > 0) setTimeout(paint, 250); else btn.disabled = false;
  };
  paint();
}

// ---------- password screen ----------

/** What the board area shows for a locked board. open() loads the board again. */
export function lockScreen(board, open) {
  const input = passField('Password');
  const err = h('div', { class: 'pop-err', role: 'alert' });
  const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Unlock');
  let working = false;
  const submit = async (e) => {
    e.preventDefault();
    if (working || btn.disabled) return;
    if (!input.value) { err.textContent = 'Type the password.'; return; }
    working = true;
    btn.disabled = true;
    btn.textContent = 'Unlocking…';
    err.textContent = '';
    const r = await call('x:lock:unlock', { id: board.id, password: input.value });
    input.value = '';
    working = false;
    btn.disabled = false;
    btn.textContent = 'Unlock';
    if (r.ok) {
      unlocked.add(board.id);
      if (form.isConnected) open();
    } else {
      showError(err, btn, r);
      input.focus();
    }
  };
  const form = h('form', { class: 'lock-card', onsubmit: submit },
    h('div', { class: 'lock-mark' }, icon('lock', 22)),
    h('h1', { class: 'lock-title' }, 'This board is locked'),
    h('p', { class: 'lock-sub' }, 'Type its password to see the notes.'),
    h('div', { class: 'pop-row' }, input, btn),
    err);
  return h('div', { class: 'lock-screen' }, form);
}

// ---------- dialogs ----------

let modal = null;

function closeModal() {
  if (!modal) return;
  modal.el.remove();
  document.getElementById('app').removeAttribute('inert');
  if (modal.focus && modal.focus.isConnected) modal.focus.focus({ preventScroll: true });
  modal = null;
}

/** run() => an answer; ok closes the dialog. check() => what's missing, or ''. */
function openModal({ title, body, fields, button, danger, check, run }) {
  closeMenu();
  closeModal();
  const err = h('div', { class: 'pop-err', role: 'alert' });
  const btn = h('button', { class: `btn primary${danger ? ' danger' : ''}`, type: 'submit' }, button);
  let working = false;
  const cancel = () => { if (!working) closeModal(); };
  const form = h('form', {
    class: 'lock-dialog',
    onsubmit: async (e) => {
      e.preventDefault();
      if (working || btn.disabled) return;
      const missing = check();
      if (missing) { err.textContent = missing; return; }
      working = true;
      btn.disabled = true;
      err.textContent = '';
      const r = await run();
      working = false;
      btn.disabled = false;
      if (r.ok) { closeModal(); return; }
      showError(err, btn, r);
      const first = form.querySelector('input[type="password"]');
      if (first) { first.focus(); first.select(); }
    },
  },
  h('div', { class: 'lock-dialog-title' }, title), body, h('div', { class: 'lock-fields' }, fields), err,
  h('div', { class: 'lock-dialog-foot' }, h('button', { class: 'btn', type: 'button', onclick: cancel }, 'Cancel'), btn));
  const el = h('div', { class: 'lock-backdrop modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, form);
  el.addEventListener('keydown', (e) => {
    e.stopPropagation(); // the board behind has its own shortcuts
    if (e.key === 'Escape') { e.preventDefault(); cancel(); }
  });
  const focus = document.activeElement;
  document.getElementById('app').setAttribute('inert', '');
  document.body.append(el);
  modal = { el, focus };
  form.querySelector('input').focus();
}

const para = (...kids) => h('p', { class: 'lock-note' }, ...kids);

/** Two fields for a new password. */
function newPassword() {
  const a = passField('New password', true);
  const b = passField('Same password again', true);
  return {
    fields: [a, b],
    value: () => a.value,
    check: () => (a.value.length < MIN_LEN ? `Use at least ${MIN_LEN} characters.` : a.value !== b.value ? 'The two passwords aren\'t the same.' : ''),
  };
}

const FORGET = 'I understand that if I forget this password, these notes are gone for good';
function confirmForget() {
  const box = h('input', { type: 'checkbox' });
  return { box, el: h('label', { class: 'lock-check' }, box, h('span', {}, FORGET)), check: () => (box.checked ? '' : 'Tick the box to confirm.') };
}

/** Everything typed so far has to be in the file before its password changes. */
async function saved(id) {
  await flush();
  return isUnsaved(id) ? { ok: false, error: 'The board couldn\'t be saved first, so nothing was changed.' } : null;
}

/** The open copy must save with the new pass, or without one. */
function applyPass(id, pass) {
  const b = api.board();
  if (!b || b.id !== id) return;
  if (pass) b.locked = pass; else delete b.locked;
  scheduleSave(b); // anything that changed meanwhile
}

function setDialog(meta) {
  const { id } = meta;
  const pw = newPassword();
  const sure = confirmForget();
  openModal({
    title: `Lock "${nameOf(meta)}"`,
    button: 'Lock board',
    body: h('div', {},
      para('The notes on this board are encrypted. The title and icon stay readable, and so do its images, recordings and other files.'),
      sharedOf(id) ? para(h('b', {}, 'Sharing ends: '), 'the board is deleted from the server, people you share it with lose it, and its web link stops working.') : null,
      para('Earlier versions of this board are deleted. Copies made elsewhere, such as backups, your other PCs or OneDrive\'s own version history, aren\'t changed.')),
    fields: [...pw.fields, sure.el],
    check: () => pw.check() || sure.check(),
    run: async () => {
      const r = (await saved(id)) || await call('x:lock:set', { id, password: pw.value() });
      if (!r.ok) return r;
      unlocked.add(id);
      applyPass(id, r.pass);
      setLocked(id, true);
      if (r.clean === false) toast('Some earlier versions couldn\'t be deleted yet. They are deleted the next time CanvasNotes starts.', 9000);
      else toast('Password set. The board stays open until you lock it.', 9000, { label: 'Lock now', onClick: () => lockNow([id]) });
      return r;
    },
  });
}

function changeDialog(meta) {
  const { id } = meta;
  const old = passField('Current password');
  const pw = newPassword();
  const sure = confirmForget();
  openModal({
    title: `Change the password of "${nameOf(meta)}"`,
    button: 'Change password',
    body: para('Its version history is encrypted again with the new password.'),
    fields: [old, ...pw.fields, sure.el],
    check: () => (old.value ? pw.check() || sure.check() : 'Type the current password.'),
    run: async () => {
      const r = (await saved(id)) || await call('x:lock:change', { id, password: old.value, next: pw.value() });
      if (r.ok) { if (r.pass) applyPass(id, r.pass); toast('Password changed'); }
      return r;
    },
  });
}

function removeDialog(meta) {
  const { id } = meta;
  const old = passField('Current password');
  openModal({
    title: `Remove the password of "${nameOf(meta)}"`,
    button: 'Remove password',
    body: para('The board and its version history are saved as readable files again.'),
    fields: [old],
    check: () => (old.value ? '' : 'Type the current password.'),
    run: async () => {
      const r = (await saved(id)) || await call('x:lock:remove', { id, password: old.value });
      if (!r.ok) return r;
      unlocked.delete(id);
      applyPass(id, null);
      setLocked(id, false);
      toast('Password removed');
      // It was on the password screen: show the notes now.
      if (api.openId() === id && !api.board()) api.openBoard(id, { unlocked: true });
      return r;
    },
  });
}

// ---------- locking ----------

async function lockNow(ids = [...unlocked]) {
  if (document.querySelector('.recorder')) { toast('Finish the recording first.'); return false; }
  let ok = true;
  for (const id of ids) if (!(await api.lockBoard(id))) ok = false;
  if (!ok) toast('The board couldn\'t be saved, so it stays unlocked.', 8000);
  return ok;
}

async function lockWhenIdle() {
  let ok = !busy();
  if (ok) for (const id of [...unlocked]) if (!(await api.lockBoard(id))) ok = false;
  if (!ok) window.cn.invoke('x:lock:hold').catch(() => {});
}

// ---------- setup ----------

const idleMinutes = () => {
  const v = settings().lockIdleMinutes;
  return Number.isFinite(v) && v >= 0 ? v : DEFAULT_MIN;
};
const sendIdle = () => window.cn.invoke('x:lock:idle', idleMinutes()).catch(() => {});

function idleRow() {
  const opts = [[5, '5 minutes'], [15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [0, 'When the app closes']];
  if (!opts.some(([v]) => v === idleMinutes())) opts.unshift([idleMinutes(), `${idleMinutes()} minutes`]);
  const sel = h('select', { class: 'ai-select lock-idle', 'aria-label': 'Lock boards again after' }, opts.map(([v, l]) => h('option', { value: String(v) }, l)));
  sel.value = String(idleMinutes());
  sel.addEventListener('change', () => { settings().lockIdleMinutes = Number(sel.value); api.saveLibrary(); sendIdle(); });
  return h('div', { class: 'set-row lock-set-row' },
    h('span', { class: 'set-text' }, h('span', { class: 'set-label' }, 'Lock boards again after'), h('span', { class: 'set-hint' }, 'Time without use, for boards with a password')), sel);
}

export async function setup() {
  registerBoardMenu((meta) => (meta.locked ? [
    unlocked.has(meta.id) ? { label: 'Lock now', icon: 'lock', onClick: () => lockNow([meta.id]) } : null,
    { label: 'Change password…', icon: 'key-round', onClick: () => changeDialog(meta) },
    { label: 'Remove password…', icon: 'lock-open', onClick: () => removeDialog(meta) },
  ].filter(Boolean) : isForeign(meta.id) ? [] : [{ label: 'Lock with password…', icon: 'lock', onClick: () => setDialog(meta) }]));
  registerCommand({
    id: 'lock.set', label: 'Lock this board with a password', icon: 'lock',
    run: () => {
      const meta = metaOf(api.openId());
      if (!meta) return;
      if (isForeign(meta.id)) toast('Only the owner of a board can lock it.'); else if (meta.locked) toast('This board already has a password.'); else setDialog(meta);
    },
  });
  registerCommand({ id: 'lock.now', label: 'Lock now', icon: 'lock', run: () => { if (unlocked.size) lockNow(); else toast('No board with a password is open.'); } });
  registerSettings({
    tab: 'privacy', id: 'lock', title: 'Locked boards', order: 10, kw: 'password encrypt security',
    hint: 'To lock a board, open its menu in the sidebar and choose Lock with password.', render: idleRow,
  });

  window.cn.on('x:lock:due', lockWhenIdle);
  window.cn.on('x:lock:locked', (ids) => {
    ids.forEach((id) => unlocked.delete(id));
    // Normally the page asked for this. If it didn't, put the open board away too.
    setTimeout(() => { const b = api.board(); if (b && ids.includes(b.id) && !unlocked.has(b.id)) api.lockBoard(b.id); }, 1500);
  });
  on('board:locked', closeMenu);

  let last = 0;
  const ping = () => {
    if (!unlocked.size || Date.now() - last < PING_MS) return;
    last = Date.now();
    window.cn.invoke('x:lock:active').catch(() => {});
  };
  for (const ev of ['pointerdown', 'pointermove', 'keydown', 'wheel']) window.addEventListener(ev, ping, { capture: true, passive: true });

  sendIdle();
  const s = await window.cn.invoke('x:lock:state').catch(() => null);
  if (s) s.unlocked.forEach((id) => unlocked.add(id));
}

/** For copies made in the main process, which start out unlocked. */
export const noteUnlocked = (id) => { unlocked.add(id); };
