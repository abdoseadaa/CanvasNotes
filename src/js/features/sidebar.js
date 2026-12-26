// The sidebar: pinned boards, folders (one level of nesting), drag and drop,
// board and folder menus, and the Settings panel in the footer.
//
// Library metadata:
//   lib.folders = [{ id, name, parent: null | folderId, collapsed, order }]
//   lib.boards[i] gains { folder: null | folderId, order, pinned?: number, icon?: string }
// Folders and boards in the same place share one order, so they can be mixed.

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { api, emit, settings, viewIcon, registerCommand, registerSettings, getCommands, getBoardMenu } from '../api.js';
import { openMenu, closeMenu, toast } from '../ui.js';
import { boardIconEl, pickIcon } from './boardlook.js';
import { isForeign, isViewOnly } from '../shared-boards.js';
import { leave } from './share.js';

const $list = () => document.getElementById('board-list');
const lib = () => api.library();

function folders() {
  const l = lib();
  if (!Array.isArray(l.folders)) l.folders = [];
  return l.folders;
}
const folderById = (id) => folders().find((f) => f.id === id) || null;
const boardById = (id) => lib().boards.find((b) => b.id === id) || null;
const keyOf = (v) => (v == null || v === '' ? null : v);
const subfolders = (id) => folders().filter((f) => keyOf(f.parent) === id);

/** Folders and boards directly inside a place (null = top level), in order. */
function children(key) {
  const out = [
    ...folders().filter((f) => keyOf(f.parent) === key).map((ref) => ({ kind: 'folder', ref })),
    ...lib().boards.filter((b) => keyOf(b.folder) === key).map((ref) => ({ kind: 'board', ref })),
  ];
  return out.sort((a, b) => (a.ref.order ?? 0) - (b.ref.order ?? 0));
}

/** Repairs folder links and fills in missing orders. Returns true if it changed anything. */
function normalize() {
  const l = lib();
  const fs = folders();
  let changed = false;
  for (let i = fs.length - 1; i >= 0; i--) {
    if (!fs[i] || typeof fs[i].id !== 'string') { fs.splice(i, 1); changed = true; }
  }
  const ids = new Set(fs.map((f) => f.id));
  for (const f of fs) {
    if (typeof f.name !== 'string') { f.name = 'Folder'; changed = true; }
    const p = keyOf(f.parent);
    // At most one level of nesting.
    if (p !== null && (!ids.has(p) || p === f.id || keyOf(folderById(p).parent) !== null)) { f.parent = null; changed = true; }
  }
  for (const b of l.boards) {
    if (keyOf(b.folder) !== null && !ids.has(b.folder)) { b.folder = null; changed = true; }
  }
  for (const key of [null, ...fs.map((f) => f.id)]) {
    const kids = [
      ...fs.filter((f) => keyOf(f.parent) === key),
      ...l.boards.filter((b) => keyOf(b.folder) === key),
    ];
    const missing = kids.filter((k) => !Number.isFinite(k.order));
    if (!missing.length) continue;
    // New boards (unshifted onto the list) go to the top.
    const min = Math.min(0, ...kids.filter((k) => Number.isFinite(k.order)).map((k) => k.order));
    missing.forEach((k, i) => { k.order = min - missing.length + i; });
    changed = true;
  }
  return changed;
}

function commit() {
  renderSidebar();
  api.saveLibrary();
  emit('library:changed', lib());
}

// ---------- rendering ----------

function section(label, id, extra) {
  return h('div', { class: 'side-label side-section', 'data-section': id }, h('span', {}, label), extra || null);
}

/** Who else has a board. */
function sharedMark(b) {
  const s = b.shared;
  if (!s || b.locked || (s.role === 'owner' && !s.people && !s.link)) return null;
  const [name, text] = s.role === 'view' ? ['eye', `Shared by ${s.owner}. You can only view it.`] : s.role === 'edit' ? ['users', `Shared by ${s.owner}`]
    : s.people ? ['users', 'Shared by you'] : ['globe', 'Has a web link'];
  return h('span', { class: 'side-shared', title: text, 'aria-label': text }, icon(name, 13));
}

