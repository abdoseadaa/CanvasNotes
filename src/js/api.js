// Shared app API so features can work together without reaching into app.js.
//
// app.js fills in the functions on `api` at startup. Feature modules import
// `api` and call it, e.g. api.openBoard(id, { reveal: itemId }).
//
// Commands are actions with a name, shown in the command palette (Ctrl+K)
// and optionally bound to a shortcut. Register them from any module:
//   registerCommand({ id: 'export.pdf', label: 'Export board as PDF', icon: 'file-down', run: () => ... })

export const api = {
  /** The library: { boards: [{ id, title, updatedAt, ... }], settings, ... } */
  library: () => null,
  /** The open board object (live; mutate it and call api.change()). */
  board: () => null,
  /** Current view: 'tidy' | 'space' | 'kanban' | 'calendar' | 'draw'. */
  mode: () => 'tidy',
  /** Mark the open board as changed (saves and records undo). */
  change: () => {},
  /** Make what changed so far an undo step now, instead of once typing settles. */
  commit: () => {},
  /** Re-render the current view from the board data. */
  rerender: () => {},
  /** Open a board. opts.reveal = item id to scroll to and highlight; opts.draw = drawing to open in the Draw view. */
  openBoard: async (_id, _opts) => {},
  /** Id of the board on screen, also when it's locked and board() is null. */
  openId: () => null,
  /** Save a board with a password and put it away until it's unlocked. False if it couldn't be saved. */
  lockBoard: async (_id) => false,
  /** Swap the open board's { title, items, extra } as one undo step. */
  replaceContent: (_content) => {},
  /** Put another PC's changes into the open board: fn(content) => merged content (features/sync.js). */
  mergeContent: (_fn, _mark) => {},
  /** Create a board. opts: { title, items, mode, open = true }. Returns the board. */
  createBoard: async (_opts) => null,
  /**
   * Load any board's data without opening it (read-only use). board.locked is
   * set for a board with a password: don't store its notes anywhere else. While
   * it's locked there are no items.
   */
  loadBoard: async (_id) => null,
  accessChanged: (_id) => {}, // this person's role on a shared board changed
  /** Switch view of the open board. */
  setMode: (_mode) => {},
  /** Re-draw the sidebar (after changing library metadata). */
  refreshSidebar: () => {},
  /** Move a board to the trash (the toast offers Undo). elsewhere: another PC deleted it. */
  deleteBoard: async (_id, _opts) => {},
  /** Save library metadata (boards list, settings). */
  saveLibrary: async () => {},
  /** Insert items into the current view at the usual place. */
  insertItems: (_items, _clientPoint) => {},
  undo: () => {},
  redo: () => {},
};

const commands = new Map();
const listeners = new Set();

const VIEW_ICONS = { tidy: 'layout-list', space: 'layout-grid', kanban: 'square-kanban', calendar: 'calendar-days', draw: 'pen-tool' };

/** The icon of a view; a board without an icon of its own shows it (meta.mode in the library). */
export const viewIcon = (mode) => (Object.hasOwn(VIEW_ICONS, mode) ? VIEW_ICONS[mode] : 'file-text');

export function registerCommand(cmd) {
  commands.set(cmd.id, cmd);
  listeners.forEach((fn) => fn());
}

export function getCommands() {
  return [...commands.values()];
}

