import { h, iconBtn } from './dom.js';
import { icon } from './icons.js';
import { newBoard, newItem, parseVideo, welcomeBoard } from './model.js';
import { initStore, scheduleSave, flush, saveLibrary, isUnsaved } from './store.js';
import { renderTidy } from './tidy.js';
import { renderSpace } from './space.js';
import { renderKanban } from './kanban.js';
import { renderCalendar } from './calendar.js';
import { renderDraw, showNext } from './draw-view.js';
import { importFile } from './media.js';
import { toast, closeMenu } from './ui.js';
import { createHistory } from './history.js';
import { api, emit, registerCommand, viewIcon } from './api.js';
import { loadFeatures } from './features/index.js';
import { renderSidebar, sidebarOrder } from './features/sidebar.js';
import { startThemes } from './features/themes.js';
import { tableFromPaste } from './table.js';
import { lockScreen } from './features/lock.js';
import { isForeign, isViewOnly } from './shared-boards.js';
import { forget, sayViewOnly, setupViewOnly, setViewOnly, touched } from './view-only.js';

const S = { lib: null, board: null, view: null, history: null, lockedId: null }; // lockedId: the board behind the password screen
const $ = (sel) => document.querySelector(sel);

const appEl = $('#app');
const listEl = $('#board-list');
const viewEl = $('#view');
const titleInput = $('#board-title');
const statusEl = $('#save-status');
const modeBtns = [...document.querySelectorAll('.seg button')];
// The views of a board. Unknown modes (from a newer version) open as Tidy.
const VIEWS = {
  tidy: { icon: viewIcon('tidy'), label: 'Tidy', render: renderTidy },
  space: { icon: viewIcon('space'), label: 'Space', render: renderSpace },
  kanban: { icon: viewIcon('kanban'), label: 'Kanban', render: renderKanban },
  calendar: { icon: viewIcon('calendar'), label: 'Calendar', render: renderCalendar },
  draw: { icon: viewIcon('draw'), label: 'Draw', render: renderDraw },
};
let undoBtn = null;
let redoBtn = null;

// ---------- chrome ----------

function setStatus(s) {
  statusEl.textContent = s === 'saving' ? 'Saving…' : s === 'error' ? 'Couldn\'t save. Retrying on your next change.' : 'Saved';
  statusEl.classList.toggle('error', s === 'error');
}

function setCollapsed(v) {
  S.lib.sidebarCollapsed = v;
  appEl.classList.toggle('collapsed', v);
  saveLibrary();
}

function setupChrome() {
  $('#collapse-btn').append(icon('panel-left-close', 16));
  $('#expand-btn').append(icon('panel-left', 16));
  $('#new-board').append(icon('plus', 16), h('span', {}, 'New board'));
  $('#folder-btn').append(icon('folder-open', 16), h('span', {}, 'Open library folder'));
  modeBtns.forEach((b) => {
    const v = VIEWS[b.dataset.mode];
    b.setAttribute('aria-label', v.label); // icons only: the title says the name and the shortcut
    b.append(icon(v.icon, 16));
  });

  undoBtn = iconBtn('undo-2', 'Undo (Ctrl+Z)', () => undo());
  redoBtn = iconBtn('redo-2', 'Redo (Ctrl+Y)', () => redo());
  $('#history-btns').append(undoBtn, redoBtn);

  $('#collapse-btn').addEventListener('click', () => setCollapsed(true));
  $('#expand-btn').addEventListener('click', () => setCollapsed(false));
  $('#new-board').addEventListener('click', () => createBoard());
  $('#folder-btn').addEventListener('click', () => window.cn.revealLibrary());
  modeBtns.forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));

  titleInput.addEventListener('input', () => {
    if (!S.board) return;
    if (viewOnly()) { titleInput.value = S.board.title || ''; sayViewOnly(); return; }
    S.board.title = titleInput.value;
    const meta = S.lib.boards.find((m) => m.id === S.board.id);
    if (meta) meta.title = S.board.title;
    listEl.querySelectorAll(`[data-id="${S.board.id}"] .side-title`).forEach((el) => { el.textContent = S.board.title || 'Untitled'; });
    document.title = `${S.board.title || 'Untitled'} · CanvasNotes`;
    boardChanged();
  });
  titleInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === 'Escape') {
      e.preventDefault();
      titleInput.blur();
      // Enter goes straight to writing on the board.
      if (e.key === 'Enter' && S.board && S.board.mode === 'tidy') {
        const first = viewEl.querySelector('.blk textarea, .blk [contenteditable="true"]');
        if (first) first.focus();
      }
    }
  });

  appEl.classList.toggle('collapsed', !!S.lib.sidebarCollapsed);
}

