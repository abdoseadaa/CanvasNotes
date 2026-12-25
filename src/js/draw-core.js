// Drawings: the elements, their geometry and how each one is drawn.
// No page code, so tests load it too (node tools/test-draw.mjs).
//
// A drawing item is { type: 'drawing', els: [...], title, height, cam }. (Ink
// drawn straight on the Space canvas, and drawings from before 2.7, have
// `strokes` instead; elsOf() reads both.) cam is what its card shows:
// { cx, cy, z, hand }, or missing to show everything.
//
// An element: { id, t, x, y, w, h, seed, ... }
//   t    rect diamond ellipse | arrow line | pen | text note image
//   r    rotation in radians (never on arrow, line and pen: their points turn)
//   s    line color, bg fill color: a name from the lists below or #rrggbb
//   fill solid hachure cross · sw 1 2 4 · ss solid dash dot · ro 0 1 2 (how
//        hand-drawn) · ed round sharp · op 0-100 · g group id · lock
//   text font (hand sans code) fs ta (left center right) va (top middle bottom)
//   pts  [[x, y], ...] from x, y (arrow, line, pen) · ws pen widths, 1 = normal
//   hl   highlighter · kind sharp curve elbow · a0 a1 arrow heads
//   b0 b1  { id, u, v }: the shape an arrow end sticks to, and where (0-1)
//   file image file

import { strokePath } from './model.js';

export const STROKES = [
  ['ink', 'Ink', '#1f1f1e'], ['red', 'Red', '#e03e3e'], ['green', 'Green', '#2f9e44'], ['blue', 'Blue', '#2f6fde'], ['orange', 'Orange', '#e8890c'],
  ['gray', 'Gray', '#8a8983'], ['pink', 'Pink', '#d6457e'], ['purple', 'Purple', '#7a52cc'], ['teal', 'Teal', '#0c8f94'], ['brown', 'Brown', '#8d5a3b'],
];
export const FILLS = [
  ['none', 'No background', 'none'], ['red', 'Red', '#ffd0cc'], ['green', 'Green', '#bdeec3'], ['blue', 'Blue', '#b4daff'], ['yellow', 'Yellow', '#ffec99'],
  ['orange', 'Orange', '#ffd8a8'], ['pink', 'Pink', '#fcc6dd'], ['purple', 'Purple', '#dccffb'], ['teal', 'Teal', '#b2ebe8'], ['gray', 'Gray', '#e3e2de'],
];
export const NOTES = [
  ['yellow', 'Yellow', '#fdf2c3'], ['pink', 'Pink', '#fbe3ec'], ['green', 'Green', '#e2f2df'], ['blue', 'Blue', '#e0ecfb'], ['purple', 'Purple', '#ece7fb'],
];
const PENS = new Set(['ink', 'red', 'green', 'blue', 'orange']); // --pen-*, which themes set
const isHex = (c) => /^#[0-9a-f]{6}$/i.test(String(c || ''));

/** A color for CSS (live: follows the theme) or as a fixed value for a file. kind: s (line) | bg | note */
export function colorOf(c, kind, live = true) {
  if (isHex(c)) return c;
  const list = kind === 's' ? STROKES : kind === 'note' ? NOTES : FILLS;
  const e = list.find((x) => x[0] === c) || list[0];
  if (e[0] === 'none') return 'none';
  if (!live) return e[2];
  return `var(--${kind === 's' ? (PENS.has(e[0]) ? 'pen' : 'dw') : kind === 'note' ? 'st' : 'dw-bg'}-${e[0]})`;
}

export const FONTS = {
  hand: { css: '"Ink Free", "Segoe Print", "Comic Sans MS", cursive', lh: 1.3, k: 1.12, weight: 600 },
  sans: { css: '"Segoe UI", system-ui, sans-serif', lh: 1.35, k: 1, weight: 400 },
  code: { css: '"Cascadia Code", Consolas, monospace', lh: 1.35, k: 0.94, weight: 400 },
};
export const SIZES = [['S', 16], ['M', 20], ['L', 28], ['XL', 40]];
export const fontOf = (el) => FONTS[el.font] || FONTS.hand;
export const lineHeight = (el) => Math.round((el.fs || 20) * fontOf(el).lh * 10) / 10;

export const LINEAR = new Set(['arrow', 'line']);
export const POINTY = new Set(['arrow', 'line', 'pen']); // drawn from points
export const SHAPES = new Set(['rect', 'diamond', 'ellipse']);
export const HOLDS_TEXT = new Set(['rect', 'diamond', 'ellipse', 'note', 'arrow', 'text']);
const TYPES = new Set(['rect', 'diamond', 'ellipse', 'arrow', 'line', 'pen', 'text', 'note', 'image']);

const r1 = (v) => Math.round(v * 10) / 10;
const f = (v) => String(Math.round(v * 100) / 100);
export const newId = () => Math.random().toString(36).slice(2, 10);
export const newSeed = () => Math.floor(Math.random() * 2 ** 31);

/** The look new elements get, until something else is picked. */
export const STYLE = {
  s: 'ink', bg: 'none', fill: 'solid', sw: 2, ss: 'solid', ro: 1, ed: 'round', op: 100, font: 'hand', fs: 20, ta: 'left', va: 'middle', kind: 'curve', a0: 'none', a1: 'arrow', pen: 'even', nbg: 'yellow',
};

/** A new element with the parts of a style its type uses. */
export function newEl(t, props = {}, style = STYLE) {
  const s = { ...STYLE, ...style };
  const el = { id: newId(), t, x: 0, y: 0, w: 0, h: 0, seed: newSeed(), s: s.s, op: s.op };
  if (SHAPES.has(t)) Object.assign(el, { bg: s.bg, fill: s.fill, sw: s.sw, ss: s.ss, ro: s.ro, ed: s.ed, font: s.font, fs: s.fs, ta: 'center', va: 'middle' });
  else if (LINEAR.has(t)) Object.assign(el, { pts: [], sw: s.sw, ss: s.ss, ro: s.ro, kind: t === 'line' && s.kind === 'elbow' ? 'sharp' : s.kind });
  else if (t === 'pen') Object.assign(el, { pts: [], sw: s.sw, bg: s.bg });
  else if (t === 'text') Object.assign(el, { text: '', font: s.font, fs: s.fs, ta: s.ta });
  else if (t === 'note') Object.assign(el, { bg: s.nbg, ro: s.ro, ed: s.ed, text: '', font: s.font, fs: s.fs, ta: 'center', va: 'middle' });
  if (t === 'arrow') Object.assign(el, { a0: s.a0, a1: s.a1, font: s.font, fs: s.fs });
  if (t === 'line') el.bg = s.bg;
  return Object.assign(el, props);
}

