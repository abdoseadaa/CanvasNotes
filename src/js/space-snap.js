// Snapping for the Space view: line up edges and centers with other cards.
// Everything here is in world units; the caller scales the threshold by zoom.

const X_EDGES = { l: (r) => r.x, c: (r) => r.x + r.w / 2, r: (r) => r.x + r.w };
const Y_EDGES = { t: (r) => r.y, m: (r) => r.y + r.h / 2, b: (r) => r.y + r.h };
const ALL_X = Object.values(X_EDGES);
const ALL_Y = Object.values(Y_EDGES);

/**
 * Snaps a moving rect to others.
 *   rect, others: { x, y, w, h }
 *   th: how close counts, in world units
 *   xs / ys: which of the moving rect's lines may snap ('l','c','r' / 't','m','b')
 * Returns { dx, dy, guides: [{ axis: 'x'|'y', at, from, to }] }.
 */
export function snapRect(rect, others, th, { xs = ['l', 'c', 'r'], ys = ['t', 'm', 'b'] } = {}) {
  const mx = xs.map((k) => X_EDGES[k](rect));
  const my = ys.map((k) => Y_EDGES[k](rect));
  let bx = null;
  let by = null;
  for (const o of others) {
    for (const f of ALL_X) {
      const t = f(o);
      for (const m of mx) { const d = t - m; if (Math.abs(d) <= th && (bx === null || Math.abs(d) < Math.abs(bx))) bx = d; }
    }
    for (const f of ALL_Y) {
      const t = f(o);
      for (const m of my) { const d = t - m; if (Math.abs(d) <= th && (by === null || Math.abs(d) < Math.abs(by))) by = d; }
    }
  }
  const dx = bx ?? 0;
  const dy = by ?? 0;
  const r = { x: rect.x + dx, y: rect.y + dy, w: rect.w, h: rect.h };
  const guides = [];
  if (bx !== null) collect(guides, 'x', xs.map((k) => X_EDGES[k](r)), r, others, ALL_X);
  if (by !== null) collect(guides, 'y', ys.map((k) => Y_EDGES[k](r)), r, others, ALL_Y);
  return { dx, dy, guides };
}

function collect(guides, axis, lines, r, others, edges) {
  for (const at of lines) {
    let from = axis === 'x' ? r.y : r.x;
    let to = axis === 'x' ? r.y + r.h : r.x + r.w;
    let hit = false;
    for (const o of others) {
      if (!edges.some((f) => Math.abs(f(o) - at) < 0.75)) continue;
      hit = true;
      from = Math.min(from, axis === 'x' ? o.y : o.x);
      to = Math.max(to, axis === 'x' ? o.y + o.h : o.x + o.w);
    }
    if (hit && !guides.some((g) => g.axis === axis && Math.abs(g.at - at) < 0.75)) guides.push({ axis, at, from, to });
  }
}

export const intersects = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Smallest rect around a list of rects, or null. */
export function unionRect(rects) {
  if (!rects.length) return null;
  let x1 = Infinity; let y1 = Infinity; let x2 = -Infinity; let y2 = -Infinity;
  for (const r of rects) {
    x1 = Math.min(x1, r.x); y1 = Math.min(y1, r.y);
    x2 = Math.max(x2, r.x + r.w); y2 = Math.max(y2, r.y + r.h);
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}