function boardRow(b, depth, activeId, pinnedRow) {
  const pinned = !!b.pinned;
  const row = h('div', {
    class: `side-item${activeId === b.id ? ' active' : ''}`,
    role: 'button',
    tabindex: '0',
    'data-id': b.id,
    'data-pinned': pinnedRow ? '1' : null,
    title: b.title || 'Untitled',
    style: { paddingLeft: `${10 + depth * 16}px` },
    onclick: () => api.openBoard(b.id),
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); api.openBoard(b.id); } },
    oncontextmenu: (e) => { e.preventDefault(); boardMenu(b, { x: e.clientX, y: e.clientY }); },
  },
  boardIconEl(b.icon, 16, viewIcon(b.mode)),
  h('span', { class: 'side-title', dir: 'auto' }, b.title || 'Untitled'),
  b.locked ? h('span', { class: 'side-lock', title: 'Has a password', 'aria-label': 'Has a password' }, icon('lock', 13)) : null,
  sharedMark(b),
  h('button', {
    class: `ibtn side-star${pinned ? ' on' : ''}`,
    'aria-label': pinned ? 'Unpin' : 'Pin to top',
    title: pinned ? 'Unpin' : 'Pin to top',
    onclick: (e) => { e.stopPropagation(); togglePin(b); },
  }, icon('star', 14)),
  h('button', {
    class: 'ibtn side-more', 'aria-label': 'Board options', title: 'Options',
    onclick: (e) => {
      e.stopPropagation();
      const r = e.currentTarget.getBoundingClientRect();
      boardMenu(b, { x: r.left, y: r.bottom + 4, flipY: r.top });
    },
  }, icon('ellipsis', 16)));
  return row;
}

function folderRow(f, depth, activeId) {
  const open = !f.collapsed;
  const count = lib().boards.filter((b) => b.folder === f.id).length + subfolders(f.id).length;
  // A closed folder shows when the open board is somewhere inside it.
  const active = boardById(activeId);
  const holds = !open && !!active && (active.folder === f.id || subfolders(f.id).some((s) => s.id === active.folder));
  return h('div', {
    class: `side-folder${open ? ' open' : ''}${holds ? ' holds-active' : ''}`,
    role: 'button',
    tabindex: '0',
    'aria-expanded': String(open),
    'data-folder': f.id,
    title: f.name,
    style: { paddingLeft: `${4 + depth * 16}px` },
    onclick: () => toggleFolder(f),
    ondblclick: (e) => { e.preventDefault(); renameFolder(f.id); },
    onkeydown: (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleFolder(f); }
      else if (e.key === 'F2') { e.preventDefault(); renameFolder(f.id); }
    },
    oncontextmenu: (e) => { e.preventDefault(); folderMenu(f, { x: e.clientX, y: e.clientY }); },
  },
  h('span', { class: 'side-chev' }, icon('chevron-right', 14)),
  h('span', { class: 'bicon' }, icon(open ? 'folder-open' : 'folder', 16)),
  h('span', { class: 'side-title', dir: 'auto' }, f.name || 'Folder'),
  !open && count ? h('span', { class: 'side-count' }, String(count)) : null,
  h('button', {
    class: 'ibtn side-add', 'aria-label': 'New board in folder', title: 'New board in folder',
    onclick: (e) => { e.stopPropagation(); newBoardIn(f.id); },
  }, icon('plus', 15)),
  h('button', {
    class: 'ibtn side-more', 'aria-label': 'Folder options', title: 'Options',
    onclick: (e) => {
      e.stopPropagation();
      const r = e.currentTarget.getBoundingClientRect();
      folderMenu(f, { x: r.left, y: r.bottom + 4, flipY: r.top });
    },
  }, icon('ellipsis', 16)));
}

export function renderSidebar() {
  const el = $list();
  const l = lib();
  if (!el || !l) return;
  if (normalize()) api.saveLibrary();
  const activeId = api.openId();
  const out = [];

  const pinned = l.boards.filter((b) => b.pinned).sort((a, b) => a.pinned - b.pinned);
  if (pinned.length) {
    out.push(section('Pinned', 'pinned'));
    for (const b of pinned) out.push(boardRow(b, 0, activeId, true));
  }
  out.push(section('Boards', 'boards', h('button', {
    class: 'ibtn side-label-btn', id: 'new-folder', 'aria-label': 'New folder', title: 'New folder',
    onclick: () => newFolder(null),
  }, icon('folder-plus', 15))));

  const walk = (key, depth) => {
    const kids = children(key);
    if (key !== null && !kids.length) out.push(h('div', { class: 'side-empty', 'data-into': key, style: { paddingLeft: `${30 + depth * 16}px` } }, 'Empty'));
    for (const c of kids) {
      if (c.kind === 'board') { out.push(boardRow(c.ref, depth, activeId, false)); continue; }
      out.push(folderRow(c.ref, depth, activeId));
      if (!c.ref.collapsed) walk(c.ref.id, depth + 1);
    }
  };
  walk(null, 0);
  out.push(h('div', { class: 'side-end' }));

  const top = el.scrollTop;
  el.replaceChildren(...out);
  el.scrollTop = top;
}