// ---------- reading a drawing ----------

export const isScene = (it) => !!it && Array.isArray(it.els);

/** Ink drawn straight on the Space canvas: it has no frame and no name of its own. */
export const isInk = (it) => (isScene(it) ? !!it.bare : !(it.vw === 640 && it.vh === 280));
const firstText = (it) => { const el = (Array.isArray(it.els) ? it.els : []).find((x) => x && typeof x.text === 'string' && x.text.trim()); return el ? el.text.trim().split('\n')[0].slice(0, 40) : ''; };
/** What to call a drawing: its title, the first words in it, or its number on the board. */
export const drawingName = (it, items) => String(it.title || '').trim() || firstText(it)
  || (items ? `Drawing ${items.filter((x) => x && x.type === 'drawing' && !isInk(x)).indexOf(it) + 1 || 1}` : 'Drawing');

export const CARD_H = 320;
export const MIN_CARD = [220, 140];
/** How tall a drawing's card is when it's w wide. */
export function cardHeight(it, w = it.w) {
  if (!isScene(it)) return (w * (+it.vh || 280)) / (+it.vw || 640);
  if (!it.bare) return Math.max(MIN_CARD[1], Math.min(3000, +it.height || CARD_H));
  const b = inkBounds(elsOf(it));
  return b ? (w * b.h) / b.w : 40;
}

/** Old ink strokes as elements. */
export function strokesToEls(strokes) {
  return (Array.isArray(strokes) ? strokes : []).filter((st) => st && Array.isArray(st.pts) && st.pts.length).map((st, i) => {
    const size = +st.size || 4;
    const el = { id: `ink${i}`, t: 'pen', x: 0, y: 0, w: 0, h: 0, seed: i + 1, s: st.color || 'ink', op: 100, bg: 'none', sw: Math.max(0.5, size / 2) };
    if (st.tool === 'highlighter') el.hl = true;
    else if (Array.isArray(st.w) && st.w.length === st.pts.length) el.ws = st.w.map((v) => Math.round((v / size) * 100) / 100);
    setPts(el, st.pts);
    return el;
  });
}

/** The usable elements of a drawing, old or new. */
export function elsOf(it) {
  if (!it) return [];
  if (!Array.isArray(it.els)) return strokesToEls(it.strokes);
  return it.els.filter((el) => el && typeof el.id === 'string' && TYPES.has(el.t) && [el.x, el.y, el.w, el.h].every(Number.isFinite)
    && (!POINTY.has(el.t) || (Array.isArray(el.pts) && el.pts.length > 0 && el.pts.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])))));
}

/** Makes an old drawing editable in place, keeping its size on the board. */
export function toScene(it) {
  if (isScene(it)) return it;
  const vw = Math.max(1, +it.vw || 640);
  const vh = Math.max(1, +it.vh || 280);
  const pad = !isInk(it); // a pad made in Tidy
  const s = pad ? 1 : (+it.w || vw) / vw;
  it.els = strokesToEls(it.strokes);
  if (s !== 1) for (const el of it.els) { setPts(el, el.pts.map(([x, y]) => [(x + el.x) * s, (y + el.y) * s])); el.sw *= s; }
  if (pad) Object.assign(it, { height: 280, cam: { cx: 320, cy: 140, z: 1, hand: true } });
  else {
    // No frame, and only as large as what is drawn.
    it.bare = true;
    const b = inkBounds(it.els);
    if (b) { it.x = Math.round((it.x || 0) + b.x); it.y = Math.round((it.y || 0) + b.y); it.w = Math.max(4, Math.round(b.w * 10) / 10); }
  }
  for (const k of ['strokes', 'vw', 'vh', 'h']) delete it[k];
  return it;
}

export const drawingText = (it) => [it.title || '', ...(Array.isArray(it.els) ? it.els : []).map((el) => (el && typeof el.text === 'string' ? el.text : ''))].filter(Boolean).join('\n');

// ---------- geometry ----------

export const rot = (x, y, cx, cy, a) => {
  if (!a) return [x, y];
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c];
};
export const centerOf = (el) => [el.x + el.w / 2, el.y + el.h / 2];
/** A point on the drawing, seen from the element's own corner with its rotation undone. */
export function toLocal(el, x, y) {
  const [cx, cy] = centerOf(el);
  const p = rot(x, y, cx, cy, -(el.r || 0));
  return [p[0] - el.x, p[1] - el.y];
}
export function toWorld(el, x, y) {
  const [cx, cy] = centerOf(el);
  return rot(x + el.x, y + el.y, cx, cy, el.r || 0);
}

