// Space: where a new card fits without covering the cards already there.

import { api } from './api.js';
import { estimateH } from './model.js';

/** A card's size as shown, or an estimate when it isn't on screen. */
export function sizeOf(it) {
  const el = document.querySelector(`.space .sitem[data-id="${CSS.escape(it.id)}"]`);
  return el ? { w: el.offsetWidth, h: el.offsetHeight } : { w: it.w, h: estimateH(it) };
}

/** The y, at or below `y`, where a w × h card at x covers nothing. `own` are the new cards themselves. */
export function freeTop({ x, y, w, h }, own) {
  const others = api.board().items.filter((it) => !own.includes(it) && it.type !== 'frame' && it.type !== 'arrow')
    .map((it) => ({ x: it.x, y: it.y, ...sizeOf(it) })).sort((a, b) => a.y - b.y);
  let top = y;
  for (const o of others) if (o.x < x + w + 12 && o.x + o.w + 12 > x && o.y < top + h && o.y + o.h + 12 > top) top = Math.round(o.y + o.h + 24);
  return top;
}