/** Board ids in the order the sidebar shows them (pinned first). */
export function sidebarOrder() {
  const l = lib();
  if (!l) return [];
  normalize();
  const out = l.boards.filter((b) => b.pinned).sort((a, b) => a.pinned - b.pinned).map((b) => b.id);
  const walk = (key) => children(key).forEach((c) => (c.kind === 'board' ? out.push(c.ref.id) : walk(c.ref.id)));
  walk(null);
  return [...new Set(out)];
}

// ---------- actions ----------

function togglePin(b) {
  if (b.pinned) delete b.pinned;
  else b.pinned = Math.max(0, ...lib().boards.map((x) => x.pinned || 0)) + 1;
  commit();
}

function toggleFolder(f) {
  f.collapsed = !f.collapsed;
  commit();
}

function newFolder(parent) {
  const top = children(parent);
  const f = {
    id: crypto.randomUUID(),
    name: 'New folder',
    parent: parent || null,
    collapsed: false,
    order: top.length ? Math.min(...top.map((c) => c.ref.order ?? 0)) - 1 : 0,
  };
  folders().push(f);
  if (parent) { const p = folderById(parent); if (p) p.collapsed = false; }
  commit();
  renameFolder(f.id, true);
  return f;
}

function renameFolder(id, isNew = false) {
  const f = folderById(id);
  const row = $list() && $list().querySelector(`[data-folder="${CSS.escape(id)}"]`);
  if (!f || !row) return;
  const span = row.querySelector('.side-title');
  const input = h('input', { class: 'side-rename', value: f.name, maxlength: '80', spellcheck: 'false', 'aria-label': 'Folder name' });
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    const v = input.value.trim();
    if (save && v) f.name = v;
    else if (isNew && !f.name) f.name = 'New folder';
    commit();
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('dblclick', (e) => e.stopPropagation());
  input.addEventListener('pointerdown', (e) => e.stopPropagation());
  span.replaceWith(input);
  input.focus();
  input.select();
}

function deleteFolder(f) {
  // Its boards (and subfolders) take its place, one level up. Only top-level
  // folders can hold subfolders, so nothing ends up nested two deep.
  const parent = keyOf(f.parent);
  const siblings = children(parent);
  const at = siblings.findIndex((c) => c.ref === f);
  const moved = children(f.id);
  for (const c of moved) {
    if (c.kind === 'board') c.ref.folder = parent;
    else c.ref.parent = parent;
  }
  const list = siblings.filter((c) => c.ref !== f);
  list.splice(Math.max(0, at), 0, ...moved);
  list.forEach((c, i) => { c.ref.order = i; });
  const fs = folders();
  fs.splice(fs.indexOf(f), 1);
  commit();
  toast(moved.length ? `Deleted "${f.name}". Its boards moved up a level.` : `Deleted "${f.name}"`);
}

function moveBoardTo(b, folderId) {
  b.folder = folderId || null;
  const kids = children(b.folder).filter((c) => c.ref !== b);
  b.order = kids.length ? Math.max(...kids.map((c) => c.ref.order ?? 0)) + 1 : 0;
  if (folderId) { const f = folderById(folderId); if (f) f.collapsed = false; }
  commit();
}

async function newBoardIn(folderId) {
  const b = await api.createBoard({ open: false });
  if (!b) return;
  const meta = boardById(b.id);
  if (meta) {
    meta.folder = folderId;
    const kids = children(folderId).filter((c) => c.ref !== meta);
    meta.order = kids.length ? Math.max(...kids.map((c) => c.ref.order ?? 0)) + 1 : 0;
    const f = folderById(folderId);
    if (f) f.collapsed = false;
  }
  await api.saveLibrary();
  await api.openBoard(b.id);
  const t = document.getElementById('board-title');
  if (t) { t.focus(); t.select(); }
}

