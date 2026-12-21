// Putting results of the AI writing actions on the board (ai-write.js).

import { api } from '../api.js';
import { estimateH } from '../model.js';
import { place, undoToast } from '../ai-core.js';

const GAP = 20;
const bottom = (it) => (it.y || 0) + estimateH(it);

/** Records the change, redraws without losing the scroll position, and shows `reveal`. */
export function commit(done, reveal = null) {
  const old = document.querySelector('#view .tidy-scroll');
  const top = old ? old.scrollTop : 0;
  api.change();
  api.rerender();
  const now = document.querySelector('#view .tidy-scroll');
  if (now) {
    now.scrollTop = top;
    const row = reveal && now.querySelector(`[data-id="${CSS.escape(reveal.id)}"]`);
    if (row) row.scrollIntoView({ block: 'nearest' });
  }
  if (done) undoToast(done);
}

/**
 * Moves freshly placed items to a free spot in Space: where they are, else
 * beside the anchor, else further along. Items marked `auto` make room
 * themselves when Space draws them, so they don't count.
 */
function findRoom(board, made, anchor, above) {
  const ids = new Set(made);
  const x = Math.min(...made.map((it) => it.x));
  const y = Math.min(...made.map((it) => it.y));
  const w = Math.max(...made.map((it) => it.x + it.w)) - x;
  const height = Math.max(...made.map(bottom)) - y;
  const others = board.items.filter((it) => !ids.has(it) && !it.auto && it.type !== 'arrow' && it.type !== 'frame' && !(above && it === anchor));
  const hit = (px, py) => others.find((o) => px < (o.x || 0) + (o.w || 0) + 8 && (o.x || 0) < px + w + 8 && py < bottom(o) + 8 && (o.y || 0) < py + height + 8);
  let to = [x, y];
  if (hit(...to)) {
    const side = [(anchor.x || 0) + (anchor.w || 0) + 24, anchor.y || 0];
    if (!hit(...side)) to = side;
    else {
      for (let i = 0, o = hit(...to); o && i < 500; i++, o = hit(...to)) to = [x, above ? (o.y || 0) - height - GAP : bottom(o) + GAP];
    }
  }
  for (const it of made) {
    it.x = Math.round(it.x + to[0] - x);
    it.y = Math.round(it.y + to[1] - y);
  }
}

/** The item a result goes next to: last or first in Tidy, lowest or highest in Space. */
function anchorOf(board, items, where) {
  if (api.mode() === 'space') {
    return where === 'after' ? items.reduce((a, b) => (bottom(b) > bottom(a) ? b : a)) : items.reduce((a, b) => ((b.y || 0) < (a.y || 0) ? b : a));
  }
  const order = [...items].sort((a, b) => board.items.indexOf(a) - board.items.indexOf(b));
  return where === 'after' ? order[order.length - 1] : order[0];
}

/** Adds `made` 'after' or 'before' `items`. Call commit() afterwards. */
export function addNear(board, items, made, where = 'after') {
  const anchor = anchorOf(board, items, where);
  place(board, made, where === 'before' ? { before: anchor } : { after: anchor });
  if (where === 'before' && anchor.auto) {
    // The anchor moves down by itself, so the new items take its place.
    const up = Math.min(...made.map((it) => it.y));
    for (const it of made) { it.y += (anchor.y || 0) - up; it.auto = true; }
    return;
  }
  findRoom(board, made, anchor, where === 'before');
}

/** Adds `made` at the top of the page (under a title heading), and above everything in Space. */
export function addOnTop(board, made) {
  const visible = board.items.filter((it) => it.type !== 'arrow');
  const highest = visible.reduce((a, b) => ((b.y || 0) < (a.y || 0) ? b : a));
  place(board, made, { before: highest });
  board.items = board.items.filter((it) => !made.includes(it));
  const first = board.items[0];
  board.items.splice(first && first.type === 'text' && first.style === 'h1' ? 1 : 0, 0, ...made);
}

/** Adds copies of cards below the originals, in the same arrangement. */
export function addCopies(board, items, made) {
  if (api.mode() !== 'space' || made.length < 2) { addNear(board, items, made, 'after'); return; }
  const top = Math.min(...items.map((it) => it.y || 0));
  const dy = Math.max(...items.map(bottom)) - top + 24;
  for (const it of made) it.y = Math.round((it.y || 0) + dy);
  const last = Math.max(...items.map((it) => board.items.indexOf(it)));
  board.items.splice(last + 1, 0, ...made);
  findRoom(board, made, { x: Math.min(...items.map((it) => it.x || 0)), y: top, w: Math.max(...items.map((it) => (it.x || 0) + (it.w || 0))) - Math.min(...items.map((it) => it.x || 0)) }, false);
}