export function boxOfPts(pts) {
  let x1 = Infinity; let y1 = Infinity; let x2 = -Infinity; let y2 = -Infinity;
  for (const [x, y] of pts) { if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y; }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/** Sets an element's points, given where they are on the drawing. */
export function setPts(el, abs) {
  const b = boxOfPts(abs);
  el.x = r1(b.x); el.y = r1(b.y); el.w = r1(b.w); el.h = r1(b.h);
  el.pts = abs.map(([x, y]) => [r1(x - el.x), r1(y - el.y)]);
  return el;
}
export const absPts = (el) => el.pts.map(([x, y]) => [x + el.x, y + el.y]);

/** The space an element takes up, as an upright box. */
export function boundsOf(el) {
  if (el.t === 'arrow' || el.t === 'line') return boxOfPts(sampleLine(el).map(([x, y]) => [x + el.x, y + el.y]));
  if (!el.r) return { x: el.x, y: el.y, w: el.w, h: el.h };
  return boxOfPts([[0, 0], [el.w, 0], [el.w, el.h], [0, el.h]].map(([x, y]) => toWorld(el, x, y)));
}
export function boundsOfAll(els) {
  if (!els.length) return null;
  const bs = els.map(boundsOf);
  const x = Math.min(...bs.map((b) => b.x));
  const y = Math.min(...bs.map((b) => b.y));
  return { x, y, w: Math.max(...bs.map((b) => b.x + b.w)) - x, h: Math.max(...bs.map((b) => b.y + b.h)) - y };
}
/** Same, with room for the width of the lines. */
export function inkBounds(els, pad = 0) {
  const b = boundsOfAll(els);
  if (!b) return null;
  const m = pad + Math.max(...els.map((el) => (el.t === 'pen' ? penWidth(el) / 2 : (el.sw || 1) / 2 + (el.t === 'arrow' ? 7 : 1) + (el.ro || 0) * 2)));
  return { x: b.x - m, y: b.y - m, w: b.w + m * 2, h: b.h + m * 2 };
}

const K = 0.5523;

/**
 * The outline of a shape as pieces that follow each other: [x0, y0, x1, y1]
 * for a line, [x0, y0, cx1, cy1, cx2, cy2, x1, y1] for a curve.
 */
export function outline(el) {
  const { w, h } = el;
  if (el.t === 'ellipse') {
    const rx = w / 2;
    const ry = h / 2;
    return [
      [rx, 0, rx + rx * K, 0, w, ry - ry * K, w, ry], [w, ry, w, ry + ry * K, rx + rx * K, h, rx, h],
      [rx, h, rx - rx * K, h, 0, ry + ry * K, 0, ry], [0, ry, 0, ry - ry * K, rx - rx * K, 0, rx, 0],
    ];
  }
  if (el.t === 'diamond') {
    const P = [[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]];
    if (el.ed === 'sharp') return P.map((p, i) => [...p, ...P[(i + 1) % 4]]);
    return roundPoly(P, 0.14);
  }
  if (el.ed === 'sharp' || el.t === 'text' || el.t === 'image') return [[0, 0, w, 0], [w, 0, w, h], [w, h, 0, h], [0, h, 0, 0]];
  const r = el.t === 'note' ? Math.min(8, Math.min(w, h) / 4) : Math.min(28, Math.min(w, h) / 4);
  const c = r * (1 - K);
  return [
    [r, 0, w - r, 0], [w - r, 0, w - c, 0, w, c, w, r], [w, r, w, h - r], [w, h - r, w, h - c, w - c, h, w - r, h],
    [w - r, h, r, h], [r, h, c, h, 0, h - c, 0, h - r], [0, h - r, 0, r], [0, r, 0, c, c, 0, r, 0],
  ];
}

/** A closed polygon with its corners cut by a share of each side and curved. */
function roundPoly(P, share) {
  const out = [];
  const n = P.length;
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  for (let i = 0; i < n; i++) {
    const a = P[i];
    const b = P[(i + 1) % n];
    const c = P[(i + 2) % n];
    const s = mix(a, b, share);
    const e = mix(b, a, share);
    const e2 = mix(b, c, share);
    out.push([...s, ...e], [...e, ...mix(e, b, 0.66), ...mix(e2, b, 0.66), ...e2]);
  }
  return out;
}

const bez = (s, t) => {
  if (s.length === 4) return [s[0] + (s[2] - s[0]) * t, s[1] + (s[3] - s[1]) * t];
  const u = 1 - t;
  const a = u * u * u; const b = 3 * u * u * t; const c = 3 * u * t * t; const d = t * t * t;
  return [a * s[0] + b * s[2] + c * s[4] + d * s[6], a * s[1] + b * s[3] + c * s[5] + d * s[7]];
};
function samplePieces(segs, n = 8) {
  const out = [];
  for (const s of segs) {
    const m = s.length === 4 ? 1 : n;
    for (let i = 0; i < m; i++) out.push(bez(s, i / m));
  }
  const l = segs[segs.length - 1];
  if (l) out.push([l[l.length - 2], l[l.length - 1]]);
  return out;
}
/** The outline as a list of points. */
export const polygon = (el) => samplePieces(outline(el), el.t === 'ellipse' ? 12 : 6);

export function inPoly(P, x, y) {
  let hit = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    if ((P[i][1] > y) !== (P[j][1] > y) && x < ((P[j][0] - P[i][0]) * (y - P[i][1])) / (P[j][1] - P[i][1]) + P[i][0]) hit = !hit;
  }
  return hit;
}
function segDist(px, py, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l2)) : 0;
  return Math.hypot(px - a[0] - t * dx, py - a[1] - t * dy);
}
export function polyDist(P, x, y) {
  if (P.length === 1) return Math.hypot(x - P[0][0], y - P[0][1]);
  let d = Infinity;
  for (let i = 1; i < P.length; i++) d = Math.min(d, segDist(x, y, P[i - 1], P[i]));
  return d;
}

// ---------- lines and arrows ----------

const DIRS = { l: [-1, 0], r: [1, 0], t: [0, -1], b: [0, 1] };

/** Corners of a line with right angles only, leaving p0 and reaching p1 on the given sides. */
export function elbow(p0, p1, d0, d1) {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const wide = Math.abs(dx) >= Math.abs(dy);
  const a = d0 || (d1 ? (d1 === 'l' || d1 === 'r' ? (dx >= 0 ? 'r' : 'l') : (dy >= 0 ? 'b' : 't')) : wide ? (dx >= 0 ? 'r' : 'l') : (dy >= 0 ? 'b' : 't'));
  const b = d1 || (a === 'l' || a === 'r' ? (dx >= 0 ? 'l' : 'r') : (dy >= 0 ? 't' : 'b'));
  const A = DIRS[a];
  const B = DIRS[b];
  const S = 22;
  const q0 = [p0[0] + A[0] * S, p0[1] + A[1] * S];
  const q1 = [p1[0] + B[0] * S, p1[1] + B[1] * S];
  const flat = (d) => d[1] === 0;
  let mid;
  if (flat(A) && flat(B)) {
    if (A[0] === B[0]) { const x = A[0] > 0 ? Math.max(q0[0], q1[0]) : Math.min(q0[0], q1[0]); mid = [[x, p0[1]], [x, p1[1]]]; }
    else if ((p1[0] - p0[0]) * A[0] >= S) { const x = (p0[0] + p1[0]) / 2; mid = [[x, p0[1]], [x, p1[1]]]; }
    else { const y = (p0[1] + p1[1]) / 2; mid = [q0, [q0[0], y], [q1[0], y], q1]; }
  } else if (!flat(A) && !flat(B)) {
    if (A[1] === B[1]) { const y = A[1] > 0 ? Math.max(q0[1], q1[1]) : Math.min(q0[1], q1[1]); mid = [[p0[0], y], [p1[0], y]]; }
    else if ((p1[1] - p0[1]) * A[1] >= S) { const y = (p0[1] + p1[1]) / 2; mid = [[p0[0], y], [p1[0], y]]; }
    else { const x = (p0[0] + p1[0]) / 2; mid = [q0, [x, q0[1]], [x, q1[1]], q1]; }
  } else if (flat(A)) {
    mid = (p1[0] - p0[0]) * A[0] >= 0 && (p0[1] - p1[1]) * B[1] >= 0 ? [[p1[0], p0[1]]] : [q0, [q0[0], q1[1]], q1];
  } else {
    mid = (p1[1] - p0[1]) * A[1] >= 0 && (p0[0] - p1[0]) * B[0] >= 0 ? [[p0[0], p1[1]]] : [q0, [q1[0], q0[1]], q1];
  }
  const out = [p0];
  for (const p of [...mid, p1]) {
    const l = out[out.length - 1];
    if (Math.hypot(p[0] - l[0], p[1] - l[1]) < 0.5) continue;
    const k = out[out.length - 2];
    if (k && ((Math.abs(k[0] - l[0]) < 0.5 && Math.abs(l[0] - p[0]) < 0.5) || (Math.abs(k[1] - l[1]) < 0.5 && Math.abs(l[1] - p[1]) < 0.5))) out.pop();
    out.push(p);
  }
  if (out.length === 1) out.push(p1);
  return out;
}