function updateHistoryButtons() {
  if (!undoBtn || !S.history) return;
  undoBtn.disabled = false;
  undoBtn.classList.toggle('dim', !S.history.canUndo());
  redoBtn.classList.toggle('dim', !S.history.canRedo());
}

// ---------- boards ----------

// A board this person can only view is never saved with changes of theirs.
// S.pure is what it holds, S.drawn the same after the view arranged it.
// What only changes how it's shown (a database's view, its sorting, the part of
// a drawing in sight) works until the board is closed.
const viewOnly = () => !!S.board && isViewOnly(S.board.id);
const contentOf = (b) => JSON.stringify([b.title, b.items, b.extra || null]);
const LOOKS = new Set(['view', 'views', 'cam', 'h']);
const drawn = (b) => JSON.stringify([b.title, b.items, b.extra || null], (k, v) => (LOOKS.has(k) ? undefined : v));

function putPure() {
  const [title, items, extra] = JSON.parse(S.pure);
  Object.assign(S.board, { title, items });
  if (extra) S.board.extra = extra; else delete S.board.extra;
}
function savePure() {
  const [title, items, extra] = JSON.parse(S.pure);
  const copy = { ...S.board, title, items };
  if (extra) copy.extra = extra; else delete copy.extra;
  scheduleSave(copy);
}

let putting = null;
/** Something changed on a board that can only be viewed: takes it back if this person did it. */
function takeBack() {
  if (putting) return;
  putting = setTimeout(() => {
    putting = null;
    if (!viewOnly() || !S.view || Date.now() - touched > 3000 || drawn(S.board) === S.drawn) return;
    forget();
    putPure();
    renderView();
    absorbRenderChanges();
    sayViewOnly(true);
  });
}

/** Whose board it is, or what this person may do on it, has changed. */
function accessChanged(id) {
  renderSidebar();
  if (!S.board || S.board.id !== id || !S.view) return;
  const was = appEl.classList.contains('view-only');
  if (was === viewOnly()) return;
  if (document.activeElement) document.activeElement.blur();
  if (was) putPure(); else S.pure = contentOf(S.board);
  setViewOnly(!was);
  S.history.absorb();
  renderView();
  absorbRenderChanges();
}

/** Others can write on a shared board: only items that can be told apart, each id once. */
function usable(items) {
  const seen = new Set();
  return (Array.isArray(items) ? items : []).filter((i) => i && typeof i.id === 'string' && i.id && typeof i.type === 'string' && i.type && !seen.has(i.id) && seen.add(i.id));
}
const titleOf = (b) => (typeof b.title === 'string' ? b.title : '');

/** Every change to the open board comes through here. */
function boardChanged() {
  if (!S.board) return;
  if (viewOnly()) { takeBack(); return; }
  scheduleSave(S.board);
  if (S.history) S.history.record();
  setTimeout(updateHistoryButtons, 520);
  emit('board:changed', S.board);
}