export function onCommandsChanged(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Things features can insert, listed in the Tidy "/" menu and the Space
// toolbar's "More" menu. run() returns the new items (or null to cancel); the
// view places them.
//   registerInsert({ id: 'link', label: 'Web link', icon: 'link', kw: 'url website',
//                    slash: true, toolbar: true, run: async ({ rect, mode }) => [item] })
// focus: true puts the caret in the new item in Tidy.
const inserts = [];

export function registerInsert(ins) {
  const i = inserts.findIndex((x) => x.id === ins.id);
  if (i >= 0) inserts[i] = ins; else inserts.push(ins);
}

/** where: 'slash' | 'toolbar' */
export function getInserts(where) {
  return inserts.filter((x) => !where || x[where] !== false);
}

/** App-wide settings live in library.settings. */
export function settings() {
  const lib = api.library();
  if (!lib) return {};
  if (!lib.settings || typeof lib.settings !== 'object') lib.settings = {};
  return lib.settings;
}

// Simple event bus for cross-feature notifications.
// Events used so far: 'board:opened' (board), 'board:changed' (board),
// 'library:changed' (library), 'view:rendered' ({ mode, board }),
// 'tag:clicked' (tag, lower-cased without '#'; from rich.js),
// 'board:trashed' ({ id, meta, wasOpen, elsewhere }), 'board:restored' ({ id }),
// 'board:locked' ({ id }): the open board was put away; close anything that shows its notes
// 'space:view' ({ x, y, z }): the canvas moved or zoomed
// 'page:close': pages over the board area should close
// 'tasks:changed' (a task was changed from outside the view)
// 'drawing:changed' ({ id, from }): a drawing of the open board changed; from: the card it changed on
// 'drawings:elsewhere' ([board ids]): drawings on other boards changed
// 'draw:show' (item id): the Draw view should show this drawing
const bus = new Map();
export function on(event, fn) {
  if (!bus.has(event)) bus.set(event, new Set());
  bus.get(event).add(fn);
  return () => bus.get(event).delete(fn);
}
export function emit(event, data) {
  const set = bus.get(event);
  if (set) set.forEach((fn) => { try { fn(data); } catch (err) { console.error(err); } });
}

// ---------- typed shortcuts in Tidy ----------

const lineShortcuts = [];

/**
 * Turns a plain line into other blocks as you type, e.g. ``` into a code block.
 * fn(text, how) => new items, or null. how: 'input' after typing, 'enter' when
 * Enter is pressed at the end of the line.
 */
export function registerLineShortcut(fn) { lineShortcuts.push(fn); }

export function lineShortcut(text, how) {
  for (const fn of lineShortcuts) {
    const items = fn(text, how);
    if (items && items.length) return items;
  }
  return null;
}

// ---------- item actions and settings rows ----------

const itemActions = [];

/**
 * fn(items, { mode, board }) => menu entries for these items (or [] / null).
 * Space shows them behind a sparkles button in the selection bar, Tidy in each
 * block's menu. Called often while the selection changes, so keep it cheap.
 * An entry with `top: true` comes before everything else in the menu.
 */
export function registerItemActions(fn) { itemActions.push(fn); }

export function getItemActions(items, info = {}) {
  const all = itemActions.flatMap((fn) => {
    try { return fn(items, info) || []; } catch (err) { console.error(err); return []; }
  });
  const top = all.filter((a) => a.top);
  return top.length && top.length < all.length ? [...top, 'sep', ...all.filter((a) => !a.top)] : all;
}

/** For a media file that isn't in the library. With sync on it may still be on the PC it was added on. */
export const fileMissing = (what) => (fileMissing.synced ? `${what} is on another PC` : `${what} file not found`);

const boardMenu = [];

/** fn(meta) => menu entries for a board (its library entry), shown in the sidebar's board menu. */
export function registerBoardMenu(fn) { boardMenu.push(fn); }
export const getBoardMenu = (meta) => boardMenu.flatMap((fn) => {
  try { return fn(meta) || []; } catch (err) { console.error(err); return []; }
});

const sections = [];

/**
 * A card on the Settings page (features/settings.js):
 *   { tab, id, title, hint, order, render: () => nodes, find: () => [{ label, hint, kw }] }
 * tab: general | look | editing | planning | privacy. find lists what the search
 * should turn up, with the labels exactly as they are shown; without it, the
 * labels are read from what render() returns.
 */
export function registerSettings(s) {
  const find = s.find || (() => {
    const rows = [s.render()].flat(9).filter((n) => n && n.querySelectorAll);
    return rows.flatMap((n) => [n, ...n.querySelectorAll('*')]).filter((n) => n.classList.contains('set-label')).map((n) => ({
      label: n.textContent.trim(), hint: n.nextElementSibling && n.nextElementSibling.classList.contains('set-hint') ? n.nextElementSibling.textContent : '', kw: s.kw || '',
    }));
  });
  sections.push({ order: 50, ...s, find });
}
export const getSettings = (tab) => sections.filter((s) => s.tab === tab).sort((a, b) => a.order - b.order);

const settingsTabs = new Map();

/** A feature that fills a Settings tab itself: { mount: (body, opts) => cleanup, find: () => [{ label, hint, kw }] }. */
export function registerSettingsTab(id, t) { settingsTabs.set(id, t); }
export const getSettingsTab = (id) => settingsTabs.get(id) || null;