/** A line's pieces, like outline(), from its own corner. */
export function linePieces(el) {
  const P = el.pts;
  if (P.length < 2) return [[...P[0], ...P[0]]];
  if (el.kind === 'elbow') {
    const E = elbow(P[0], P[P.length - 1], el.d0, el.d1);
    const out = [];
    let from = E[0];
    for (let i = 1; i < E.length; i++) {
      const a = E[i];
      const b = E[i + 1];
      if (!b) { out.push([...from, ...a]); break; }
      const la = Math.hypot(a[0] - E[i - 1][0], a[1] - E[i - 1][1]);
      const lb = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const r = Math.min(14, la / 2, lb / 2);
      const s = [a[0] - ((a[0] - E[i - 1][0]) / la) * r, a[1] - ((a[1] - E[i - 1][1]) / la) * r];
      const e = [a[0] + ((b[0] - a[0]) / lb) * r, a[1] + ((b[1] - a[1]) / lb) * r];
      out.push([...from, ...s], [...s, ...mixP(s, a), ...mixP(e, a), ...e]);
      from = e;
    }
    return out;
  }
  if (el.kind !== 'curve' || P.length === 2) return P.slice(1).map((p, i) => [...P[i], ...p]);
  return P.slice(1).map((p, i) => {
    const a = P[i];
    const z = P[i - 1] || a;
    const n = P[i + 2] || p;
    return [...a, a[0] + (p[0] - z[0]) / 6, a[1] + (p[1] - z[1]) / 6, p[0] - (n[0] - a[0]) / 6, p[1] - (n[1] - a[1]) / 6, ...p];
  });
}
const mixP = (a, b) => [a[0] + (b[0] - a[0]) * 0.6, a[1] + (b[1] - a[1]) * 0.6];

export const sampleLine = (el) => samplePieces(linePieces(el), 10);
/** The first and last point are close enough to fill the inside. */
/** A line or pen stroke that ends where it began. Only these can have a background. */
export const isClosed = (el) => el.pts.length > 2 && Math.hypot(el.pts[0][0] - el.pts[el.pts.length - 1][0], el.pts[0][1] - el.pts[el.pts.length - 1][1]) < (el.t === 'pen' ? Math.max(12, Math.min(40, Math.max(el.w, el.h) * 0.12)) : 12);

/** Half way along a line, from its own corner. */
export function midOf(el) {
  const P = sampleLine(el);
  let len = 0;
  for (let i = 1; i < P.length; i++) len += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]);
  let left = len / 2;
  for (let i = 1; i < P.length; i++) {
    const d = Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]);
    if (d >= left && d) return [P[i - 1][0] + ((P[i][0] - P[i - 1][0]) * left) / d, P[i - 1][1] + ((P[i][1] - P[i - 1][1]) * left) / d];
    left -= d;
  }
  return P[0];
}

// ---------- arrows that stick to shapes ----------

export const STICKS = new Set(['rect', 'diamond', 'ellipse', 'note', 'text', 'image']);
const GAP = 6;

/** Where on a shape an arrow end dropped at x, y should aim. Near the middle of a side it aims at the center. */
export function stickAt(shape, x, y) {
  const [lx, ly] = toLocal(shape, x, y);
  let u = Math.max(0, Math.min(1, lx / (shape.w || 1)));
  let v = Math.max(0, Math.min(1, ly / (shape.h || 1)));
  if (Math.abs(u - 0.5) < 0.22) u = 0.5;
  if (Math.abs(v - 0.5) < 0.22) v = 0.5;
  if (u === 0.5 || v === 0.5) { if (v === 0.5) u = 0.5; else v = 0.5; }
  return { id: shape.id, u: r1((0.5 + (u - 0.5) * 0.8) * 10) / 10, v: r1((0.5 + (v - 0.5) * 0.8) * 10) / 10 };
}

/** Where the way from (fx, fy) to a spot in the shape meets its outline, a little before it. */
export function edgePoint(shape, aim, fx, fy) {
  const P = polygon(shape);
  const [ax, ay] = [aim[0], aim[1]];
  const F = toLocal(shape, fx, fy);
  const T = toLocal(shape, ax, ay);
  if (inPoly(P, F[0], F[1])) return [ax, ay];
  let best = null;
  for (let i = 1; i < P.length; i++) {
    const [x1, y1] = P[i - 1];
    const [x2, y2] = P[i];
    const d = (T[0] - F[0]) * (y2 - y1) - (T[1] - F[1]) * (x2 - x1);
    if (Math.abs(d) < 1e-9) continue;
    const t = ((x1 - F[0]) * (y2 - y1) - (y1 - F[1]) * (x2 - x1)) / d;
    const u = ((x1 - F[0]) * (T[1] - F[1]) - (y1 - F[1]) * (T[0] - F[0])) / d;
    if (t >= 0 && u >= -1e-6 && u <= 1 + 1e-6 && (best == null || t < best)) best = t;
  }
  const len = Math.hypot(T[0] - F[0], T[1] - F[1]) || 1;
  const t = Math.max(0, (best == null ? 1 : best) - GAP / len);
  return toWorld(shape, F[0] + (T[0] - F[0]) * t, F[1] + (T[1] - F[1]) * t);
}

/** For lines with right angles: the middle of the side that faces a point. */
function sidePoint(shape, aim, fx, fy) {
  const b = boundsOf(shape);
  const dx = (fx - (b.x + b.w / 2)) / (b.w / 2 || 1);
  const dy = (fy - (b.y + b.h / 2)) / (b.h / 2 || 1);
  const x = shape.t === 'rect' || shape.t === 'note' ? Math.max(b.x + 6, Math.min(b.x + b.w - 6, aim[0])) : b.x + b.w / 2;
  const y = shape.t === 'rect' || shape.t === 'note' ? Math.max(b.y + 6, Math.min(b.y + b.h - 6, aim[1])) : b.y + b.h / 2;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? { p: [b.x + b.w + GAP, y], d: 'r' } : { p: [b.x - GAP, y], d: 'l' };
  return dy >= 0 ? { p: [x, b.y + b.h + GAP], d: 'b' } : { p: [x, b.y - GAP], d: 't' };
}