async function openBoard(id, opts = {}) {
  if (S.board && S.board.id === id && S.view) {
    if (opts.reveal && S.view.reveal) S.view.reveal(opts.reveal);
    return;
  }
  if (S.lockedId === id && !opts.unlocked) {
    const field = viewEl.querySelector('input');
    if (field) field.focus();
    return;
  }
  await flush();
  const b = await window.cn.loadBoard(id);
  if (!b) {
    toast('That board couldn\'t be opened.');
    S.lib.boards = S.lib.boards.filter((m) => m.id !== id);
    await saveLibrary();
    renderSidebar();
    if (!S.board && !S.lockedId) { // the app must show something
      const next = sidebarOrder()[0];
      if (next) await openBoard(next); else await createBoard();
    }
    return;
  }
  if (b.locked && !b.items) { showLocked(b, opts); return; }
  S.lockedId = null;
  appEl.classList.remove('is-locked');
  titleInput.disabled = false;
  b.items = usable(b.items);
  b.title = titleOf(b);
  b.mode = Object.hasOwn(VIEWS, b.mode) ? b.mode : 'tidy';
  if (opts.draw) { b.mode = 'draw'; showNext(id, opts.draw); }
  if (S.history) S.history.dispose();
  S.board = b;
  S.history = createHistory(b);
  S.lib.lastBoard = id;
  S.pure = contentOf(b);
  setViewOnly(viewOnly());
  noteMode(b);
  saveLibrary();
  titleInput.value = b.title || '';
  document.title = `${b.title || 'Untitled'} · CanvasNotes`;
  renderSidebar();
  renderView();
  absorbRenderChanges();
  updateHistoryButtons();
  setStatus('saved');
  emit('board:opened', b);
  if (opts.reveal && S.view && S.view.reveal) requestAnimationFrame(() => S.view.reveal(opts.reveal));
}

/** Shows the password screen for a board. Nothing of the board before it stays around. */
function showLocked(b, opts = {}) {
  closeMenu();
  if (S.view) S.view.destroy();
  if (S.history) S.history.dispose();
  Object.assign(S, { view: null, board: null, history: null, lockedId: b.id });
  setViewOnly(false);
  S.lib.lastBoard = b.id;
  saveLibrary();
  titleInput.value = titleOf(b);
  titleInput.disabled = true;
  document.title = `${titleOf(b) || 'Untitled'} · CanvasNotes`;
  appEl.classList.add('is-locked');
  viewEl.replaceChildren(lockScreen(b, () => openBoard(b.id, { ...opts, unlocked: true })));
  renderSidebar();
  setStatus('saved');
  emit('board:locked', { id: b.id });
  const field = viewEl.querySelector('input');
  if (field) field.focus();
}

/** Saves a board, forgets its key and shows the password screen if it's open. */
async function lockBoard(id) {
  const board = S.board && S.board.id === id ? S.board : null;
  if (board) {
    // Take the view away first, so nothing more can be typed.
    if (document.activeElement) document.activeElement.blur();
    if (S.view) S.view.destroy();
    S.view = null;
    viewEl.replaceChildren();
  }
  await flush();
  if (isUnsaved(id)) {
    if (board && S.board === board) renderView();
    return false;
  }
  await window.cn.invoke('x:lock:now', id);
  if (board && S.board === board) showLocked({ id, title: board.title });
  return true;
}

function renderView() {
  closeMenu();
  if (S.view) S.view.destroy();
  viewEl.replaceChildren();
  const board = S.board;
  const ctx = {
    change: () => {
      if (board === S.board) boardChanged();
      else if (!isViewOnly(board.id)) scheduleSave(board);
    },
  };
  try {
    S.view = VIEWS[board.mode].render(viewEl, board, ctx);
  } catch (err) { // the board stays, and another view may still show it
    console.error(err);
    S.view = { destroy() {}, insertItems() { toast('Nothing can be added in this view.'); } };
    viewEl.replaceChildren(h('div', { class: 'view-failed' }, 'This view can\'t show the board. Try another one.'));
  }
  modeBtns.forEach((b) => {
    const on = b.dataset.mode === board.mode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  });
  emit('view:rendered', { mode: board.mode, board });
}

/** Keeps a board's view in its library entry, for its icon in the sidebar. True if it changed. */
function noteMode(b) {
  const meta = S.lib.boards.find((m) => m.id === b.id);
  if (!meta || meta.mode === b.mode) return false;
  meta.mode = b.mode;
  return true;
}

function setMode(mode) {
  if (!S.board || S.board.mode === mode || !Object.hasOwn(VIEWS, mode)) return;
  if (document.activeElement) document.activeElement.blur();
  // Empty lines are only useful while typing; don't carry them across.
  if (viewOnly()) putPure();
  else S.board.items = S.board.items.filter((i) => !(i.type === 'text' && (i.text == null || (typeof i.text === 'string' && !i.text.trim()))));
  S.board.mode = mode;
  if (viewOnly()) savePure(); else scheduleSave(S.board);
  if (noteMode(S.board)) { saveLibrary(); renderSidebar(); }
  if (S.history) S.history.commit();
  renderView();
  absorbRenderChanges();
}

