import { h } from './dom.js';
import { icon } from './icons.js';
import { newBoard, newItem, parseVideo, welcomeBoard } from './model.js';
import { initStore, scheduleSave, flush, saveLibrary } from './store.js';
import { renderTidy } from './tidy.js';
import { renderSpace } from './space.js';
import { importFile } from './media.js';
import { openMenu, toast, closeMenu } from './ui.js';

const S = { lib: null, board: null, view: null };
const $ = (sel) => document.querySelector(sel);

const appEl = $('#app');
const listEl = $('#board-list');
const viewEl = $('#view');
const titleInput = $('#board-title');
const statusEl = $('#save-status');
const modeBtns = [...document.querySelectorAll('.seg button')];
const themeBtn = $('#theme-btn');
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

// ---------- theme ----------

const THEMES = {
  system: { icon: 'monitor', label: 'Theme: System' },
  light: { icon: 'sun', label: 'Theme: Light' },
  dark: { icon: 'moon', label: 'Theme: Dark' },
};

function applyTheme() {
  const t = THEMES[S.lib.theme] ? S.lib.theme : 'system';
  const eff = t === 'system' ? (darkQuery.matches ? 'dark' : 'light') : t;
  document.documentElement.dataset.theme = eff;
  themeBtn.replaceChildren(icon(THEMES[t].icon, 16), h('span', {}, THEMES[t].label));
  window.cn.setTheme(t);
}

function cycleTheme() {
  const order = ['system', 'light', 'dark'];
  S.lib.theme = order[(order.indexOf(S.lib.theme) + 1) % order.length];
  applyTheme();
  saveLibrary();
}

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
  modeBtns[0].append(icon('layout-list', 15), h('span', {}, 'Tidy'));
  modeBtns[1].append(icon('layout-grid', 15), h('span', {}, 'Space'));

  $('#collapse-btn').addEventListener('click', () => setCollapsed(true));
  $('#expand-btn').addEventListener('click', () => setCollapsed(false));
  $('#new-board').addEventListener('click', createBoard);
  $('#folder-btn').addEventListener('click', () => window.cn.revealLibrary());
  themeBtn.addEventListener('click', cycleTheme);
  modeBtns.forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));

  titleInput.addEventListener('input', () => {
    if (!S.board) return;
    S.board.title = titleInput.value;
    const meta = S.lib.boards.find((m) => m.id === S.board.id);
    if (meta) meta.title = S.board.title;
    const el = listEl.querySelector(`[data-id="${S.board.id}"] .side-title`);
    if (el) el.textContent = S.board.title || 'Untitled';
    document.title = `${S.board.title || 'Untitled'} · CanvasNotes`;
    scheduleSave(S.board);
  });
  titleInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === 'Escape') {
      e.preventDefault();
      titleInput.blur();
      // Enter goes straight to writing on the board.
      if (e.key === 'Enter' && S.board && S.board.mode === 'tidy') {
        const first = viewEl.querySelector('.blk textarea');
        if (first) first.focus();
      }
    }
  });

  appEl.classList.toggle('collapsed', !!S.lib.sidebarCollapsed);
  darkQuery.addEventListener('change', applyTheme);
}

function renderSidebar() {
  listEl.replaceChildren(...S.lib.boards.map((b) => h('div', {
    class: `side-item${S.board && S.board.id === b.id ? ' active' : ''}`,
    role: 'button',
    tabindex: '0',
    'data-id': b.id,
    title: b.title || 'Untitled',
    onclick: () => openBoard(b.id),
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openBoard(b.id); } },
    oncontextmenu: (e) => { e.preventDefault(); boardMenu(b, { x: e.clientX, y: e.clientY }); },
  },
  icon('file-text', 16),
  h('span', { class: 'side-title' }, b.title || 'Untitled'),
  h('button', {
    class: 'ibtn side-more', 'aria-label': 'Board options', title: 'Options',
    onclick: (e) => {
      e.stopPropagation();
      const r = e.currentTarget.getBoundingClientRect();
      boardMenu(b, { x: r.left, y: r.bottom + 4, flipY: r.top });
    },
  }, icon('ellipsis', 16)))));
}

function boardMenu(b, at) {
  openMenu(at, [
    {
      label: 'Rename', icon: 'pencil',
      onClick: async () => {
        if (!S.board || S.board.id !== b.id) await openBoard(b.id);
        titleInput.focus();
        titleInput.select();
      },
    },
    { label: 'Delete board', icon: 'trash-2', danger: true, onClick: () => deleteBoard(b.id) },
  ]);
}

// ---------- boards ----------

async function openBoard(id) {
  if (S.board && S.board.id === id && S.view) return;
  await flush();
  const b = await window.cn.loadBoard(id);
  if (!b) {
    toast('That board couldn\'t be opened.');
    S.lib.boards = S.lib.boards.filter((m) => m.id !== id);
    await saveLibrary();
    renderSidebar();
    return;
  }
  b.items = Array.isArray(b.items) ? b.items.filter((i) => i && i.id && i.type) : [];
  b.mode = b.mode === 'space' ? 'space' : 'tidy';
  S.board = b;
  S.lib.lastBoard = id;
  saveLibrary();
  titleInput.value = b.title || '';
  document.title = `${b.title || 'Untitled'} · CanvasNotes`;
  renderSidebar();
  renderView();
  setStatus('saved');
}

