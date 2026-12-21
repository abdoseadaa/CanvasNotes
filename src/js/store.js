// Debounced saving. Boards waiting to be written are kept by id, so a change
// to one board never drops a pending change to another.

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
      for (const b of boards) {
        const meta = lib.boards.find((m) => m.id === b.id);
        if (!meta) continue; // deleted meanwhile
        b.updatedAt = Date.now();
        await window.cn.saveBoard(b);
        meta.title = b.title;
        meta.updatedAt = b.updatedAt;
      }
      await window.cn.saveLibrary(lib);
    })
    .then(
      () => onStatus(pending.size ? 'saving' : 'saved'),
      (err) => { console.error(err); onStatus('error'); }
    );
  return chain;
}

export function saveLibrary() {
  chain = chain.then(() => window.cn.saveLibrary(lib)).catch((err) => console.error(err));
  return chain;
}