function folderPicker(b, at) {
  const entries = [{ label: 'Top level', icon: 'layers', active: !b.folder, onClick: () => moveBoardTo(b, null) }];
  const walk = (key, depth) => {
    for (const c of children(key)) {
      if (c.kind !== 'folder') continue;
      entries.push({
        label: `${depth ? '    ' : ''}${c.ref.name}`, icon: depth ? 'corner-down-right' : 'folder',
        active: b.folder === c.ref.id, onClick: () => moveBoardTo(b, c.ref.id),
      });
      walk(c.ref.id, depth + 1);
    }
  };
  walk(null, 0);
  if (entries.length === 1) entries.push({ label: 'New folder', icon: 'folder-plus', onClick: () => { const f = newFolder(null); moveBoardTo(b, f.id); renameFolder(f.id, true); } });
  openMenu(at, [{ heading: 'Move to' }, ...entries]);
}

function boardMenu(b, at) {
  const writes = !isViewOnly(b.id);
  openMenu(at, [
    writes && {
      label: 'Rename', icon: 'pencil',
      onClick: async () => {
        if (!api.board() || api.board().id !== b.id) await api.openBoard(b.id);
        const t = document.getElementById('board-title');
        if (t) { t.focus(); t.select(); }
      },
    },
    { label: b.pinned ? 'Unpin' : 'Pin to top', icon: b.pinned ? 'star-off' : 'star', onClick: () => togglePin(b) },
    writes && {
      label: 'Change icon', icon: 'smile-plus',
      onClick: async () => {
        if (!api.board() || api.board().id !== b.id) await api.openBoard(b.id);
        pickIcon();
      },
    },
    { label: 'Move to folder', icon: 'folder-input', onClick: () => setTimeout(() => folderPicker(b, at)) },
    ...getBoardMenu(b),
    'sep',
    isForeign(b.id) ? { label: 'Leave board', icon: 'log-out', danger: true, onClick: () => leave(b.id) }
      : { label: 'Move to trash', icon: 'trash-2', danger: true, onClick: () => api.deleteBoard(b.id) },
  ].filter(Boolean));
}

function folderMenu(f, at) {
  const top = keyOf(f.parent) === null;
  openMenu(at, [
    { label: 'New board here', icon: 'plus', onClick: () => newBoardIn(f.id) },
    top ? { label: 'New folder inside', icon: 'folder-plus', onClick: () => newFolder(f.id) } : null,
    { label: 'Rename', icon: 'pencil', onClick: () => renameFolder(f.id) },
    'sep',
    { label: 'Delete folder', icon: 'trash-2', danger: true, onClick: () => deleteFolder(f) },
  ].filter(Boolean));
}

// ---------- drag and drop ----------
//
// Pointer-based (not HTML drag and drop) so it feels the same as the rest of
// the app and can be driven by tests.

let drag = null;
let suppressClick = false;

function clearMarks() {
  const el = $list();
  if (el) el.querySelectorAll('.drop-before, .drop-after, .drop-into').forEach((n) => n.classList.remove('drop-before', 'drop-after', 'drop-into'));
}

/** May the dragged thing go directly inside `key`? */
function allowedIn(key) {
  if (!drag || key === null) return true;
  if (drag.kind === 'board') return true;
  const target = folderById(key);
  return !!target && target.id !== drag.id && keyOf(target.parent) === null && subfolders(drag.id).length === 0;
}

