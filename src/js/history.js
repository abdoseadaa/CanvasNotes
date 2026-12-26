// Board-level undo and redo.
//
// Every change to a board goes through ctx.change(). History watches those
// calls and, once edits settle for a moment, stores a snapshot of the board's
// content. Undo puts the previous snapshot back and re-renders the view.
// Bursts of typing therefore undo as one step.
//
// Changes from another PC (sync) aren't steps. They're put on top of every
// older snapshot when it's needed, so undo never takes them back.

const SETTLE_MS = 500;
const LIMIT = 200;
const MERGES = 40; // each one holds a copy of the board; steps from before the oldest are dropped

/** The part of a board that undo restores. View position is left alone. */
function snapshot(board) {
  return JSON.stringify({ title: board.title, items: board.items, extra: board.extra || null });
}

export function createHistory(board) {
  const merges = []; // fn(content) => the content with another PC's changes
  let gone = 0; // merges no longer kept
  const take = () => ({ snap: snapshot(board), at: gone + merges.length });
  let current = take();
  let undoStack = [];
  let redoStack = [];
  let timer = null;

  function commit() {
    clearTimeout(timer);
    timer = null;
    const now = take();
    if (now.snap === current.snap) return;
    undoStack.push(current);
    if (undoStack.length > LIMIT) undoStack.shift();
    current = now;
    redoStack.length = 0;
  }

  function apply(step) {
    let data = JSON.parse(step.snap);
    for (const fn of merges.slice(step.at - gone)) data = fn(data);
    board.title = data.title;
    board.items = data.items;
    if (data.extra) board.extra = data.extra; else delete board.extra;
    return take();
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
      current = take();
    },
    /** The board now has another PC's changes: fn(content) does the same to an older state. Call commit() before changing it. */
    merged(fn) {
      merges.push(fn);
      if (merges.length > MERGES) {
        merges.shift();
        gone++;
        undoStack = undoStack.filter((x) => x.at >= gone);
        redoStack = redoStack.filter((x) => x.at >= gone);
      }
      current = take();
    },
    canUndo: () => undoStack.length > 0 || !!timer,
    canRedo: () => redoStack.length > 0,
    /** Returns true if something changed. */
    undo() {
      if (timer) commit();
      if (!undoStack.length) return false;
      redoStack.push(current);
      current = apply(undoStack.pop());
      return true;
    },
    redo() {
      if (timer) commit();
      if (!redoStack.length) return false;
      undoStack.push(current);
      current = apply(redoStack.pop());
      return true;
    },
    dispose() { clearTimeout(timer); },
  };
}