async function createBoard(opts = {}) {
  await flush();
  const b = newBoard(opts.title || 'Untitled');
  // A new board starts empty, so from Kanban or Calendar it opens as a page.
  b.mode = opts.mode || (S.board && ['space', 'draw'].includes(S.board.mode) ? S.board.mode : 'tidy');
  if (Array.isArray(opts.items)) b.items = opts.items;
  if (opts.extra) b.extra = opts.extra;
  await window.cn.saveBoard(b);
  S.lib.boards.unshift({ id: b.id, title: b.title, updatedAt: b.updatedAt, mode: b.mode });
  await saveLibrary();
  if (opts.open === false) { renderSidebar(); return b; }
  await openBoard(b.id);
  if (!opts.title) {
    titleInput.focus();
    titleInput.select();
  }
  return b;
}

/** Moves a board to the trash (main/features/trash.js); the trash feature offers Undo. */
async function deleteBoard(id, { elsewhere = false, why = '' } = {}) {
  const i = S.lib.boards.findIndex((m) => m.id === id);
  if (i < 0) return;
  const meta = S.lib.boards[i];
  await flush();
  const wasOpen = openId() === id;
  // Drop it from the library first so no pending save rewrites the file.
  S.lib.boards.splice(i, 1);
  let ok = false;
  try { ok = await window.cn.invoke('x:trash:move', id, meta); } catch (err) { console.error(err); }
  if (!ok) {
    S.lib.boards.splice(i, 0, meta);
    renderSidebar();
    toast('That board couldn\'t be moved to the trash.');
    return;
  }
  await saveLibrary();
  if (wasOpen) {
    if (S.view) S.view.destroy();
    S.view = null;
    S.board = null;
    S.lockedId = null;
    const next = sidebarOrder()[0];
    if (next) await openBoard(next);
    else await createBoard();
  }
  renderSidebar();
  emit('board:trashed', { id, meta, wasOpen, elsewhere, why });
}

const openId = () => (S.board ? S.board.id : S.lockedId);

// ---------- undo / redo ----------

function isTextField(el) {
  return !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable);
}

function restoreFromHistory(fn) {
  if (!S.history || !S.board) return;
  if (viewOnly()) { sayViewOnly(true); return; }
  if (!fn()) { toast(fn === S.history.undo ? 'Nothing to undo' : 'Nothing to redo', 1500); return; }
  showContent();
}

/** After the open board's title, items or extra were swapped. */
function showContent() {
  if (titleInput.value !== (S.board.title || '')) titleInput.value = S.board.title || '';
  const meta = S.lib.boards.find((m) => m.id === S.board.id);
  if (meta) meta.title = S.board.title;
  S.pure = contentOf(S.board);
  renderSidebar();
  renderView();
  absorbRenderChanges();
  if (viewOnly()) savePure(); else scheduleSave(S.board);
  updateHistoryButtons();
  emit('board:changed', S.board);
}

/**
 * A view may adjust the board while it renders and on the next frames (Space
 * settles cards Tidy placed). Those adjustments aren't undo steps.
 */
function absorbRenderChanges() {
  const hist = S.history;
  if (!hist) return;
  const take = () => { hist.absorb(); if (viewOnly()) S.drawn = drawn(S.board); };
  take();
  requestAnimationFrame(() => requestAnimationFrame(() => { if (S.history === hist) take(); }));
}

function undo() { if (S.history) restoreFromHistory(S.history.undo); }
function redo() { if (S.history) restoreFromHistory(S.history.redo); }

function replaceContent({ title, items, extra }) {
  const b = S.board;
  if (!b || !Array.isArray(items)) return;
  if (viewOnly()) { sayViewOnly(true); return; }
  S.history.commit(); // typing that hasn't settled stays its own step
  b.title = titleOf({ title });
  b.items = usable(items);
  if (extra) b.extra = extra; else delete b.extra;
  S.history.commit();
  showContent();
}

/**
 * Puts another PC's changes into the open board. fn(content) returns the
 * merged content; undo steps get the same changes, so undo doesn't revert them.
 */