function findTarget(x, y) {
  const el = $list();
  const hit = document.elementFromPoint(x, y);
  if (!hit || !el.contains(hit)) return null;
  const row = hit.closest('.side-item, .side-folder, .side-section, .side-empty, .side-end');
  if (!row || row === el) return { mark: el.querySelector('.side-end'), cls: 'drop-before', container: null, where: 'end' };
  const r = row.getBoundingClientRect();
  const rel = (y - r.top) / Math.max(1, r.height);

  if (row.classList.contains('side-section')) {
    if (row.dataset.section === 'pinned') return drag.kind === 'board' ? { mark: row, cls: 'drop-after', pin: true, where: 'start' } : null;
    return { mark: row, cls: 'drop-after', container: null, where: 'start' };
  }
  if (row.classList.contains('side-end')) return { mark: row, cls: 'drop-before', container: null, where: 'end' };
  if (row.classList.contains('side-empty')) {
    const key = row.dataset.into;
    return allowedIn(key) ? { mark: row, cls: 'drop-into', container: key, where: 'end' } : null;
  }
  if (row.classList.contains('side-item')) {
    const b = boardById(row.dataset.id);
    if (!b) return null;
    const where = rel < 0.5 ? 'before' : 'after';
    if (row.dataset.pinned) {
      if (drag.kind !== 'board') return null;
      return { mark: row, cls: `drop-${where}`, pin: true, where, ref: b };
    }
    if (drag.kind === 'board' && b.id === drag.id) return null;
    const key = keyOf(b.folder);
    return allowedIn(key) ? { mark: row, cls: `drop-${where}`, container: key, where, ref: b } : null;
  }
  // A folder row: the edges place next to it, the middle drops inside.
  const f = folderById(row.dataset.folder);
  if (!f) return null;
  if (drag.kind === 'folder' && f.id === drag.id) return null;
  const parent = keyOf(f.parent);
  const canInto = allowedIn(f.id);
  if (canInto && rel >= 0.25 && rel <= 0.75) return { mark: row, cls: 'drop-into', container: f.id, where: 'end' };
  if (rel < 0.5 || !canInto) {
    if (!allowedIn(parent)) return null;
    return { mark: row, cls: rel < 0.5 ? 'drop-before' : 'drop-after', container: parent, where: rel < 0.5 ? 'before' : 'after', ref: f };
  }
  // Bottom edge of an open folder with things in it: first thing inside.
  if (!f.collapsed && children(f.id).length) return { mark: row, cls: 'drop-after', container: f.id, where: 'start' };
  if (!allowedIn(parent)) return null;
  return { mark: row, cls: 'drop-after', container: parent, where: 'after', ref: f };
}

function applyDrop(t) {
  if (t.pin) {
    const b = boardById(drag.id);
    if (!b) return;
    const list = lib().boards.filter((x) => x.pinned && x !== b).sort((a, c) => a.pinned - c.pinned);
    let i = t.where === 'start' ? 0 : list.indexOf(t.ref);
    if (t.where === 'after') i += 1;
    list.splice(Math.max(0, i), 0, b);
    list.forEach((x, k) => { x.pinned = k + 1; });
    return;
  }
  const ref = drag.kind === 'board' ? boardById(drag.id) : folderById(drag.id);
  if (!ref) return;
  const list = children(t.container).filter((c) => c.ref !== ref);
  let i = list.length;
  if (t.where === 'start') i = 0;
  else if (t.ref) { i = list.findIndex((c) => c.ref === t.ref); if (i < 0) i = list.length; else if (t.where === 'after') i += 1; }
  list.splice(i, 0, { kind: drag.kind, ref });
  if (drag.kind === 'board') ref.folder = t.container;
  else ref.parent = t.container;
  list.forEach((c, k) => { c.ref.order = k; });
  if (t.container) { const f = folderById(t.container); if (f && t.cls === 'drop-into') f.collapsed = false; }
}

function onPointerDown(e) {
  if (e.button !== 0) return;
  const row = e.target.closest('.side-item, .side-folder');
  if (!row || e.target.closest('button, input')) return;
  drag = {
    row,
    kind: row.dataset.folder ? 'folder' : 'board',
    id: row.dataset.folder || row.dataset.id,
    x0: e.clientX,
    y0: e.clientY,
    started: false,
    target: null,
    ghost: null,
  };
  window.addEventListener('pointermove', onPointerMove, true);
  window.addEventListener('pointerup', onPointerUp, true);
  window.addEventListener('keydown', onDragKey, true);
}

function onPointerMove(e) {
  if (!drag) return;
  if (!drag.started) {
    if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 5) return;
    drag.started = true;
    closeMenu();
    const title = drag.row.querySelector('.side-title');
    drag.ghost = h('div', { class: 'side-ghost' }, title ? title.textContent : '');
    document.body.append(drag.ghost);
    document.body.classList.add('grabbing');
    drag.row.classList.add('dragging');
  }
  e.preventDefault();
  drag.ghost.style.transform = `translate(${e.clientX + 12}px, ${e.clientY + 8}px)`;
  const el = $list();
  const r = el.getBoundingClientRect();
  if (e.clientY < r.top + 28) el.scrollTop -= 8;
  else if (e.clientY > r.bottom - 28) el.scrollTop += 8;
  clearMarks();
  drag.target = findTarget(e.clientX, e.clientY);
  if (drag.target && drag.target.mark) drag.target.mark.classList.add(drag.target.cls);
}

function endDrag() {
  window.removeEventListener('pointermove', onPointerMove, true);
  window.removeEventListener('pointerup', onPointerUp, true);
  window.removeEventListener('keydown', onDragKey, true);
  clearMarks();
  if (drag && drag.ghost) drag.ghost.remove();
  if (drag && drag.row) drag.row.classList.remove('dragging');
  document.body.classList.remove('grabbing');
}