/** Moves the stuck ends of an arrow to their shapes. byId: Map of all elements. True if it moved. */
export function stick(el, byId) {
  if (el.t !== 'arrow' || (!el.b0 && !el.b1)) return false;
  for (const k of ['b0', 'b1']) if (el[k] && !byId.get(el[k].id)) delete el[k];
  const A = el.b0 && byId.get(el.b0.id);
  const B = el.b1 && byId.get(el.b1.id);
  const P = absPts(el);
  const was = JSON.stringify([el.x, el.y, el.pts, el.d0, el.d1]);
  const n = P.length - 1;
  const aim = (s, b) => toWorld(s, b.u * s.w, b.v * s.h);
  const a = A && aim(A, el.b0);
  const b = B && aim(B, el.b1);
  if (el.kind === 'elbow') {
    delete el.d0; delete el.d1;
    if (A) { const s = sidePoint(A, a, ...(b || P[n])); P[0] = s.p; el.d0 = s.d; }
    if (B) { const s = sidePoint(B, b, ...(a || P[0])); P[n] = s.p; el.d1 = s.d; }
  } else {
    if (A) P[0] = edgePoint(A, a, ...(n > 1 ? P[1] : b || P[n]));
    if (B) P[n] = edgePoint(B, b, ...(n > 1 ? P[n - 1] : a || P[0]));
  }
  setPts(el, P);
  return JSON.stringify([el.x, el.y, el.pts, el.d0, el.d1]) !== was;
}

// ---------- text ----------

/** Set by draw-dom.js, where there is a canvas to measure on. */
let measure = (s, el) => ({ w: s.length * (el.fs || 20) * 0.5, up: (el.fs || 20) * 0.95, down: (el.fs || 20) * 0.27 });
export function setMeasure(fn) { measure = fn; layouts.clear(); }
const layouts = new Map();

/** Breaks text into lines no wider than maxW (Infinity: only where it has breaks). */
export function layoutText(el, maxW) {
  const key = `${el.font}|${el.fs}|${maxW}|${el.text}`;
  const had = layouts.get(key);
  if (had) return had;
  const wide = (s) => measure(s, el).w;
  const lines = [];
  for (const para of String(el.text || '').replace(/\r\n?/g, '\n').split('\n')) {
    if (maxW === Infinity || wide(para) <= maxW) { lines.push(para); continue; }
    let line = '';
    for (const word of para.split(/(?<=\s)/)) {
      if (wide((line + word).trimEnd()) <= maxW) { line += word; continue; }
      if (line) { lines.push(line.trimEnd()); line = ''; }
      let rest = word;
      while (wide(rest.trimEnd()) > maxW && rest.length > 1) {
        let n = 1;
        while (n < rest.length && wide(rest.slice(0, n + 1)) <= maxW) n++;
        lines.push(rest.slice(0, n));
        rest = rest.slice(n);
      }
      line = rest;
    }
    lines.push(line.trimEnd());
  }
  const m = measure('Hg', el);
  const out = { lines, w: Math.max(0, ...lines.map(wide)), h: lines.length * lineHeight(el), up: m.up, down: m.down };
  if (layouts.size > 800) layouts.clear();
  layouts.set(key, out);
  return out;
}

/** The part of a shape its text goes in, from its own corner. */
export function textArea(el) {
  const { w, h } = el;
  if (el.t === 'text') return { x: 0, y: 0, w, h };
  if (el.t === 'arrow') {
    const [x, y] = midOf(el);
    const l = layoutText({ ...el, text: el.text || ' ' }, 220);
    return { x: x - l.w / 2, y: y - l.h / 2, w: l.w, h: l.h };
  }
  const k = el.t === 'ellipse' ? 0.707 : el.t === 'diamond' ? 0.5 : 1;
  const pad = k === 1 ? 10 : 4;
  const aw = Math.max(8, w * k - pad * 2);
  const ah = Math.max(8, h * k - pad * 2);
  return { x: (w - aw) / 2, y: (h - ah) / 2, w: aw, h: ah };
}
/** Lines of an element's text, broken to fit where it goes. */
export function textLines(el) {
  if (el.t === 'text') return layoutText(el, el.wrap ? Math.max(8, el.w + 0.5) : Infinity);
  return layoutText(el, el.t === 'arrow' ? 220 : textArea(el).w);
}
/** After typing or a new size: text gets its own size, a shape grows if its text needs more room. */
export function fitText(el) {
  if (el.t === 'text') {
    const l = textLines(el);
    const w = el.wrap ? el.w : Math.max(8, Math.ceil(l.w));
    if (!el.wrap && el.w && !el.r) { if (el.ta === 'center') el.x = r1(el.x + (el.w - w) / 2); else if (el.ta === 'right') el.x = r1(el.x + el.w - w); }
    el.w = w;
    el.h = Math.ceil(l.h);
  } else if (el.text && (SHAPES.has(el.t) || el.t === 'note')) {
    const need = textLines(el).h;
    const have = textArea(el).h;
    if (need > have) {
      const k = el.t === 'ellipse' ? 0.707 : el.t === 'diamond' ? 0.5 : 1;
      el.h = Math.ceil((need + (k === 1 ? 20 : 8)) / k);
    }
  }
  return el;
}
export const isRtl = (s) => { const m = /[\p{L}]/u.exec(s); return !!m && /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/.test(m[0]); };

// ---------- hand-drawn lines ----------
// Two loose passes over every line, as a pen would leave them. The way each
// line bends follows rough.js (MIT). The seed keeps an element's wobble the
// same every time it is drawn.