function mergeContent(fn, mark) {
  const b = S.board;
  S.history.commit();
  const was = contentOf(b);
  const next = fn(b);
  b.title = titleOf(next);
  b.createdAt = next.createdAt;
  b.items = usable(next.items);
  if (next.extra) b.extra = next.extra; else delete b.extra;
  b.sync = mark;
  S.history.merged(fn);
  if (contentOf(b) !== was) showContent();
  else if (viewOnly()) { S.pure = was; savePure(); } else scheduleSave(b);
}

// ---------- paste and drop ----------

async function insertFiles(files, at) {
  if (viewOnly()) { sayViewOnly(true); return; }
  const items = [];
  // A page dropped with its styles and scripts brings those itself.
  if (files.some((f) => /\.html?$/i.test(f.name))) files = files.filter((f) => !/\.(css|m?js|map|json)$/i.test(f.name));
  for (const f of files) {
    try {
      const it = await importFile(f);
      if (it) items.push(it);
      else if (it !== false) toast(`${f.name} isn't an image, audio, video, PDF or HTML file.`);
    } catch (err) {
      console.error(err);
      toast(`Couldn't add ${f.name}.`);
    }
  }
  if (items.length && S.view) S.view.insertItems(items, at);
}

function setupPasteAndDrop() {
  // Spreadsheet cells pasted on an empty line or the canvas become a table.
  // Capture phase, so it comes before the rich text editor's own paste.
  document.addEventListener('paste', (e) => {
    if (e.defaultPrevented || !S.view || !S.board || !e.clipboardData) return;
    const ae = document.activeElement;
    if (ae === titleInput || (ae && ae.closest && ae.closest('.popover, .modal, .palette'))) return;
    const table = tableFromPaste(e.clipboardData, S.board.mode, ae);
    if (table) { e.preventDefault(); e.stopPropagation(); S.view.insertItems([table]); }
  }, true);

  document.addEventListener('paste', (e) => {
    if (e.defaultPrevented) return;
    if (!S.view || !S.board) return;
    const ae = document.activeElement;
    if (ae === titleInput || (ae && ae.closest && ae.closest('.popover, .modal, .palette'))) return;
    const dt = e.clipboardData;
    if (!dt) return;
    const files = [...dt.files].filter((f) => /^(image|audio|video)\//.test(f.type));
    if (files.length) { e.preventDefault(); insertFiles(files); return; }

    const text = dt.getData('text/plain');
    if (!text) return;
    const v = parseVideo(text);
    const isVideo = v && v.kind !== 'link';
    const editing = isTextField(ae);

    if (S.board.mode === 'tidy') {
      // A video link pasted on an empty line becomes a video.
      if (isVideo && ae && ae.closest && ae.closest('.b-text') && !(ae.value ?? ae.textContent).trim()) {
        e.preventDefault();
        S.view.insertItems([newItem('video', v)]);
      }
      return;
    }
    if (editing) return;
    e.preventDefault();
    S.view.insertItems([isVideo ? newItem('video', v) : newItem('text', { text })]);
  });

  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  document.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  document.addEventListener('drop', (e) => { if (hasFiles(e)) e.preventDefault(); });

  viewEl.addEventListener('dragover', (e) => {
    const types = e.dataTransfer ? [...e.dataTransfer.types] : [];
    if (types.includes('Files') || types.includes('text/uri-list')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      viewEl.classList.add('drop-on');
    }
  });
  viewEl.addEventListener('dragleave', (e) => {
    if (!viewEl.contains(e.relatedTarget)) viewEl.classList.remove('drop-on');
  });
  viewEl.addEventListener('drop', (e) => {
    viewEl.classList.remove('drop-on');
    if (e.defaultPrevented || !S.view) return;
    const at = { x: e.clientX, y: e.clientY };
    const files = [...e.dataTransfer.files];
    if (files.length) { e.preventDefault(); insertFiles(files, at); return; }
    if (isTextField(e.target)) return;
    const url = (e.dataTransfer.getData('text/uri-list') || '').split('\n').find((l) => l && !l.startsWith('#'));
    if (url) {
      e.preventDefault();
      const v = parseVideo(url);
      S.view.insertItems([v && v.kind !== 'link' ? newItem('video', v) : newItem('text', { text: url })], at);
    }
  });
}

// ---------- keyboard ----------

function setupKeys() {
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented) return;
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    // Inside a text field, Ctrl+Z undoes typing; elsewhere it undoes board changes.
    if ((k === 'z' || k === 'y') && !isTextField(document.activeElement)) {
      e.preventDefault();
      if (k === 'y' || e.shiftKey) redo(); else undo();
      return;
    }
    if (k === 'n' && !e.shiftKey) { e.preventDefault(); createBoard(); }
    else if (k === '\\') { e.preventDefault(); setCollapsed(!S.lib.sidebarCollapsed); }
    else if (k === '1') { e.preventDefault(); setMode('tidy'); }
    else if (k === '2') { e.preventDefault(); setMode('space'); }
    else if (k === '3') { e.preventDefault(); setMode('kanban'); }
    else if (k === '4') { e.preventDefault(); setMode('calendar'); }
    else if (k === '5') { e.preventDefault(); setMode('draw'); }
    else if (k === 's') { e.preventDefault(); flush(); }
  });
}

