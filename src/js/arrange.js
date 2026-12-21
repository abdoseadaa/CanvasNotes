// Finds room for new cards in Space.

import { estimateH } from './model.js';

/**
 * Lays new cards out in columns from (x, y), then moves them all right until
 * none of them covers one of the `others` already on the board.
 */
export function arrange(items, x, y, others) {
  const wide = Math.max(...items.map((it) => it.w));
  others = others.filter((it) => it.type !== 'arrow' && it.type !== 'frame' && !items.includes(it)).map((it) => ({ x: it.x || 0, y: it.y || 0, w: it.w || 0, h: estimateH(it) }));
  let dx = 0;
  let cy = y;
  let first = true;
  const heights = items.map((it) => {
    delete it.h;
    return estimateH(it) * (it.type === 'text' ? 1.05 : 1);
  });
  // One column for a summary; a full article comes out a little wider than tall.
  const column = Math.max(1200, Math.sqrt(heights.reduce((n, h) => n + h, 0) * wide * 0.7));
  const rects = items.map((it, i) => {
    const h = heights[i];
    if (!first && cy + h > y + column) { dx += wide + 32; cy = y; }
    first = false;
    const r = { it, dx, dy: cy - y, h };
    cy += h + 16;
    return r;
  });
  let x0 = x;
  for (let i = 0; i < 60; i++) {
    const hits = others.filter((o) => rects.some((r) => x0 + r.dx < o.x + o.w + 12 && x0 + r.dx + r.it.w + 12 > o.x && y + r.dy < o.y + o.h + 12 && y + r.dy + r.h + 12 > o.y));
    if (!hits.length) break;
    x0 = Math.max(x0 + 24, Math.min(...hits.map((o) => o.x + o.w)) + 24);
  }
  for (const r of rects) { r.it.x = Math.round(x0 + r.dx); r.it.y = Math.round(y + r.dy); }
}