function rng(seed) {
  let a = (seed || 1) >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function roughLine(R, x0, y0, x1, y1, ro, half) {
  const len = Math.hypot(x1 - x0, y1 - y0);
  const g = ro * (len < 200 ? 1 : len > 500 ? 0.4 : -0.0016668 * len + 1.233334);
  let off = 2;
  if (off * off * 100 > len * len) off = len / 10;
  const o = half ? off / 2 : off;
  const j = (a) => (R() * 2 - 1) * a * g;
  const d = 0.2 + R() * 0.2;
  const bx = j((off * (y1 - y0)) / 160);
  const by = j((off * (x0 - x1)) / 160);
  return `M${f(x0 + j(o))} ${f(y0 + j(o))}C${f(bx + x0 + (x1 - x0) * d + j(o))} ${f(by + y0 + (y1 - y0) * d + j(o))} ${f(bx + x0 + 2 * (x1 - x0) * d + j(o))} ${f(by + y0 + 2 * (y1 - y0) * d + j(o))} ${f(x1 + j(o))} ${f(y1 + j(o))}`;
}

/** Pieces as an exact path. */
export function piecesPath(segs, close) {
  let d = '';
  let x = null; let y = null;
  for (const s of segs) {
    if (x == null || Math.abs(s[0] - x) > 0.01 || Math.abs(s[1] - y) > 0.01) d += `M${f(s[0])} ${f(s[1])}`;
    d += s.length === 4 ? `L${f(s[2])} ${f(s[3])}` : `C${s.slice(2).map(f).join(' ')}`;
    x = s[s.length - 2]; y = s[s.length - 1];
  }
  return close ? `${d}Z` : d;
}

/** Pieces as a hand would draw them. passes: 2, or 1 for dashes. */
function roughPieces(R, segs, ro, close, passes) {
  if (!ro) return piecesPath(segs, close);
  let d = '';
  if (!segs.some((s) => s.length > 4)) {
    for (const s of segs) for (let p = 0; p < passes; p++) d += roughLine(R, s[0], s[1], s[2], s[3], ro, p === 1);
    return d;
  }
  // Curves: move the joints a little, taking their handles along, so it stays one smooth line.
  const size = boxOfPts(samplePieces(segs, 3));
  const amp = Math.min(1.5 * ro, Math.max(size.w, size.h) / 40 * ro);
  for (let p = 0; p < passes; p++) {
    const n = segs.length;
    const J = Array.from({ length: n + 1 }, () => [(R() * 2 - 1) * amp, (R() * 2 - 1) * amp]);
    if (close) J[n] = p ? [(R() * 2 - 1) * amp, (R() * 2 - 1) * amp] : J[0];
    d += `M${f(segs[0][0] + J[0][0])} ${f(segs[0][1] + J[0][1])}`;
    segs.forEach((s, i) => {
      const a = J[i];
      const b = J[i + 1];
      if (s.length === 4) {
        const len = Math.hypot(s[2] - s[0], s[3] - s[1]) || 1;
        const bow = (R() * 2 - 1) * Math.min(1.6, len / 130) * ro;
        const nx = (-(s[3] - s[1]) / len) * bow;
        const ny = ((s[2] - s[0]) / len) * bow;
        const at = (t) => [s[0] + (s[2] - s[0]) * t, s[1] + (s[3] - s[1]) * t];
        const u = at(0.35); const v = at(0.65);
        d += `C${f(u[0] + a[0] + nx)} ${f(u[1] + a[1] + ny)} ${f(v[0] + b[0] + nx)} ${f(v[1] + b[1] + ny)} ${f(s[2] + b[0])} ${f(s[3] + b[1])}`;
      } else d += `C${f(s[2] + a[0])} ${f(s[3] + a[1])} ${f(s[4] + b[0])} ${f(s[5] + b[1])} ${f(s[6] + b[0])} ${f(s[7] + b[1])}`;
    });
  }
  return d;
}

/** Slanted lines that fill a polygon. */
export function hatch(R, P, gap, angle, ro) {
  const c = Math.cos(-angle);
  const s = Math.sin(-angle);
  const Q = P.map(([x, y]) => [x * c - y * s, x * s + y * c]);
  const b = boxOfPts(Q);
  const back = (x, y) => [x * c + y * s, -x * s + y * c];
  let d = '';
  for (let y = b.y + gap / 2; y < b.y + b.h; y += gap) {
    const xs = [];
    for (let i = 0, j = Q.length - 1; i < Q.length; j = i++) {
      if ((Q[i][1] > y) !== (Q[j][1] > y)) xs.push(Q[i][0] + ((y - Q[i][1]) * (Q[j][0] - Q[i][0])) / (Q[j][1] - Q[i][1]));
    }
    xs.sort((m, n) => m - n);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      if (xs[i + 1] - xs[i] < 1.5) continue;
      const p = back(xs[i], y);
      const q = back(xs[i + 1], y);
      d += ro ? roughLine(R, ...p, ...q, ro * 0.8, false) : `M${f(p[0])} ${f(p[1])}L${f(q[0])} ${f(q[1])}`;
    }
  }
  return d;
}

// ---------- pen ----------

export const penWidth = (el) => (el.hl ? Math.round((el.sw || 2) * 5 + 8) : (el.sw || 2) * 2 * (Array.isArray(el.ws) && el.ws.length ? Math.max(...el.ws) : 1));

const f1 = (v) => Math.round(v * 10) / 10;
function through(pts) {
  let d = '';
  for (let i = 1; i < pts.length - 1; i++) d += ` Q${f1(pts[i][0])} ${f1(pts[i][1])} ${f1((pts[i][0] + pts[i + 1][0]) / 2)} ${f1((pts[i][1] + pts[i + 1][1]) / 2)}`;
  const l = pts[pts.length - 1];
  return `${d} L${f1(l[0])} ${f1(l[1])}`;
}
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
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const dx = (b[0] - a[0]) / len;
    const dy = (b[1] - a[1]) / len;
    const r = Math.max(0.3, ws[i] / 2);
    left.push([pts[i][0] - dy * r, pts[i][1] + dx * r]);
    right.push([pts[i][0] + dy * r, pts[i][1] - dx * r]);
  }
  const rn = Math.max(0.3, ws[n - 1] / 2);
  const rb = right.slice().reverse();
  return `M${f1(left[0][0])} ${f1(left[0][1])}${through(left)} A${f1(rn)} ${f1(rn)} 0 0 0 ${f1(rb[0][0])} ${f1(rb[0][1])}${through(rb)} A${f1(r0)} ${f1(r0)} 0 0 0 ${f1(left[0][0])} ${f1(left[0][1])}Z`;
}

/** Widths for a line drawn with a mouse: thinner where it moved fast, and at both ends. */
export function penWidths(pts) {
  const n = pts.length;
  let v = 1;
  const ws = pts.map((p, i) => {
    const d = i ? Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 4;
    v = v * 0.75 + Math.max(0.45, Math.min(1.45, 1.5 - d / 22)) * 0.25;
    return v;
  });
  const taper = Math.min(7, Math.floor(n / 3));
  return ws.map((w, i) => Math.round(w * Math.min(1, 0.3 + (0.7 * Math.min(i, n - 1 - i)) / Math.max(1, taper)) * 100) / 100);
}