function renderView() {
  closeMenu();
  if (S.view) S.view.destroy();
  viewEl.replaceChildren();
  const board = S.board;
  const ctx = { change: () => scheduleSave(board) };
  S.view = board.mode === 'space' ? renderSpace(viewEl, board, ctx) : renderTidy(viewEl, board, ctx);
  modeBtns.forEach((b) => {
    const on = b.dataset.mode === board.mode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  });
}

function setMode(mode) {
  if (!S.board || S.board.mode === mode) return;
  if (document.activeElement) document.activeElement.blur();
  // Empty lines are only useful while typing; don't carry them across.
  S.board.items = S.board.items.filter((i) => !(i.type === 'text' && !String(i.text || '').trim()));
  S.board.mode = mode;
  scheduleSave(S.board);
  renderView();
}

async function createBoard() {
  await flush();
  const b = newBoard('Untitled');
  b.mode = S.board ? S.board.mode : 'tidy';
  await window.cn.saveBoard(b);
  S.lib.boards.unshift({ id: b.id, title: b.title, updatedAt: b.updatedAt });
  await saveLibrary();
  await openBoard(b.id);
  titleInput.focus();
  titleInput.select();
}

async function deleteBoard(id) {
  const meta = S.lib.boards.find((m) => m.id === id);
  if (!meta) return;
  const ok = window.confirm(`Delete "${meta.title || 'Untitled'}"?\n\nIts images and voice notes are deleted too. This can't be undone.`);
  if (!ok) return;
  await flush();
  const wasOpen = S.board && S.board.id === id;
  await window.cn.deleteBoard(id);
  S.lib.boards = S.lib.boards.filter((m) => m.id !== id);
  await saveLibrary();
  if (wasOpen) {
    if (S.view) S.view.destroy();
    S.view = null;
    S.board = null;
    if (S.lib.boards.length) await openBoard(S.lib.boards[0].id);
    else await createBoard();
  }
  renderSidebar();
  toast('Board deleted');
}

// ---------- paste and drop ----------

async function insertFiles(files, at) {
  const items = [];
  for (const f of files) {
    try {
      const it = await importFile(f);
      if (it) items.push(it);
      else toast(`${f.name} isn't an image, audio or video file.`);
    } catch (err) {
      console.error(err);
      toast(`Couldn't add ${f.name}.`);
    }
  }
  if (items.length && S.view) S.view.insertItems(items, at);
}

function setupPasteAndDrop() {
  document.addEventListener('paste', (e) => {
    if (!S.view || !S.board) return;
    const ae = document.activeElement;
    if (ae === titleInput || (ae && ae.closest && ae.closest('.popover'))) return;
    const dt = e.clipboardData;
    if (!dt) return;
    const files = [...dt.files].filter((f) => /^(image|audio|video)\//.test(f.type));
    if (files.length) { e.preventDefault(); insertFiles(files); return; }

    const text = dt.getData('text/plain');
    if (!text) return;
    const v = parseVideo(text);
    const isVideo = v && v.kind !== 'link';
    const editing = ae && (ae.tagName === 'TEXTAREA' || ae.tagName === 'INPUT');

    if (S.board.mode === 'tidy') {
      // A video link pasted on an empty line becomes a video.
      if (isVideo && ae && ae.tagName === 'TEXTAREA' && ae.closest('.b-text') && !ae.value.trim()) {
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
    if (!S.view) return;
    const at = { x: e.clientX, y: e.clientY };
    const files = [...e.dataTransfer.files];
    if (files.length) { e.preventDefault(); insertFiles(files, at); return; }
    if (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT') return;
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
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'n' && !e.shiftKey) { e.preventDefault(); createBoard(); }
    else if (k === '\\') { e.preventDefault(); setCollapsed(!S.lib.sidebarCollapsed); }
    else if (k === '1') { e.preventDefault(); setMode('tidy'); }
    else if (k === '2') { e.preventDefault(); setMode('space'); }
    else if (k === 's') { e.preventDefault(); flush(); }
  });
}

// ---------- start ----------

async function init() {
  S.lib = await window.cn.loadLibrary();
  initStore(S.lib, setStatus);
  setupChrome();
  applyTheme();
  setupPasteAndDrop();
  setupKeys();
  window.cn.onFlushRequest(() => flush());

  if (!S.lib.boards.length) {
    const b = welcomeBoard();
    await window.cn.saveBoard(b);
    S.lib.boards.unshift({ id: b.id, title: b.title, updatedAt: b.updatedAt });
    S.lib.lastBoard = b.id;
    await saveLibrary();
  }
  const first = S.lib.boards.find((b) => b.id === S.lib.lastBoard) || S.lib.boards[0];
  await openBoard(first.id);
}

init().catch((err) => {
  console.error(err);
  document.body.append(h('div', { class: 'fatal' }, 'CanvasNotes couldn\'t start. ', String(err && err.message ? err.message : err)));
});
