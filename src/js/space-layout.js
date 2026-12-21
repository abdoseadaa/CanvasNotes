// Layout for cards on the Space canvas: free spots, grids and mind-map trees.
// Plain geometry on { x, y, w, h } boxes in world units; nothing here touches
// the board or the page.

import { intersects } from './space-snap.js';

export const GAP = 20; // between cards in a grid
const LEAF_GAP = 14; // between ideas in a tree
const BRANCH_GAP = 34; // between branches
export const COL_GAP = 64; // from a card to its ideas
const ROOT_GAP = 104; // from the center to its branches, where arrows fan out more

export const centerOf = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
export const contains = (r, p) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;

const flip = (r) => ({ x: r.y, y: r.x, w: r.h, h: r.w });

/** The value nearest 0 that lies in none of the open intervals, or null. */
function nearestOutside(intervals) {
  let lo = 0;
  let hi = 0;
  const list = intervals.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [a, b] of list) {
    const last = merged[merged.length - 1];
    if (last && a < last[1]) last[1] = Math.max(last[1], b); else merged.push([a, b]);
  }
  const over = merged.find(([a, b]) => a < 0 && b > 0);
  if (over) [lo, hi] = over;
  const v = -lo <= hi ? lo : hi;
  return Number.isFinite(v) ? v : null;
}

/**
 * The smallest move that takes `block` clear of `others`, as { dx, dy }. With
 * `dir`, moving further out counts double, so ideas stay near their card.
 *   pad   space to keep around the block
 *   dir   'r' | 'l' | 'd' | 'u': it may only move that way along that axis
 *         (and freely along the other one)
 *   within  a box it has to stay inside of
 *   extra   (dx, dy) => how much worse a spot is than its distance says
 * Returns null only when there is no room inside `within`.
 */
export function findSpot(block, others, { pad = GAP, dir = null, within = null, extra = null } = {}) {
  if (dir === 'd' || dir === 'u') {
    const s = findSpot(flip(block), others.map(flip), { pad, dir: dir === 'd' ? 'r' : 'l', within: within && flip(within), extra: extra && ((dx, dy) => extra(dy, dx)) });
    return s && { dx: s.dy, dy: s.dx };
  }
  const xs = [0];
  for (const o of others) xs.push(o.x + o.w + pad - block.x, o.x - pad - block.w - block.x);
  let min = dir === 'r' ? 0 : -Infinity;
  let max = dir === 'l' ? 0 : Infinity;
  if (within) {
    min = Math.max(min, within.x + pad - block.x);
    max = Math.min(max, within.x + within.w - pad - block.w - block.x);
    xs.push(min, max);
  }
  const tries = [...new Set(xs)]
    .filter((dx) => Number.isFinite(dx) && dx >= min && dx <= max)
    .sort((a, b) => Math.abs(a) - Math.abs(b));
  const k = dir ? 2 : 1;
  let best = null;
  for (const dx of tries) {
    if (best && Math.abs(dx) * k >= best.cost) break;
    const x = block.x + dx;
    const taken = within
      ? [[-Infinity, within.y + pad - block.y], [within.y + within.h - pad - block.h - block.y, Infinity]] : [];
    for (const o of others) {
      if (x < o.x + o.w + pad && o.x < x + block.w + pad) taken.push([o.y - pad - block.y - block.h, o.y + o.h + pad - block.y]);
    }
    const dy = nearestOutside(taken);
    if (dy === null) continue;
    const cost = Math.abs(dx) * k + Math.abs(dy) + (extra ? extra(dx, dy) : 0);
    if (!best || cost < best.cost) best = { dx, dy, cost };
  }
  return best && { dx: Math.round(best.dx), dy: Math.round(best.dy) };
}

/**
 * For findSpot's `extra`: makes spots worse when arrows from `card` to the
 * block (out to side `dir`) would run across other cards.
 */
export function clearLane(card, block, dir, others) {
  return (dx, dy) => {
    const b = { ...block, x: block.x + dx, y: block.y + dy };
    const flat = dir === 'r' || dir === 'l';
    const [p, q] = flat ? [card, b] : [flip(card), flip(b)];
    const out = dir === 'r' || dir === 'd';
    const x = out ? p.x + p.w : q.x + q.w;
    const y = Math.min(p.y, q.y);
    const lane = { x, y, w: (out ? q.x : p.x) - x, h: Math.max(p.y + p.h, q.y + q.h) - y };
    return others.filter((o) => intersects(flat ? o : flip(o), lane)).length * 400;
  };
}

/** The four edges of a box as obstacles, so a block ends up wholly inside or outside. */
export function walls(r) {
  return [
    { x: r.x, y: r.y, w: r.w, h: 0 }, { x: r.x, y: r.y + r.h, w: r.w, h: 0 },
    { x: r.x, y: r.y, w: 0, h: r.h }, { x: r.x + r.w, y: r.y, w: 0, h: r.h },
  ];
}

/** Indexes of boxes the way you'd read them: rows from the top, each from the left. */
export function readingOrder(rects) {
  const left = rects.map((r, i) => ({ r, i })).sort((a, b) => a.r.y - b.r.y || a.r.x - b.r.x);
  const out = [];
  while (left.length) {
    const first = left[0].r;
    const row = left.filter(({ r }) => r.y <= first.y + first.h / 2);
    row.sort((a, b) => a.r.x - b.r.x || a.r.y - b.r.y);
    for (const k of row) { out.push(k.i); left.splice(left.indexOf(k), 1); }
  }
  return out;
}

// ---------- grid ----------