// ---------- what to paint ----------

const DASH = { dash: (w) => `${w * 4 + 4} ${w * 3 + 5}`, dot: (w) => `0.1 ${w * 2 + 4}` };
export const HEADS = ['none', 'arrow', 'triangle', 'dot', 'bar', 'diamond'];

function headParts(R, kind, tip, from, el, stroke) {
  const len = Math.hypot(tip[0] - from[0], tip[1] - from[1]) || 1;
  const ux = (tip[0] - from[0]) / len;
  const uy = (tip[1] - from[1]) / len;
  const total = Math.max(el.w, el.h, 1);
  const size = Math.min(11 + el.sw * 4, total * 0.6);
  const at = (back, side) => [tip[0] - ux * back - uy * side, tip[1] - uy * back + ux * side];
  const ro = Math.min(1, el.ro || 0);
  const lines = (P, close) => {
    const segs = P.slice(1).map((p, i) => [...P[i], ...p]);
    if (close) segs.push([...P[P.length - 1], ...P[0]]);
    return roughPieces(R, segs, ro, close, 2);
  };
  if (kind === 'arrow') return [{ d: lines([at(size, size * 0.42), tip, at(size, -size * 0.42)]), stroke, sw: el.sw }];
  if (kind === 'bar') return [{ d: lines([at(0, size * 0.5), at(0, -size * 0.5)]), stroke, sw: el.sw }];
  if (kind === 'dot') { const r = size * 0.32; const c = at(r, 0); return [{ d: `M${f(c[0] - r)} ${f(c[1])}a${f(r)} ${f(r)} 0 1 0 ${f(r * 2)} 0a${f(r)} ${f(r)} 0 1 0 ${f(-r * 2)} 0Z`, fill: stroke, stroke, sw: 1 }]; }
  const P = kind === 'diamond' ? [tip, at(size * 0.55, size * 0.36), at(size * 1.1, 0), at(size * 0.55, -size * 0.36)] : [tip, at(size * 0.9, size * 0.42), at(size * 0.9, -size * 0.42)];
  return [{ d: piecesPath(P.map((p, i) => [...p, ...P[(i + 1) % P.length]]), true), fill: stroke, stroke, sw: Math.max(1, el.sw * 0.8) }];
}

/**
 * What to paint for an element, from its own corner, back to front:
 *   { d, fill, stroke, sw, dash, op }   a path
 *   { text: [{ s, x, y, rtl }], el, fill, anchor }
 *   { image: file, w, h }
 *   { hole: { x, y, w, h } }            leave this out of the paths (an arrow's label)
 * live: colors as CSS variables. noText: leave the text out (it's being typed).
 */
export function partsOf(el, { live = true, noText = false } = {}) {
  const R = rng(el.seed);
  const stroke = colorOf(el.s, 's', live);
  const out = [];
  const ro = Math.max(0, Math.min(2, el.ro || 0)) * (Math.max(el.w, el.h) < 40 ? 0.5 : 1);
  const sw = el.sw || 2;
  const dash = DASH[el.ss] ? DASH[el.ss](sw) : null;
  const fillIn = (P, d) => {
    if (!el.bg || el.bg === 'none') return;
    const bg = colorOf(el.bg, 'bg', live);
    if (el.fill === 'hachure' || el.fill === 'cross') {
      const gap = Math.max(5, sw * 3.6);
      const lines = hatch(R, P, gap, -0.72, ro) + (el.fill === 'cross' ? hatch(R, P, gap, 0.86, ro) : '');
      out.push({ d: lines, stroke: bg, sw: Math.max(1.2, sw * 0.8) });
    } else out.push({ d, fill: bg });
  };

  if (SHAPES.has(el.t)) {
    const segs = outline(el);
    fillIn(polygon(el), piecesPath(segs, true));
    out.push({ d: roughPieces(R, segs, ro, true, dash ? 1 : 2), stroke, sw, dash });
  } else if (el.t === 'note') {
    const segs = outline(el);
    const bg = colorOf(el.bg, 'note', live);
    out.push({ d: ro ? roughPieces(R, segs, ro * 0.8, true, 1) : piecesPath(segs, true), fill: bg, stroke: bg, sw: 1 });
  } else if (LINEAR.has(el.t)) {
    const segs = linePieces(el);
    if (el.t === 'line' && isClosed(el)) fillIn(sampleLine(el), piecesPath(segs, true));
    if (el.t === 'arrow' && el.text && !noText) { const a = textArea(el); out.push({ hole: { x: a.x - 6, y: a.y - 2, w: a.w + 12, h: a.h + 4 } }); }
    out.push({ d: roughPieces(R, segs, ro, false, dash ? 1 : 2), stroke, sw, dash });
    if (el.t === 'arrow') {
      const P = sampleLine(el);
      const n = P.length - 1;
      if (el.a0 && el.a0 !== 'none') out.push(...headParts(R, el.a0, P[0], P[1] || P[0], el, stroke));
      if (el.a1 && el.a1 !== 'none') out.push(...headParts(R, el.a1, P[n], P[n - 1] || P[n], el, stroke));
    }
  } else if (el.t === 'pen') {
    if (!el.hl && isClosed(el)) fillIn(el.pts, `${strokePath(el.pts)}Z`);
    const w = sw * 2;
    if (el.hl) out.push({ d: strokePath(el.pts), stroke, sw: penWidth(el), op: 0.32, mark: true });
    else if (Array.isArray(el.ws) && el.ws.length === el.pts.length) out.push({ d: outlinePath(el.pts, el.ws.map((v) => v * w)), fill: stroke });
    else out.push({ d: strokePath(el.pts), stroke, sw: w });
  } else if (el.t === 'image') out.push({ image: el.file, w: el.w, h: el.h });

  if (el.text && !noText && HOLDS_TEXT.has(el.t)) {
    const l = textLines(el);
    const a = textArea(el);
    const lh = lineHeight(el);
    const ta = el.t === 'arrow' ? 'center' : el.ta || 'left';
    const top = a.y + (el.t === 'text' || el.t === 'arrow' || el.va === 'top' ? 0 : el.va === 'bottom' ? a.h - l.h : (a.h - l.h) / 2);
    const x = ta === 'center' ? a.x + a.w / 2 : ta === 'right' ? a.x + a.w : a.x;
    out.push({ text: l.lines.map((s, i) => ({ s, x, y: top + i * lh + (lh - l.up - l.down) / 2 + l.up, rtl: isRtl(s) })), el, fill: stroke, anchor: ta === 'center' ? 'middle' : ta === 'right' ? 'end' : 'start' });
  }
  return out;
}

