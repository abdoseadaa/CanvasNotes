// Debounced saving. Boards waiting to be written are kept by id, so a change
// to one board never drops a pending change to another.

import { toast } from './ui.js';

const pending = new Map();
let timer = null;
let chain = Promise.resolve();
let lib = null;
let onStatus = () => {};

export function initStore(library, statusCallback) {
  lib = library;
  onStatus = statusCallback;
}

export function scheduleSave(board) {
  if (!board) return;
  pending.set(board.id, board);
  onStatus('saving');
  clearTimeout(timer);
  timer = setTimeout(flush, 450);
}

export function flush() {
  clearTimeout(timer);
  timer = null;
  if (!pending.size) return chain;
  const boards = [...pending.values()];
  pending.clear();
  chain = chain
    .then(async () => {
      let failed = null;
      for (const b of boards) {
        const meta = lib.boards.find((m) => m.id === b.id);
        if (!meta) continue; // deleted meanwhile
        b.updatedAt = Date.now();
        try { await window.cn.saveBoard(b); } catch (err) {
          // A copy from before the board locked itself can't be saved, now or later.
          if (/board-locked/.test(err && err.message)) { toast(`"${b.title || 'Untitled'}" is locked, so a late change to it wasn't saved.`, 8000); continue; }
          if (!pending.has(b.id)) pending.set(b.id, b); // the next save tries again
          failed = err;
          continue;
        }
        meta.title = b.title;
        meta.updatedAt = b.updatedAt;
      }
      await window.cn.saveLibrary(lib);
      if (failed) throw failed;
    })
    .then(
      () => onStatus(pending.size ? 'saving' : 'saved'),
      (err) => { console.error(err); onStatus('error'); }
    );
  return chain;
}

/** Still waiting to be written, e.g. because the last save failed. */
export const isUnsaved = (id) => pending.has(id);

export function saveLibrary() {
  chain = chain.then(() => window.cn.saveLibrary(lib)).catch((err) => console.error(err));
  return chain;
}
