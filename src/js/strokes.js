// Drawing strokes: how they look, pen tools and the eraser's hit test.
// Shared by the Space draw tool and Tidy drawing pads.
//
// A stroke is { color, size, pts: [[x, y], ...] } plus, optionally:
//   tool: 'highlighter'   wide, see-through marker
//   w: [width, ...]       one width per point, from pen pressure
// Strokes without those fields (older drawings) render as before.

import { h, svgEl, round1 } from './dom.js';
import { icon } from './icons.js';
import { pen, penVar, strokePath } from './model.js';

export const PEN_TOOLS = [
  { tool: 'pen', icon: 'pen-line', label: 'Pen' },
  { tool: 'highlighter', icon: 'highlighter', label: 'Highlighter' },
  { tool: 'eraser', icon: 'eraser', label: 'Eraser (removes whole strokes)' },
];

const HL_OPACITY = 0.32;

/** Width of a highlighter made from a pen size (2, 4, 8 → 13, 18, 28). */
export const hlWidth = (size) => Math.round((size || 4) * 2.5 + 8);

/** The widest the stroke gets, in its own units. */
export function strokeWidth(st) {
  if (st.tool === 'highlighter') return hlWidth(st.size);
  if (hasWidths(st)) return Math.max(...st.w);
  return st.size || 4;
}

const hasWidths = (st) => st.tool !== 'highlighter' && Array.isArray(st.w) && st.w.length === st.pts.length && st.pts.length > 0;

/** New stroke data for the current pen. `pressure` adds per-point widths. */
export function newStroke(pressure) {
  const st = { color: pen.color, size: pen.size, pts: [] };
  if (pen.tool === 'highlighter') st.tool = 'highlighter';
  else if (pressure) st.w = [];
  return st;
}

/**
 * Adds a point to a stroke. For pen input, width follows pressure, smoothed
 * so the line doesn't flicker. Mouse and touch keep a constant width.
 */
export function addPoint(st, x, y, ev) {
  st.pts.push([round1(x), round1(y)]);
  if (!Array.isArray(st.w)) return;
  const raw = ev && ev.pointerType === 'pen' && ev.pressure > 0 ? ev.pressure : 0.5;
  const prev = st.cnP == null ? raw : st.cnP;
  const p = prev * 0.6 + raw * 0.4;
  Object.defineProperty(st, 'cnP', { value: p, writable: true, enumerable: false, configurable: true });
  st.w.push(round1((st.size || 4) * (0.3 + 1.4 * Math.max(0.12, p))));
}

export function strokeEl(st) {
  const p = svgEl('path', { 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  paintStroke(p, st);
  return p;
}

/** (Re)draws a stroke's path element, e.g. while it is being drawn. */
export function paintStroke(p, st) {
  const col = penVar(st.color);
  if (hasWidths(st)) {
    p.setAttribute('d', outlinePath(st.pts, st.w));
    p.setAttribute('fill', 'currentColor');
    p.removeAttribute('stroke-width');
    p.style.color = col;
    p.style.stroke = 'none';
    return;
  }
  p.setAttribute('d', strokePath(st.pts));
  p.setAttribute('fill', 'none');
  p.setAttribute('stroke-width', strokeWidth(st));
  p.style.stroke = col;
  if (st.tool === 'highlighter') {
    p.setAttribute('stroke-opacity', HL_OPACITY);
    p.classList.add('hl-stroke');
  }
}

// ---------- variable width ----------

function smoothThrough(pts) {
  let d = '';
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2;
    const my = (pts[i][1] + pts[i + 1][1]) / 2;
    d += ` Q${f1(pts[i][0])} ${f1(pts[i][1])} ${f1(mx)} ${f1(my)}`;
  }
  const l = pts[pts.length - 1];
  return `${d} L${f1(l[0])} ${f1(l[1])}`;
}
const f1 = (v) => Math.round(v * 10) / 10;

/** A filled outline around the points, `ws[i]` wide at each point, with round ends. */
export function outlinePath(pts, ws) {
  const n = pts.length;
  if (!n) return '';
  const r0 = Math.max(0.3, ws[0] / 2);
  if (n === 1) {
    const [x, y] = pts[0];
    return `M${f1(x - r0)} ${f1(y)} a${f1(r0)} ${f1(r0)} 0 1 0 ${f1(r0 * 2)} 0 a${f1(r0)} ${f1(r0)} 0 1 0 ${f1(-r0 * 2)} 0Z`;
  }
  const left = [];
  const right = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(n - 1, i + 1)];
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    dx /= len; dy /= len;
    const r = Math.max(0.3, ws[i] / 2);
    left.push([pts[i][0] - dy * r, pts[i][1] + dx * r]);
    right.push([pts[i][0] + dy * r, pts[i][1] - dx * r]);
  }
  const rn = Math.max(0.3, ws[n - 1] / 2);
  const rb = right.slice().reverse();
  return `M${f1(left[0][0])} ${f1(left[0][1])}${smoothThrough(left)}`
    + ` A${f1(rn)} ${f1(rn)} 0 0 0 ${f1(rb[0][0])} ${f1(rb[0][1])}`
    + `${smoothThrough(rb)} A${f1(r0)} ${f1(r0)} 0 0 0 ${f1(left[0][0])} ${f1(left[0][1])}Z`;
}

// ---------- eraser ----------

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** True if a circle of radius r at (x, y) touches the stroke. */
export function strokeHit(st, x, y, r) {
  const pts = st.pts || [];
  if (!pts.length) return false;
  const reach = r + strokeWidth(st) / 2;
  if (pts.length === 1) return Math.hypot(x - pts[0][0], y - pts[0][1]) <= reach;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (Math.min(a[0], b[0]) - reach > x || Math.max(a[0], b[0]) + reach < x) continue;
    if (Math.min(a[1], b[1]) - reach > y || Math.max(a[1], b[1]) + reach < y) continue;
    if (segDist(x, y, a[0], a[1], b[0], b[1]) <= reach) return true;
  }
  return false;
}

/** Removes the strokes touched by a circle; returns how many went. */
export function eraseAt(strokes, x, y, r) {
  let n = 0;
  for (let i = strokes.length - 1; i >= 0; i--) {
    if (strokeHit(strokes[i], x, y, r)) { strokes.splice(i, 1); n++; }
  }
  return n;
}

// ---------- tool picker ----------

/** Pen / highlighter / eraser buttons. Every picker on the page stays in sync. */
export function penToolPicker(onPick) {
  return PEN_TOOLS.map((t) => {
    const b = h('button', {
      class: `pen-tool${pen.tool === t.tool ? ' on' : ''}`,
      'aria-label': t.label,
      'aria-pressed': String(pen.tool === t.tool),
      title: t.label,
      onclick: () => { setPenTool(t.tool); if (onPick) onPick(t.tool); },
    }, icon(t.icon, 16));
    b.dataset.tool = t.tool;
    return b;
  });
}

export function setPenTool(tool) {
  pen.tool = tool;
  document.querySelectorAll('.pen-tool').forEach((d) => {
    d.classList.toggle('on', d.dataset.tool === tool);
    d.setAttribute('aria-pressed', String(d.dataset.tool === tool));
  });
  document.dispatchEvent(new CustomEvent('cn:pentool', { detail: tool }));
}