// ---------- pointing at things ----------

/** Whether a point is on an element. tol: how near counts, on the drawing. */
export function hits(el, x, y, tol) {
  const b = boundsOf(el);
  const m = tol + (el.t === 'pen' ? penWidth(el) : 20);
  if (x < b.x - m || y < b.y - m || x > b.x + b.w + m || y > b.y + b.h + m) return false;
  const [lx, ly] = toLocal(el, x, y);
  const inBox = (a) => lx >= a.x - 2 && ly >= a.y - 2 && lx <= a.x + a.w + 2 && ly <= a.y + a.h + 2;
  if (el.t === 'pen') return polyDist(el.pts, lx, ly) <= tol + penWidth(el) / 2 || (!!el.bg && el.bg !== 'none' && !el.hl && isClosed(el) && inPoly(el.pts, lx, ly));
  if (LINEAR.has(el.t)) {
    const P = sampleLine(el);
    if (polyDist(P, lx, ly) <= tol + el.sw / 2) return true;
    if (el.text && inBox(textArea(el))) return true;
    return el.t === 'line' && !!el.bg && el.bg !== 'none' && isClosed(el) && inPoly(P, lx, ly);
  }
  if (!SHAPES.has(el.t)) return inBox({ x: 0, y: 0, w: el.w, h: el.h });
  const P = polygon(el);
  if (polyDist(P, lx, ly) <= tol + el.sw / 2) return true;
  if (el.bg && el.bg !== 'none') return inPoly(P, lx, ly);
  if (!el.text) return false;
  const a = textArea(el);
  const l = textLines(el);
  const top = el.va === 'top' ? a.y : el.va === 'bottom' ? a.y + a.h - l.h : a.y + (a.h - l.h) / 2;
  return inBox({ x: a.x + (a.w - l.w) * (el.ta === 'left' ? 0 : el.ta === 'right' ? 1 : 0.5), y: top, w: l.w, h: l.h });
}
/** Inside a shape, also when it has no background. */
export const inside = (el, x, y) => { const [lx, ly] = toLocal(el, x, y); return inPoly(polygon(el), lx, ly); };

/** What an arrow end at a point would stick to: the smallest shape there, or one close by. */
export function shapeAt(els, x, y, tol, skip) {
  let best = null;
  for (const el of els) {
    if (!STICKS.has(el.t) || el.id === skip) continue;
    const [lx, ly] = toLocal(el, x, y);
    const P = polygon(el);
    if (!inPoly(P, lx, ly) && polyDist(P, lx, ly) > tol) continue;
    if (!best || el.w * el.h <= best.w * best.h) best = el;
  }
  return best;
}

// ---------- changing things ----------

export function moveEl(el, dx, dy) { el.x = r1(el.x + dx); el.y = r1(el.y + dy); }

/** Turns elements around a point. */
export function turnEl(el, o, a, cx, cy) {
  if (POINTY.has(el.t)) { setPts(el, absPts(o).map(([x, y]) => rot(x, y, cx, cy, a))); return; }
  const [x, y] = rot(...centerOf(o), cx, cy, a);
  el.x = r1(x - o.w / 2);
  el.y = r1(y - o.h / 2);
  let r = ((o.r || 0) + a) % (Math.PI * 2);
  if (r > Math.PI) r -= Math.PI * 2; else if (r < -Math.PI) r += Math.PI * 2;
  if (Math.abs(r) < 1e-4) delete el.r; else el.r = Math.round(r * 1e4) / 1e4;
}

/** Scales an element (o: as it was) from a fixed point. Text keeps its shape: it takes the smaller scale. */
export function scaleEl(el, o, sx, sy, ox, oy) {
  if (POINTY.has(el.t)) {
    setPts(el, absPts(o).map(([x, y]) => [ox + (x - ox) * sx, oy + (y - oy) * sy]));
    return;
  }
  const w = o.w * Math.abs(sx);
  const h = o.h * Math.abs(sy);
  const [cx, cy] = centerOf(o);
  const nx = ox + (cx - ox) * sx;
  const ny = oy + (cy - oy) * sy;
  el.w = r1(Math.max(4, w));
  el.h = r1(Math.max(4, h));
  if (el.t === 'text') {
    const k = Math.min(Math.abs(sx), Math.abs(sy)) || 0.01;
    el.fs = Math.max(6, Math.min(400, r1(o.fs * k)));
    if (el.wrap) el.w = r1(o.w * k);
    fitText(el);
  }
  el.x = r1(nx - el.w / 2);
  el.y = r1(ny - el.h / 2);
}

/** Copies with new ids; arrows and groups among them keep belonging together. */
export function copyEls(els, dx = 0, dy = 0) {
  const ids = new Map(els.map((el) => [el.id, newId()]));
  const groups = new Map();
  return structuredClone(els).map((el) => {
    el.id = ids.get(el.id);
    el.seed = newSeed();
    el.x = r1(el.x + dx);
    el.y = r1(el.y + dy);
    delete el.lock;
    if (el.g) { if (!groups.has(el.g)) groups.set(el.g, newId()); el.g = groups.get(el.g); }
    for (const k of ['b0', 'b1']) if (el[k]) { const id = ids.get(el[k].id); if (id) el[k] = { ...el[k], id }; else delete el[k]; }
    return el;
  });
}

/** What a card of w × h shows: everything in it, never larger than life. */
export function fitCam(els, w, h, pad = 24, max = 1) {
  const b = els.length ? inkBounds(els) : null;
  if (!b) return { cx: 0, cy: 0, z: 1 };
  const z = Math.max(0.05, Math.min(max, (w - pad * 2) / Math.max(1, b.w), (h - pad * 2) / Math.max(1, b.h)));
  return { cx: b.x + b.w / 2, cy: b.y + b.h / 2, z };
}
export function camOf(it, els, w, h) {
  const c = it.cam;
  if (c && [c.cx, c.cy, c.z].every(Number.isFinite)) {
    const z = Math.max(0.05, Math.min(8, c.z));
    // A view nobody chose (it stayed from drawing on the card) only holds while everything shows in it.
    const b = c.hand || !els.length ? null : inkBounds(els);
    const seen = !b || (b.x >= c.cx - w / 2 / z && b.y >= c.cy - h / 2 / z && b.x + b.w <= c.cx + w / 2 / z && b.y + b.h <= c.cy + h / 2 / z);
    if (seen) return { cx: c.cx, cy: c.cy, z };
  }
  return fitCam(els, w, h, it.bare ? 0 : 24, it.bare ? 8 : 1);
}