function onPointerUp(e) {
  if (!drag) return;
  const d = drag;
  // Moves can be coalesced; aim at where the pointer was let go.
  if (d.started) d.target = findTarget(e.clientX, e.clientY);
  endDrag();
  if (d.started) {
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    if (d.target) { applyDrop(d.target); commit(); }
  }
  drag = null;
}

function onDragKey(e) {
  if (e.key === 'Escape' && drag) {
    e.preventDefault();
    e.stopPropagation();
    const started = drag.started;
    endDrag();
    drag = null;
    if (started) { suppressClick = true; setTimeout(() => { suppressClick = false; }, 0); }
  }
}

// ---------- settings ----------

function toggleRow(label, hint, checked, onChange) {
  const input = h('input', { type: 'checkbox', class: 'switch-input' });
  input.checked = !!checked;
  input.addEventListener('change', () => onChange(input.checked));
  return h('label', { class: 'set-row' },
    h('span', { class: 'set-text' }, h('span', { class: 'set-label' }, label), hint ? h('span', { class: 'set-hint' }, hint) : null),
    input, h('span', { class: 'switch', 'aria-hidden': 'true' }));
}

export function setKeepInTray(v) {
  settings().keepInTray = !!v;
  api.saveLibrary();
  return window.cn.invoke('x:tray:setKeep', !!v).catch((err) => console.error(err));
}

/** The app version, so it's easy to tell which build is installed. */
function versionRow() {
  const ver = h('span', { class: 'set-label' }, 'CanvasNotes');
  window.cn.invoke('x:update:state').then((st) => {
    if (st && st.current) ver.textContent = `CanvasNotes ${st.current}${st.enabled ? '' : ' (from source)'}`;
  }).catch(() => {});
  return h('div', { class: 'st-ver' },
    h('span', { class: 'set-text' }, ver, h('span', { class: 'set-hint' }, 'Updates download on their own. A button in the top bar shows when one is ready.')),
    h('button', { class: 'btn', onclick: () => { const c = getCommands().find((x) => x.id === 'app.update'); if (c) c.run(); } }, icon('refresh-cw', 15), 'Check for updates'));
}

function registerSections() {
  registerSettings({
    tab: 'general', id: 'window', title: 'Window', order: 10,
    render: () => toggleRow('Keep running in the tray when the window is closed',
      'Ctrl+Alt+N quick notes keep working. Quit from the tray icon.',
      settings().keepInTray === true, (v) => setKeepInTray(v)),
  });
  registerSettings({
    tab: 'editing', id: 'space', title: 'Space', order: 10, kw: 'canvas map overview',
    render: () => toggleRow('Show minimap', 'A small map of the canvas in the corner. Click it to move around.',
      settings().spaceMinimap !== false, (v) => { settings().spaceMinimap = v; api.saveLibrary(); api.rerender(); }),
  });
  registerSettings({
    tab: 'general', id: 'library', title: 'Your notes', order: 20, hint: 'Boards and media are plain files in a folder you own.',
    find: () => [{ label: 'Open library folder', hint: 'Where your boards and media are saved', kw: 'files location backup' }],
    render: () => h('button', { class: 'btn', onclick: () => window.cn.revealLibrary() }, icon('folder-open', 15), h('span', { class: 'set-label' }, 'Open library folder')),
  });
  registerSettings({
    tab: 'general', id: 'about', title: 'Version', order: 90,
    find: () => [{ label: 'Version', hint: 'Which version is running, and updates', kw: 'about check for updates build' }],
    render: versionRow,
  });
}

// ---------- setup ----------

export function setup() {
  const el = $list();
  // Section labels are drawn inside the list now (Pinned above Boards).
  const oldLabel = document.querySelector('#sidebar > .side-label');
  if (oldLabel) oldLabel.remove();
  if (el) {
    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('click', (e) => { if (suppressClick) { e.stopPropagation(); e.preventDefault(); suppressClick = false; } }, true);
  }
  registerSections();
  registerCommand({ id: 'sidebar.folder', label: 'New folder', icon: 'folder-plus', run: () => newFolder(null) });
  registerCommand({
    id: 'board.pin', label: 'Pin or unpin this board', icon: 'star',
    run: () => { const b = api.board() && boardById(api.board().id); if (b) togglePin(b); },
  });
}