// ---------- shared API for feature modules ----------

function setupApi() {
  Object.assign(api, {
    library: () => S.lib,
    board: () => S.board,
    mode: () => (S.board ? S.board.mode : 'tidy'),
    change: () => boardChanged(),
    commit: () => { if (S.history) S.history.commit(); updateHistoryButtons(); },
    rerender: () => { if (S.board) renderView(); },
    openBoard,
    openId,
    lockBoard,
    replaceContent,
    mergeContent,
    createBoard,
    loadBoard: async (id) => (S.board && S.board.id === id ? S.board : window.cn.loadBoard(id)),
    setMode,
    refreshSidebar: () => renderSidebar(),
    deleteBoard,
    saveLibrary: () => saveLibrary(),
    insertItems: (items, at) => { if (viewOnly()) sayViewOnly(true); else if (S.view) S.view.insertItems(items, at); },
    accessChanged,
    undo,
    redo,
  });

  registerCommand({ id: 'board.new', label: 'New board', icon: 'plus', keys: 'Ctrl+N', run: () => createBoard() });
  registerCommand({ id: 'view.tidy', label: 'Switch to Tidy view', icon: 'layout-list', keys: 'Ctrl+1', run: () => setMode('tidy') });
  registerCommand({ id: 'view.space', label: 'Switch to Space view', icon: 'layout-grid', keys: 'Ctrl+2', run: () => setMode('space') });
  registerCommand({ id: 'edit.undo', label: 'Undo', icon: 'undo-2', keys: 'Ctrl+Z', run: undo });
  registerCommand({ id: 'edit.redo', label: 'Redo', icon: 'redo-2', keys: 'Ctrl+Y', run: redo });
  registerCommand({ id: 'app.sidebar', label: 'Show or hide sidebar', icon: 'panel-left', keys: 'Ctrl+\\', run: () => setCollapsed(!S.lib.sidebarCollapsed) });
  registerCommand({ id: 'app.library', label: 'Open library folder', icon: 'folder-open', run: () => window.cn.revealLibrary() });
}

// ---------- start ----------

async function init() {
  S.lib = await window.cn.loadLibrary();
  initStore(S.lib, setStatus);
  setupApi();
  setupChrome();
  startThemes();
  setupPasteAndDrop();
  setupKeys();
  setupViewOnly();
  window.cn.onFlushRequest(() => flush());
  await loadFeatures();

  if (!S.lib.boards.length) {
    const b = welcomeBoard();
    await window.cn.saveBoard(b);
    S.lib.boards.unshift({ id: b.id, title: b.title, updatedAt: b.updatedAt });
    S.lib.lastBoard = b.id;
    await saveLibrary();
  }
  const first = S.lib.boards.find((b) => b.id === S.lib.lastBoard) || S.lib.boards[0];
  // A board that can't open must not keep the app from starting.
  for (const m of [first, ...S.lib.boards.filter((b) => b !== first)]) {
    try { await openBoard(m.id); } catch (err) { console.error(err); S.board = null; continue; }
    if (S.board || S.lockedId) return;
  }
  await createBoard();
}

init().catch((err) => {
  console.error(err);
  document.body.append(h('div', { class: 'fatal' }, 'CanvasNotes couldn\'t start. ', String(err && err.message ? err.message : err)));
});
