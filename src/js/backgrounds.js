// Backgrounds behind the content area: what can be chosen and where the choice
// is kept. The layer and the picker are in features/backgrounds.js.
//
// A choice is { kind: 'pattern', id, strength } or { kind: 'image', file, dim,
// blur, page }, or { kind: 'none' } for a plain page. Choices are kept per
// view, or under `all` for every view: { all } or { tidy, space, ... }.
//   settings().background     every board
//   board.extra.background    one board; comes before the setting
//
// The patterns are drawn by tools/make-patterns.mjs; keep this list and
// tools/pattern-art.mjs the same.

import { settings } from './api.js';

export const VIEW_IDS = ['tidy', 'space', 'kanban', 'calendar', 'draw'];
export const PATTERNS = [
  { id: 'stationery', label: 'Stationery', view: 'tidy' },
  { id: 'library', label: 'Library', view: 'tidy' },
  { id: 'cafe', label: 'Café', view: 'tidy' },
  { id: 'garden', label: 'Garden', view: 'tidy' },
  { id: 'cats', label: 'Lazy cats', view: 'tidy' },
  { id: 'cosmos', label: 'Cosmos', view: 'space' },
  { id: 'zoo', label: 'Zoo', view: 'space' },
  { id: 'ocean', label: 'Deep sea', view: 'space' },
  { id: 'explorer', label: 'Explorer', view: 'space' },
  { id: 'ideas', label: 'Big ideas', view: 'space' },
  { id: 'workshop', label: 'Workshop', view: 'kanban' },
  { id: 'robots', label: 'Robots', view: 'kanban' },
  { id: 'arcade', label: 'Arcade', view: 'kanban' },
  { id: 'delivery', label: 'On the go', view: 'kanban' },
  { id: 'kitchen', label: 'Street food', view: 'kanban' },
  { id: 'celebrate', label: 'Celebrations', view: 'calendar' },
  { id: 'seasons', label: 'Four seasons', view: 'calendar' },
  { id: 'daynight', label: 'Day and night', view: 'calendar' },
  { id: 'travel', label: 'Holidays', view: 'calendar' },
  { id: 'music', label: 'Weekend', view: 'calendar' },
];

export const patternUrl = (id) => `patterns/${id}.svg`;

const num = (v, min, max, or) => (Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : or);

/** A stored choice with every value checked, or null. */
export function validBackground(b) {
  if (!b || typeof b !== 'object') return null;
  const page = typeof b.page === 'boolean' ? { page: b.page } : {};
  if (b.kind === 'none') return { kind: 'none' };
  if (b.kind === 'pattern' && PATTERNS.some((p) => p.id === b.id)) return { kind: 'pattern', id: b.id, strength: num(b.strength, 5, 100, 35), ...page };
  if (b.kind === 'image' && typeof b.file === 'string' && /^[\w-]{1,80}\.[a-z0-9]{1,8}$/i.test(b.file)) {
    return { kind: 'image', file: b.file, dim: num(b.dim, 0, 95, 45), blur: num(b.blur, 0, 40, 0), ...page };
  }
  return null;
}

/** Whether Tidy shows its text on a page of its own. Photos need it; patterns are faint enough. */
export const onPage = (b) => (typeof b.page === 'boolean' ? b.page : b.kind === 'image');

const storeOf = (board) => (board ? board.extra && board.extra.background : settings().background);

/** What is chosen for a view: on a board, or for every board (board = null). null: nothing. */
export function chosenFor(board, view) {
  const s = storeOf(board);
  if (!s || typeof s !== 'object') return null;
  return validBackground(s[view]) || validBackground(s.all);
}

/** true / false: one choice for every view or not. null when nothing is chosen. */
export function sameInAll(board) {
  const s = storeOf(board);
  if (!s || typeof s !== 'object' || !Object.keys(s).length) return null;
  return !VIEW_IDS.some((v) => s[v]);
}

/** The background a board shows in a view, or null for a plain page. */
export function backgroundFor(board, view) {
  const b = (board && chosenFor(board, view)) || chosenFor(null, view);
  return b && b.kind !== 'none' ? b : null;
}

/** Stores a choice (null clears it) for one view or all. The caller saves. */
export function choose(board, view, bg, all) {
  const old = storeOf(board);
  let next = {};
  if (all) next = bg ? { all: bg } : {};
  else {
    for (const v of VIEW_IDS) { const b = v === view ? bg : old && (validBackground(old[v]) || validBackground(old.all)); if (b) next[v] = b; }
  }
  const target = board ? (board.extra && typeof board.extra === 'object' ? board.extra : (board.extra = {})) : settings();
  if (Object.keys(next).length) target.background = next; else delete target.background;
}
