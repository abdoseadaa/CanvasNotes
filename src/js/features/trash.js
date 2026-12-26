// Trash in the page: the "Undo" toast after deleting a board, the Trash
// panel in the sidebar footer, and restoring boards into the library.
// The files themselves are moved by main/features/trash.js.

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, emit, registerCommand, viewIcon } from '../api.js';
import { toast, closeMenu } from '../ui.js';
import { boardIconEl } from './boardlook.js';

let badge = null;
let panel = null;

export async function refreshTrashBadge() {
  if (!badge) return;
  let n = 0;
  try { n = (await window.cn.invoke('x:trash:list')).length; } catch { /* ignore */ }
  badge.textContent = n ? String(n) : '';
}

/**
 * Puts a trashed board back where it was. Returns true on success. Someone
 * else's board comes back as a copy of one's own, unless its owner took it out
 * of the trash (same).
 */
export async function restoreBoard(id, { open = false, same = false } = {}) {
  const lib = api.library();
  let meta = null;
  try { meta = await window.cn.invoke('x:trash:restore', id, { same }); } catch (err) { console.error(err); }
  if (!meta) { toast('That board couldn\'t be restored.'); return false; }
  const folders = Array.isArray(lib.folders) ? lib.folders : [];
  if (meta.folder && !folders.some((f) => f.id === meta.folder)) meta.folder = null;
  if (!lib.boards.some((b) => b.id === meta.id)) lib.boards.push(meta);
  await api.saveLibrary();
  api.refreshSidebar();
  emit('library:changed', lib);
  refreshTrashBadge();
  emit('board:restored', { id: meta.id });
  if (open) await api.openBoard(meta.id);
  return true;
}

export function ago(t) {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) { const n = Math.floor(s / 3600); return `${n} hour${n > 1 ? 's' : ''} ago`; }
  const d = Math.floor(s / 86400);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

function closeTrash() {
  if (!panel) return;
  document.removeEventListener('pointerdown', panel.off, true);
  document.removeEventListener('keydown', panel.key, true);
  panel.el.remove();
  panel = null;
}

export async function openTrash(anchor) {
  closeMenu();
  if (panel) { closeTrash(); return; }
  const list = h('div', { class: 'trash-list' });
  const emptyBtn = h('button', { class: 'btn trash-empty-btn', onclick: emptyTrash }, 'Empty trash');
  const el = h('div', { class: 'popover trash-panel', role: 'dialog', 'aria-label': 'Trash' },
    h('div', { class: 'trash-head' }, h('span', { class: 'pop-title' }, 'Trash')),
    list,
    h('div', { class: 'trash-foot' }, h('span', { class: 'pop-hint' }, 'Boards here are deleted after 30 days.'), emptyBtn));

  async function paint() {
    let items = [];
    try { items = await window.cn.invoke('x:trash:list'); } catch (err) { console.error(err); }
    emptyBtn.disabled = !items.length;
    if (!items.length) {
      list.replaceChildren(h('div', { class: 'trash-none' }, icon('trash-2', 18), h('span', {}, 'Trash is empty')));
    } else {
      list.replaceChildren(...items.map((t) => h('div', { class: 'trash-row', 'data-id': t.id },
        boardIconEl(t.icon, 16, viewIcon(t.meta && t.meta.mode)),
        h('div', { class: 'trash-info' },
          h('div', { class: 'trash-title' }, t.title || 'Untitled'),
          h('div', { class: 'trash-when' }, `Deleted ${ago(t.deletedAt)}`)),
        h('button', {
          class: 'ibtn', title: 'Restore', 'aria-label': `Restore ${t.title || 'Untitled'}`,
          onclick: async () => { if (await restoreBoard(t.id)) { toast(`Restored "${t.title || 'Untitled'}"`); paint(); } },
        }, icon('undo-2', 16)),
        h('button', {
          class: 'ibtn danger', title: 'Delete forever', 'aria-label': `Delete ${t.title || 'Untitled'} forever`,
          onclick: async () => {
            const ok = window.confirm(`Delete "${t.title || 'Untitled'}" forever?\n\nIts images and voice notes are deleted too. This can't be undone.`);
            if (!ok) return;
            await window.cn.invoke('x:trash:delete', t.id);
            paint();
            refreshTrashBadge();
          },
        }, icon('x', 16)))));
    }
  }

  async function emptyTrash() {
    const ok = window.confirm('Empty the trash?\n\nEvery board in it is deleted forever, with its images and voice notes. This can\'t be undone.');
    if (!ok) return;
    await window.cn.invoke('x:trash:empty');
    paint();
    refreshTrashBadge();
  }

  document.body.append(el);
  await paint();
  const r = anchor.getBoundingClientRect();
  const pr = el.getBoundingClientRect();
  el.style.left = `${Math.round(Math.min(r.right + 8, innerWidth - pr.width - 8))}px`;
  el.style.top = `${Math.round(Math.max(8, Math.min(r.bottom - pr.height, innerHeight - pr.height - 8)))}px`;
  const off = (e) => { if (!el.contains(e.target) && !anchor.contains(e.target)) closeTrash(); };
  const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeTrash(); } };
  setTimeout(() => document.addEventListener('pointerdown', off, true));
  document.addEventListener('keydown', key, true);
  panel = { el, off, key };
}

export function setup() {
  const foot = document.querySelector('.side-foot');
  if (foot) {
    badge = h('span', { class: 'side-badge' });
    const btn = h('button', { class: 'side-foot-btn', id: 'trash-btn', title: 'Trash' },
      icon('trash-2', 16), h('span', {}, 'Trash'), badge);
    btn.addEventListener('click', () => openTrash(btn));
    foot.append(btn);
  }
  on('board:trashed', ({ id, meta, wasOpen, elsewhere, why }) => {
    refreshTrashBadge();
    const name = `"${(meta && meta.title) || 'Untitled'}"`;
    if (meta && meta.shared && meta.shared.role !== 'owner') {
      toast(why === 'ended' ? `${name} isn't shared with you any more` : elsewhere ? `The owner moved ${name} to the trash` : `You left ${name}`, 10_000, {
        label: 'Keep a copy',
        onClick: () => restoreBoard(id, { open: true }),
      });
      return;
    }
    toast(elsewhere ? `${name} was moved to trash on another PC` : `Moved ${name} to trash`, 8000, {
      label: 'Undo',
      onClick: () => restoreBoard(id, { open: !!wasOpen }),
    });
  });
  registerCommand({ id: 'app.trash', label: 'Open trash', icon: 'trash-2', run: () => { const b = document.getElementById('trash-btn'); if (b) openTrash(b); } });
  refreshTrashBadge();
}