const sums = (list, gap) => { let at = 0; return list.map((v) => { const a = at; at += v + gap; return a; }); };
const span = (list, gap) => list.reduce((n, v) => n + v, 0) + gap * Math.max(0, list.length - 1);

/** Rows and columns, each as big as its biggest card. */
function rowGrid(sizes, cols, gapX, gapY) {
  const cw = Array(cols).fill(0);
  const rh = Array(Math.ceil(sizes.length / cols)).fill(0);
  sizes.forEach((s, i) => {
    cw[i % cols] = Math.max(cw[i % cols], s.w);
    const r = Math.floor(i / cols);
    rh[r] = Math.max(rh[r], s.h);
  });
  const xs = sums(cw, gapX);
  const ys = sums(rh, gapY);
  return { pos: sizes.map((_, i) => ({ x: xs[i % cols], y: ys[Math.floor(i / cols)] })), w: span(cw, gapX), h: span(rh, gapY) };
}

/** Columns only: each card goes under the shortest one. Better when heights differ a lot. */
function columnGrid(sizes, cols, gapX, gapY) {
  const cw = Array(cols).fill(0);
  const ch = Array(cols).fill(0);
  const put = sizes.map((s) => {
    const c = ch.indexOf(Math.min(...ch));
    const y = ch[c];
    ch[c] += s.h + gapY;
    cw[c] = Math.max(cw[c], s.w);
    return { c, y };
  });
  const xs = sums(cw, gapX);
  return { pos: put.map((p) => ({ x: xs[p.c], y: p.y })), w: span(cw, gapX), h: Math.max(...ch) - gapY };
}

/**
 * Arranges boxes in a grid, in order. Picks the number of columns that comes
 * out compact and close to `ratio` (width to height).
 * Returns { pos: [{ x, y }], w, h } from 0, 0.
 */
export function gridLayout(sizes, { gapX = GAP, gapY = GAP, ratio = 1.4, maxW = Infinity } = {}) {
  let best = null;
  const most = Math.min(sizes.length, Math.ceil(Math.sqrt(sizes.length)) * 2);
  for (let c = 1; c <= most; c++) {
    for (const [make, k] of [[rowGrid, 0.8], [columnGrid, 1]]) {
      const g = make(sizes, c, gapX, gapY);
      if (c > 1 && g.w > maxW) continue;
      const off = g.w / Math.max(1, g.h) / ratio;
      const score = g.w * g.h * k * Math.max(off, 1 / off) ** 0.7;
      if (!best || score < best.score) best = { ...g, score };
    }
  }
  return best || { pos: [], w: 0, h: 0 };
}

// ---------- mind-map tree ----------
//
// A node is { id, w, h, kids: [node] }.

const gapAfter = (a, b) => (b ? (a.kids.length || b.kids.length ? BRANCH_GAP : LEAF_GAP) : 0);
const stackH = (nodes) => nodes.reduce((n, k, i) => n + treeH(k) + gapAfter(k, nodes[i + 1]), 0);
const treeH = (n) => Math.max(n.h, n.kids.length ? stackH(n.kids) : 0);

/**
 * Lays nodes and everything below them out to one side of a point: 'r' or 'l'.
 * Each level is a column, lined up on the edge that faces the center.
 * Returns [{ id, x, y, w, h }] centered on y = 0.
 */
export function sideLayout(nodes, dir, gap = COL_GAP) {
  const widths = [];
  const measure = (list, d) => list.forEach((n) => { widths[d] = Math.max(widths[d] || 0, n.w); measure(n.kids, d + 1); });
  measure(nodes, 0);
  const xs = [gap];
  widths.forEach((w, d) => { xs[d + 1] = xs[d] + w + COL_GAP; });
  const out = [];
  const put = (list, top, d) => {
    let y = top;
    list.forEach((n, i) => {
      const hh = treeH(n);
      out.push({ id: n.id, x: Math.round(dir === 'r' ? xs[d] : -xs[d] - n.w), y: Math.round(y + (hh - n.h) / 2), w: n.w, h: n.h });
      if (n.kids.length) put(n.kids, y + (hh - stackH(n.kids)) / 2, d + 1);
      y += hh + gapAfter(n, list[i + 1]);
    });
  };
  put(nodes, -stackH(nodes) / 2, 0);
  return out;
}

/** The same for one row of cards below ('d') or above ('u') a point, centered on x = 0. */
export function rowLayout(nodes, dir, gap = COL_GAP) {
  let x = -span(nodes.map((n) => n.w), GAP) / 2;
  return nodes.map((n) => {
    const r = { id: n.id, x: Math.round(x), y: dir === 'd' ? gap : -gap - n.h, w: n.w, h: n.h };
    x += n.w + GAP;
    return r;
  });
}

/** Splits branches in order into right and left so both sides are about equally tall. */
export function splitSides(nodes) {
  let best = { at: nodes.length, diff: Infinity };
  for (let at = 1; at <= nodes.length; at++) {
    const diff = Math.abs(stackH(nodes.slice(0, at)) - stackH(nodes.slice(at)));
    if (diff < best.diff) best = { at, diff };
  }
  return { r: nodes.slice(0, best.at), l: nodes.slice(best.at) };
}

/**
 * Both sides of a mind map around a center box.
 * Returns { r: [box], l: [box] } in the same coordinates as `center`.
 */
export function mapLayout(center, sides) {
  const mid = centerOf(center);
  const shift = (list, x) => list.map((b) => ({ ...b, x: Math.round(b.x + x), y: Math.round(b.y + mid.y) }));
  return {
    r: shift(sideLayout(sides.r, 'r', ROOT_GAP), center.x + center.w),
    l: shift(sideLayout(sides.l, 'l', ROOT_GAP), center.x),
  };
}
