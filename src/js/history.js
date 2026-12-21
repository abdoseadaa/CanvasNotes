// Board-level undo and redo.
//
// Every change to a board goes through ctx.change(). History watches those
// calls and, once edits settle for a moment, stores a snapshot of the board's
// content. Undo puts the previous snapshot back and re-renders the view.
// Bursts of typing therefore undo as one step.

const SETTLE_MS = 500;
const LIMIT = 200;

/** The part of a board that undo restores. View position is left alone. */
function snapshot(board) {
  return JSON.stringify({ title: board.title, items: board.items, extra: board.extra || null });
}

export function createHistory(board) {
  let current = snapshot(board);
  const undoStack = [];
  const redoStack = [];
  let timer = null;

  function commit() {
    clearTimeout(timer);
    timer = null;
    const snap = snapshot(board);
    if (snap === current) return;
    undoStack.push(current);
    if (undoStack.length > LIMIT) undoStack.shift();
    current = snap;
    redoStack.length = 0;
  }

  function apply(snap) {
    const data = JSON.parse(snap);
    board.title = data.title;
    board.items = data.items;
    if (data.extra) board.extra = data.extra; else delete board.extra;
  }

  return {
    /** Called on every change; snapshots once things settle. */
    record() {
      clearTimeout(timer);
      timer = setTimeout(commit, SETTLE_MS);
    },
    /** Snapshot right now, e.g. just before a big change like a delete. */
    commit,
    /**
     * Takes in changes a view makes on its own while it renders (like Space
     * nudging cards down once it knows their heights) without making an undo
     * step. Otherwise undoing to a state the view adjusts again would get stuck.
     */
    absorb() {
      clearTimeout(timer);
      timer = null;
      current = snapshot(board);
    },
    canUndo: () => undoStack.length > 0 || !!timer,
    canRedo: () => redoStack.length > 0,
    /** Returns true if something changed. */
    undo() {
      if (timer) commit();
      if (!undoStack.length) return false;
      redoStack.push(current);
      current = undoStack.pop();
      apply(current);
      return true;
    },
    redo() {
      if (timer) commit();
      if (!redoStack.length) return false;
      undoStack.push(current);
      current = redoStack.pop();
      apply(current);
      return true;
    },
    dispose() { clearTimeout(timer); },
  };
}
