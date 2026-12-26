// Quick notes (Ctrl+Alt+N) arrive here from main/features/tray.js. The page
// adds them, so its own save queue writes the board and nothing races it.

import { api, settings, registerCommand } from '../api.js';
import { isViewOnly } from '../shared-boards.js';
import { newItem, placeBelow } from '../model.js';
import { flush, scheduleSave } from '../store.js';
import { toast } from '../ui.js';

async function inboxId() {
  const lib = api.library();
  const s = settings();
  if (s.inboxBoard && lib.boards.some((b) => b.id === s.inboxBoard)) return s.inboxBoard;
  const b = await api.createBoard({ title: 'Inbox', mode: 'tidy', open: false, extra: { icon: 'lucide:inbox' } });
  const meta = lib.boards.find((m) => m.id === b.id);
  if (meta) meta.icon = 'lucide:inbox';
  s.inboxBoard = b.id;
  await api.saveLibrary();
  api.refreshSidebar();
  return b.id;
}

function noteItem(board, text) {
  const it = newItem('text', { text, style: 'p' });
  Object.assign(it, placeBelow(board));
  return it;
}

/** Adds a note at the end of a board. Returns { ok, id, title }. */
export async function addQuickNote(text, boardId) {
  const lib = api.library();
  const id = boardId && lib.boards.some((b) => b.id === boardId) ? boardId : await inboxId();
  if (isViewOnly(id)) return { ok: false, error: 'You can only view that board. Pick another one.' };
  const open = api.board();
  if (open && open.id === id) {
    // Live: the board is on screen.
    const it = noteItem(open, text);
    open.items.push(it);
    api.change();
    api.rerender();
    return { ok: true, id, title: open.title || 'Untitled' };
  }
  await flush();
  const b = await window.cn.loadBoard(id);
  if (!b) return { ok: false, error: 'That board couldn\'t be opened.' };
  if (b.locked && !b.items) return { ok: false, error: `"${b.title || 'Untitled'}" is locked. Unlock it first, or pick another board.` };
  if (!Array.isArray(b.items)) b.items = [];
  const it = noteItem(b, text);
  b.items.push(it);
  scheduleSave(b);
  await flush();
  // If the board was opened while we wrote, its loaded copy may predate the note.
  const now = api.board();
  if (now && now.id === id && !now.items.some((x) => x.id === it.id)) {
    now.items.push({ ...it, ...placeBelow(now) });
    api.change();
    api.rerender();
  }
  return { ok: true, id, title: b.title || 'Untitled' };
}

export function setup() {
  window.cn.on('x:quick:add', async (req) => {
    let res;
    try {
      const text = String((req && req.text) || '');
      res = text.trim() ? await addQuickNote(text, req.boardId) : { ok: false, error: 'Write something first.' };
      if (res.ok) {
        const open = api.board();
        if (!open || open.id !== res.id || document.hidden) toast(`Note added to "${res.title}"`, 3000);
      }
    } catch (err) {
      console.error(err);
      res = { ok: false, error: 'Couldn\'t save the note.' };
    }
    window.cn.invoke('x:quick:reply', req && req.rid, res);
  });
  // The window was hidden to the tray: save now.
  window.cn.on('x:tray:flush', () => flush());

  window.cn.invoke('x:tray:setKeep', settings().keepInTray === true).catch(() => {});
  window.cn.invoke('x:quick:ready').catch(() => {});

  registerCommand({ id: 'app.quit', label: 'Quit CanvasNotes', icon: 'power', run: () => window.cn.invoke('x:tray:quit') });
  registerCommand({ id: 'app.quicknote', label: 'Quick note', icon: 'notebook-pen', keys: 'Ctrl+Alt+N', run: () => window.cn.invoke('x:quick:open') });
}
