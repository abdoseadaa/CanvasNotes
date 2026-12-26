// Changing a board that may not be the one on screen.

import { api } from './api.js';
import { flush, scheduleSave } from './store.js';
import { isViewOnly } from './shared-boards.js';
import { sayViewOnly } from './view-only.js';

/**
 * Runs fn(board) on a board and saves it: live (with undo) if it's open,
 * otherwise from its file. fn returns false to leave it alone.
 * Resolves with { board, open }, or null if nothing was changed, including
 * when the board is gone, locked, or someone else's that can only be viewed.
 */
export async function editBoard(id, fn) {
  if (isViewOnly(id)) { sayViewOnly(true); return null; }
  const live = () => { const b = api.board(); return b && b.id === id ? b : null; };
  const onScreen = (b) => {
    if (fn(b) === false) return null;
    api.change();
    api.rerender();
    return { board: b, open: true };
  };
  if (live()) return onScreen(live());
  await flush();
  if (!api.library().boards.some((m) => m.id === id)) return null;
  const b = await window.cn.loadBoard(id);
  if (live()) return onScreen(live()); // opened in the meantime
  if (!b || b.locked || !Array.isArray(b.items)) return null;
  if (fn(b) === false) return null;
  scheduleSave(b);
  await flush();
  // Opened while we wrote, from a copy read before that.
  const now = live();
  if (now && now !== b && (now.updatedAt || 0) < b.updatedAt) return onScreen(now);
  return { board: b, open: false };
}
