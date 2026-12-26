// Space interaction for shapes, frames and arrows.
//
// space.js creates this once per render and passes in a few of its pieces.
// Everything else hangs off the DOM so it keeps working when other code
// moves or resizes cards:
//   - a MutationObserver on the world sees any card move or grow and re-routes
//     the arrows attached to it, and moves the contents of a frame being dragged;
//   - a capturing pointerdown on the canvas runs the shape, frame and arrow
//     tools, arrow editing and the two-way resize of shapes and frames.

import { isInk, MIN_CARD } from './draw-core.js';
import { h, svgEl, clamp } from './dom.js';
import { icon } from './icons.js';
import { newItem, estimateH } from './model.js';
import { openMenu, toast } from './ui.js';
import { api, settings } from './api.js';
import {
  SHAPES, LINE_COLORS, FILL_COLORS, COLOR_NAMES, ARROW_STYLE, lineVar, fillVar, shapeIcon, objectWidget,
} from './objects.js';

export const OBJECT_TOOLS = [
  { tool: 'shape', icon: 'shapes', label: 'Shape', key: 's' },
  { tool: 'frame', icon: 'frame', label: 'Frame', key: 'f' },
  { tool: 'arrow', icon: 'move-up-right', label: 'Arrow', key: 'a' },
];
const MINE = new Set(OBJECT_TOOLS.map((t) => t.tool));

// Smallest size of the types with a two-way resize (they keep their height in `height`).
const MIN = { shape: [40, 30], frame: [120, 80], chart: [240, 180], embed: [240, 160], site: [240, 160], drawing: MIN_CARD, drawref: MIN_CARD };
const twoWay = (it) => !!MIN[it.type] && !(it.type === 'drawing' && isInk(it)); // ink keeps its proportions
const DEFAULT_SIZE = { shape: [160, 100], frame: [480, 320] };
const GAP = 6; // space between an arrow tip and the card it points at
const PAD = 24; // room around an arrow's path inside its box

// Remembered between uses, like the pen.
let shapeKind = 'rounded';
let arrowStyle = { ...ARROW_STYLE };

/** The style new arrows get, kept in settings so it survives a restart. */
function loadArrowStyle() {
  const v = settings().arrowStyle;
  if (!v || typeof v !== 'object') return;
  arrowStyle = {
    line: v.line === 'straight' ? 'straight' : 'curved',
    dash: v.dash === 'dashed' ? 'dashed' : 'solid',
    head: ['both', 'none'].includes(v.head) ? v.head : 'end',
    color: LINE_COLORS.includes(v.color) ? v.color : ARROW_STYLE.color,
  };
}

const isArrow = (it) => it && it.type === 'arrow';
const isFrame = (it) => it && it.type === 'frame';

// ---------- geometry ----------

const cross = (ax, ay, bx, by) => ax * by - ay * bx;

/** Smallest t > 0 where the ray t·(dx, dy) from the origin leaves the polygon. */
function rayPoly(pts, dx, dy) {
  let best = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[(i + 1) % pts.length];
    const ex = bx - ax;
    const ey = by - ay;
    const den = cross(dx, dy, ex, ey);
    if (Math.abs(den) < 1e-9) continue;
    const t = cross(ax, ay, ex, ey) / den;
    const s = cross(ax, ay, dx, dy) / den;
    if (t > 0 && s >= -1e-6 && s <= 1 + 1e-6) best = Math.min(best, t);
  }
  return Number.isFinite(best) ? best : 1;
}

/** Point where a line from the middle of `r` toward (tx, ty) crosses its outline, plus a small gap. */
function boundary(r, tx, ty) {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const dx = tx - cx;
  const dy = ty - cy;
  const d = Math.hypot(dx, dy);
  if (d < 0.01) return [cx, cy];
  const hw = Math.max(1, r.w / 2);
  const hh = Math.max(1, r.h / 2);
  let t;
  if (r.kind === 'ellipse') t = 1 / Math.hypot(dx / hw, dy / hh);
  else if (r.kind === 'diamond') t = 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh);
  else if (r.kind === 'triangle') t = rayPoly([[0, -hh], [hw, hh], [-hw, hh]], dx, dy);
  else t = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity);
  return [cx + dx * t + (dx / d) * GAP, cy + dy * t + (dy / d) * GAP];
}

const centerOf = (r) => [r.x + r.w / 2, r.y + r.h / 2];
const inside = (r, x, y) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;

export function spaceObjects(s) {
  const { root, world, frames, ctx } = s;
  loadArrowStyle();
  const board = s.board;
  const items = () => board.items;
  const byId = (id) => items().find((i) => i.id === id);
  const content = (f) => f && f.querySelector(':scope > .so-arrow, :scope > .so-shape, :scope > .so-frame');

  function rectOf(it) {
    const f = frames.get(it.id);
    const hh = f && f.isConnected ? f.offsetHeight : (it.height || estimateH(it));
    return { x: it.x, y: it.y, w: it.w, h: hh || 40, kind: it.type === 'shape' ? it.kind : 'rect' };
  }
  function frameRect(it) {
    return { x: it.x, y: it.y, w: it.w, h: it.height || rectOf(it).h };
  }

  // ---------- arrows: routing ----------

  function endRect(end, lookup) {
    if (!end || !end.id) return null;
    const it = lookup ? lookup.get(end.id) : byId(end.id);
    return it ? rectOf(it) : null;
  }

  /** Points of an arrow in world coordinates: [start, control 1, control 2, end]. */
  function geometry(a, lookup) {
    const st = { ...ARROW_STYLE, ...(a.style || {}) };
    const A = endRect(a.from, lookup);
    const B = endRect(a.to, lookup);
    const spot = (end) => [+(end && end.x) || 0, +(end && end.y) || 0];
    const ra = A ? centerOf(A) : spot(a.from);
    const rb = B ? centerOf(B) : spot(a.to);
    let p1;
    let p2;
    let c1;
    let c2;
    const straight = st.line === 'straight' || (!A && !B);
    // Mind-map arrows (flow: 'h' or 'v', see features/ai-space.js) run sideways or up and down when there's room between the cards.
    const flow = A && B && ((a.flow === 'h' && (A.x + A.w < B.x || B.x + B.w < A.x) && 'h')
      || (a.flow === 'v' && (A.y + A.h < B.y || B.y + B.h < A.y) && 'v'));
    if (straight) {
      p1 = A ? boundary(A, rb[0], rb[1]) : ra;
      p2 = B ? boundary(B, ra[0], ra[1]) : rb;
      c1 = p1;
      c2 = p2;
    } else {
      // Leave each card straight out of the side that faces the other end.
      const side = (R, toward) => {
        const [cx, cy] = centerOf(R);
        const dx = toward[0] - cx;
        const dy = toward[1] - cy;
        if (flow) return flow === 'h' ? [Math.sign(dx), 0] : [0, Math.sign(dy)];
        return Math.abs(dx) / Math.max(1, R.w) >= Math.abs(dy) / Math.max(1, R.h)
          ? [Math.sign(dx) || 1, 0] : [0, Math.sign(dy) || 1];
      };
      const n1 = A ? side(A, rb) : null;
      const n2 = B ? side(B, ra) : null;
      p1 = A ? boundary(A, ra[0] + n1[0] * 1e5, ra[1] + n1[1] * 1e5) : ra;
      p2 = B ? boundary(B, rb[0] + n2[0] * 1e5, rb[1] + n2[1] * 1e5) : rb;
      const k = flow ? Math.abs(flow === 'h' ? p2[0] - p1[0] : p2[1] - p1[1]) / 2 : clamp(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) * 0.45, 24, 180);
      c1 = A ? [p1[0] + n1[0] * k, p1[1] + n1[1] * k] : p1;
      c2 = B ? [p2[0] + n2[0] * k, p2[1] + n2[1] * k] : p2;
    }
    const mid = straight
      ? [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2]
      : [0.125 * p1[0] + 0.375 * c1[0] + 0.375 * c2[0] + 0.125 * p2[0], 0.125 * p1[1] + 0.375 * c1[1] + 0.375 * c2[1] + 0.125 * p2[1]];
    return { pts: [p1, c1, c2, p2], mid, straight };
  }

  /** Lay out an arrow's box around its path and draw it. */
  function route(a, f = frames.get(a.id), lookup = null) {
    if (!f) return;
    const g = geometry(a, lookup);
    const xs = [...g.pts.map((p) => p[0]), g.mid[0]];
    const ys = [...g.pts.map((p) => p[1]), g.mid[1]];
    const x = Math.floor(Math.min(...xs) - PAD);
    const y = Math.floor(Math.min(...ys) - PAD);
    const w = Math.ceil(Math.max(...xs) + PAD) - x;
    const hh = Math.ceil(Math.max(...ys) + PAD) - y;
    Object.assign(a, { x, y, w, h: hh, ox: x, oy: y });
    const set = (k, v) => { if (f.style[k] !== `${v}px`) f.style[k] = `${v}px`; };
    set('left', x); set('top', y); set('width', w); set('height', hh);
    const box = content(f);
    if (!box || !box.cnDraw) return;
    box.cnDraw({ pts: g.pts.map(([px, py]) => [px - x, py - y]), mid: [g.mid[0] - x, g.mid[1] - y], straight: g.straight });
    const bar = box.querySelector('.so-abar');
    if (bar) {
      // Sit above the middle of the line; for flat lines, clear the whole stretch under the bar.
      const [p1, c1, c2, p2] = g.pts;
      let top = g.mid[1] - 20;
      if (Math.abs(p2[1] - p1[1]) < Math.abs(p2[0] - p1[0]) * 0.5) {
        for (let i = 0; i <= 24; i++) {
          const t = i / 24;
          const u = 1 - t;
          const px = u * u * u * p1[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p2[0];
          const py = u * u * u * p1[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p2[1];
          if (Math.abs(px - g.mid[0]) < 130) top = Math.min(top, py - 14);
        }
      }
      bar.style.left = `${Math.round(g.mid[0] - x)}px`;
      bar.style.top = `${Math.round(top - y)}px`;
    }
  }

  /** Free ends of an arrow follow when the arrow itself was moved (dragged, duplicated, nudged). */
  function followOwnMove(a) {
    if (a.ox == null || a.oy == null) return;
    const dx = a.x - a.ox;
    const dy = a.y - a.oy;
    if (!dx && !dy) return;
    for (const end of [a.from, a.to]) {
      if (end && !end.id) { end.x = Math.round(end.x + dx); end.y = Math.round(end.y + dy); }
    }
  }

  // ---------- watching cards ----------

  let frameDrag = null; // { frame, fx, fy, kids: [{ it, x, y }], ends: [{ a, end, x, y }] }

  function followFrame() {
    const fd = frameDrag;
    const dx = fd.frame.x - fd.fx;
    const dy = fd.frame.y - fd.fy;
    const routeNow = new Set();
    for (const k of fd.kids) {
      const nx = k.x + dx;
      const ny = k.y + dy;
      if (k.it.x === nx && k.it.y === ny) continue;
      k.it.x = nx;
      k.it.y = ny;
      delete k.it.auto;
      const f = frames.get(k.it.id);
      if (f) { f.style.left = `${nx}px`; f.style.top = `${ny}px`; }
    }
    for (const e of fd.ends) {
      e.end.x = e.x + dx;
      e.end.y = e.y + dy;
      routeNow.add(e.a);
    }
    return routeNow;
  }

  function dropDangling(ids) {
    for (const a of items().filter(isArrow)) {
      const lost = [a.from, a.to].some((end) => end && end.id && !ids.has(end.id));
      if (lost) s.removeItem(a);
    }
  }

  function onMutations(records) {
    if (!root.isConnected) return;
    const changed = new Set();
    const touchedArrows = new Set();
    const fresh = new Set();
    let removed = false;
    for (const r of records) {
      if (r.type === 'attributes') {
        const el = r.target;
        const f = el.closest ? el.closest('.sitem') : null;
        if (!f || !f.dataset.id) continue;
        if (f.classList.contains('t-arrow')) { if (el === f) touchedArrows.add(f.dataset.id); } else changed.add(f.dataset.id);
      } else {
        r.addedNodes.forEach((n) => {
          if (!n.classList || !n.classList.contains('sitem')) return;
          if (n.classList.contains('t-arrow')) fresh.add(n.dataset.id);
          else { changed.add(n.dataset.id); decorate(n); }
        });
        if (r.removedNodes.length) removed = true;
      }
    }
    const lookup = new Map(items().map((i) => [i.id, i]));
    if (removed || fresh.size) dropDangling(new Set(lookup.keys()));
    const routeNow = frameDrag && changed.has(frameDrag.frame.id) ? followFrame() : new Set();
    for (const a of items()) {
      if (!isArrow(a)) continue;
      if (fresh.has(a.id)) { decorate(frames.get(a.id)); followOwnMove(a); route(a, undefined, lookup); continue; }
      if (touchedArrows.has(a.id) && (a.x !== a.ox || a.y !== a.oy)) { followOwnMove(a); route(a, undefined, lookup); continue; }
      if (routeNow.has(a) || (a.from && changed.has(a.from.id)) || (a.to && changed.has(a.to.id))) route(a, undefined, lookup);
    }
  }

  const mo = new MutationObserver(onMutations);
  mo.observe(world, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });

  // ---------- bars on selected objects ----------

  function decorate(f) {
    if (!f || f.dataset.soDone) return;
    const it = byId(f.dataset.id);
    if (!it || (['arrow', 'shape', 'frame'].includes(it.type) && !content(f))) return; // no content: it can't be shown
    if (it.type === 'arrow') { f.dataset.soDone = '1'; content(f).append(arrowBar(it, f)); }
    // Shape and frame buttons are shown in the Space selection toolbar (see space.js, cnSelTools).
    else if (it.type === 'shape') { f.dataset.soDone = '1'; f.cnSelTools = [...shapeTools(it, f), h('div', { class: 'so-bar-sep' })]; }
    else if (it.type === 'frame') {
      f.dataset.soDone = '1';
      f.cnSelTools = [h('button', {
        class: 'ibtn', title: 'Rename', 'aria-label': 'Rename frame', onclick: () => content(f).cnFocus(),
      }, icon('pencil', 16)), h('div', { class: 'so-bar-sep' })];
    }
  }

  function swatch(kind, c) {
    const sw = h('span', { class: `so-sw ${kind}${c === 'none' ? ' none' : ''}` });
    if (kind === 'fill') sw.style.background = fillVar(c);
    else if (kind === 'ring') sw.style.borderColor = lineVar(c);
    else sw.style.background = lineVar(c);
    return sw;
  }

  let pal = null;
  function closePalette() {
    if (!pal) return;
    document.removeEventListener('pointerdown', pal.off, true);
    document.removeEventListener('keydown', pal.key, true);
    pal.el.remove();
    pal = null;
  }
  function openPalette(anchor, colors, current, kind, onPick) {
    const again = pal && pal.anchor === anchor;
    closePalette();
    if (again) return;
    const name = (c) => (c === 'none' && kind !== 'fill' ? 'No border' : COLOR_NAMES[c]);
    const el = h('div', { class: 'popover so-pal', role: 'dialog', 'aria-label': kind === 'fill' ? 'Fill color' : 'Line color' },
      colors.map((c) => h('button', {
        class: `so-pal-btn${c === current ? ' on' : ''}`, title: name(c), 'aria-label': name(c),
        onclick: () => { closePalette(); onPick(c); },
      }, swatch(kind === 'fill' ? 'fill' : 'line', c))));
    document.body.append(el);
    const r = anchor.getBoundingClientRect();
    const pr = el.getBoundingClientRect();
    el.style.left = `${Math.round(clamp(r.left + r.width / 2 - pr.width / 2, 8, innerWidth - pr.width - 8))}px`;
    el.style.top = `${Math.round(r.top - pr.height - 8 > 8 ? r.top - pr.height - 8 : r.bottom + 8)}px`;
    const off = (e) => { if (!el.contains(e.target) && !anchor.contains(e.target)) closePalette(); };
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closePalette(); } };
    document.addEventListener('pointerdown', off, true);
    document.addEventListener('keydown', key, true);
    pal = { el, off, key, anchor };
  }

  function shapeTools(it, f) {
    const kindBtn = h('button', { class: 'ibtn', title: 'Shape', 'aria-label': 'Change shape' });
    const fillBtn = h('button', { class: 'ibtn', title: 'Fill', 'aria-label': 'Fill color' });
    const lineBtn = h('button', { class: 'ibtn', title: 'Border', 'aria-label': 'Border color' });
    const paint = () => {
      kindBtn.replaceChildren(shapeIcon(it.kind, null, null, 16));
      fillBtn.replaceChildren(swatch('fill', it.fill || 'white'));
      lineBtn.replaceChildren(swatch('ring', it.stroke || 'ink'));
    };
    const apply = () => { const b = content(f); if (b && b.cnLayout) b.cnLayout(); paint(); ctx.change(); };
    kindBtn.addEventListener('click', () => {
      closePalette();
      const r = kindBtn.getBoundingClientRect();
      openMenu({ x: r.left, y: r.bottom + 6, flipY: r.top }, SHAPES.map((sh) => ({
        label: sh.label, icon: sh.icon, active: it.kind === sh.kind,
        onClick: () => { it.kind = sh.kind; shapeKind = sh.kind; apply(); },
      })));
    });
    fillBtn.addEventListener('click', () => openPalette(fillBtn, FILL_COLORS, it.fill || 'white', 'fill', (c) => { it.fill = c; apply(); }));
    lineBtn.addEventListener('click', () => openPalette(lineBtn, ['none', ...LINE_COLORS], it.stroke || 'ink', 'line', (c) => { it.stroke = c; apply(); }));
    paint();
    return [kindBtn, fillBtn, lineBtn];
  }

  const mini = (...parts) => {
    const sv = svgEl('svg', { width: 18, height: 18, viewBox: '0 0 18 18', 'aria-hidden': 'true', class: 'ic' });
    for (const [d, extra] of parts) sv.append(svgEl('path', { d, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', ...extra }));
    return sv;
  };
  const headPath = (x, dir) => `M${x - dir * 4} 5.5 L${x} 9 L${x - dir * 4} 12.5`;
  const LINE_ICON = { curved: () => mini(['M3 14 C3 6 15 12 15 4']), straight: () => mini(['M3 14 L15 4']) };
  const DASH_ICON = { solid: () => mini(['M2.5 9 H15.5']), dashed: () => mini(['M2.5 9 H15.5', { 'stroke-dasharray': '3 2.6' }]) };
  const HEAD_ICON = {
    end: () => mini(['M2.5 9 H15'], [headPath(15.5, 1)]),
    both: () => mini(['M3 9 H15'], [headPath(15.5, 1)], [headPath(2.5, -1)]),
    none: () => mini(['M2.5 9 H15.5']),
  };
  const NEXT_HEAD = { end: 'both', both: 'none', none: 'end' };

  function arrowBar(a, f) {
    const lineBtn = h('button', { class: 'ibtn' });
    const dashBtn = h('button', { class: 'ibtn' });
    const headBtn = h('button', { class: 'ibtn' });
    const colorBtn = h('button', { class: 'ibtn', title: 'Color', 'aria-label': 'Arrow color' });
    const st = () => ({ ...ARROW_STYLE, ...(a.style || {}) });
    // Plain: a gray line with no arrowheads.
    const plainBtn = h('button', { class: 'ibtn cx-plain' }, 'Plain');
    const isPlain = () => st().head === 'none' && st().color === 'gray';
    const paint = () => {
      const v = st();
      plainBtn.classList.toggle('on', isPlain());
      plainBtn.setAttribute('aria-pressed', String(isPlain()));
      plainBtn.title = isPlain() ? 'Plain line (click for an arrow)' : 'Plain gray line, no arrowheads';
      lineBtn.replaceChildren(LINE_ICON[v.line === 'straight' ? 'straight' : 'curved']());
      lineBtn.title = v.line === 'straight' ? 'Straight line (click for curved)' : 'Curved line (click for straight)';
      dashBtn.replaceChildren(DASH_ICON[v.dash === 'dashed' ? 'dashed' : 'solid']());
      dashBtn.title = v.dash === 'dashed' ? 'Dashed (click for solid)' : 'Solid (click for dashed)';
      headBtn.replaceChildren(HEAD_ICON[NEXT_HEAD[v.head] ? v.head : 'end']());
      headBtn.title = { end: 'Arrowhead at the end', both: 'Arrowheads at both ends', none: 'No arrowheads' }[v.head] || 'Arrowheads';
      colorBtn.replaceChildren(swatch('line', v.color));
      [lineBtn, dashBtn, headBtn].forEach((b) => b.setAttribute('aria-label', b.title));
    };
    const set = (props) => {
      a.style = { ...st(), ...props };
      arrowStyle = { ...a.style };
      settings().arrowStyle = { ...a.style };
      api.saveLibrary();
      paint();
      route(a, f);
      ctx.change();
    };
    lineBtn.addEventListener('click', () => set({ line: st().line === 'straight' ? 'curved' : 'straight' }));
    dashBtn.addEventListener('click', () => set({ dash: st().dash === 'dashed' ? 'solid' : 'dashed' }));
    headBtn.addEventListener('click', () => set({ head: NEXT_HEAD[st().head] || 'both' }));
    colorBtn.addEventListener('click', () => openPalette(colorBtn, LINE_COLORS, st().color, 'line', (c) => set({ color: c })));
    plainBtn.addEventListener('click', () => set(isPlain() ? { head: ARROW_STYLE.head, color: ARROW_STYLE.color } : { head: 'none', color: 'gray' }));
    paint();
    return h('div', { class: 'so-abar' }, lineBtn, dashBtn, headBtn, colorBtn, plainBtn, h('div', { class: 'so-bar-sep' }),
      h('button', { class: 'ibtn', title: 'Add label', 'aria-label': 'Add label', onclick: () => content(f).cnFocus() }, icon('type', 16)),
      h('button', { class: 'ibtn', title: 'Delete (Del)', 'aria-label': 'Delete arrow', onclick: () => s.removeItem(a) }, icon('trash-2', 16)));
  }

  // ---------- finding cards under the pointer ----------

  function cardAt(cx, cy, exclude) {
    for (const el of document.elementsFromPoint(cx, cy)) {
      const f = el.closest && el.closest('.sitem');
      if (!f || !world.contains(f) || f.classList.contains('t-arrow') || f.classList.contains('so-live')) continue;
      const it = byId(f.dataset.id);
      if (!it || isArrow(it)) continue;
      return it === exclude ? null : it;
    }
    return null;
  }
  let targetEl = null;
  function markTarget(it) {
    const f = it ? frames.get(it.id) : null;
    if (f === targetEl) return;
    if (targetEl) targetEl.classList.remove('so-target');
    targetEl = f;
    if (f) f.classList.add('so-target');
  }

  // ---------- tools ----------

  function drag(e, onMove, onUp) {
    const sx = e.clientX;
    const sy = e.clientY;
    let moved = false;
    const move = (ev) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
      moved = true;
      onMove(ev);
    };
    const up = (ev) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      document.body.classList.remove('grabbing');
      onUp(ev, moved);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  function placeTool(e, type) {
    const p0 = s.toWorld(e.clientX, e.clientY);
    let p1 = p0;
    const ghost = h('div', { class: `so-ghost g-${type}` });
    const rectNow = (ev) => {
      let w = Math.abs(p1.x - p0.x);
      let hh = Math.abs(p1.y - p0.y);
      if (type === 'shape' && ev && ev.shiftKey) { w = hh = Math.max(w, hh); }
      return { x: p1.x < p0.x ? p0.x - w : p0.x, y: p1.y < p0.y ? p0.y - hh : p0.y, w, h: hh };
    };
    drag(e, (ev) => {
      p1 = s.toWorld(ev.clientX, ev.clientY);
      if (!ghost.isConnected) world.append(ghost);
      const r = rectNow(ev);
      Object.assign(ghost.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
      if (type === 'shape') ghost.style.borderRadius = shapeKind === 'ellipse' ? '50%' : shapeKind === 'rounded' ? '12px' : '2px';
    }, (ev, moved) => {
      ghost.remove();
      const [dw, dh] = DEFAULT_SIZE[type];
      const [mw, mh] = MIN[type];
      let r = moved ? rectNow(ev) : null;
      if (!r || (r.w < mw && r.h < mh)) r = { x: p0.x - dw / 2, y: p0.y - dh / 2, w: dw, h: dh };
      const props = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(Math.max(mw, r.w)), height: Math.round(Math.max(mh, r.h)) };
      if (type === 'shape') props.kind = shapeKind;
      s.addItem(newItem(type, props), 'end');
      s.pickTool('select');
    });
  }

  const linked = (a, b, bothWays) => items().find((l) => isArrow(l) && l.from && l.to
    && ((l.from.id === a && l.to.id === b) || (bothWays && l.from.id === b && l.to.id === a)));

  /** Draws an arrow from the pointer. `dotOf` is the card whose connection dot was dragged. */
  function arrowTool(e, dotOf = null) {
    const start = dotOf || cardAt(e.clientX, e.clientY, null);
    const p0 = s.toWorld(e.clientX, e.clientY);
    const live = newItem('arrow', {
      id: 'live', from: start ? { id: start.id } : { x: Math.round(p0.x), y: Math.round(p0.y) },
      to: { x: Math.round(p0.x), y: Math.round(p0.y) }, style: { ...arrowStyle },
    });
    const f = h('div', { class: 'sitem t-arrow so-live' }, objectWidget(live, { mode: 'space', change() {} }));
    drag(e, (ev) => {
      if (!f.isConnected) world.append(f);
      const over = cardAt(ev.clientX, ev.clientY, start);
      const p = s.toWorld(ev.clientX, ev.clientY);
      live.to = over ? { id: over.id } : { x: Math.round(p.x), y: Math.round(p.y) };
      markTarget(over);
      route(live, f);
    }, (ev, moved) => {
      f.remove();
      markTarget(null);
      if (!moved) return;
      const p = s.toWorld(ev.clientX, ev.clientY);
      if (!start && !live.to.id && Math.hypot(p.x - p0.x, p.y - p0.y) < 16) return;
      if (dotOf && !live.to.id) {
        // Dropped back on or right beside its own card: never mind.
        const r = rectOf(dotOf);
        const m = 30 / s.view.z;
        if (inside({ x: r.x - m, y: r.y - m, w: r.w + m * 2, h: r.h + m * 2 }, p.x, p.y)) return;
      }
      const same = dotOf && live.to.id && linked(dotOf.id, live.to.id);
      if (same) { s.select(same); return; }
      s.addItem(newItem('arrow', { from: live.from, to: live.to, style: { ...arrowStyle } }));
      s.pickTool('select');
    });
  }

  /** Joins cards with arrows in the order given, skipping pairs that are already joined. */
  function connect(cards) {
    let added = 0;
    for (let i = 1; i < cards.length; i++) {
      const [a, b] = [cards[i - 1], cards[i]];
      if (linked(a.id, b.id, true)) continue;
      s.addItem(newItem('arrow', { from: { id: a.id }, to: { id: b.id }, style: { ...arrowStyle } }));
      added++;
    }
    if (!added) toast('These cards are already connected.');
  }

  // ---------- editing arrows ----------

  function arrowDown(e, a, f) {
    const t = e.target;
    if (t.closest('.so-abar')) { e.stopPropagation(); return; }
    const box = content(f);
    if (box.classList.contains('editing') && t.closest('.so-label')) { e.stopPropagation(); return; }
    e.preventDefault();
    e.stopPropagation();
    const ae = document.activeElement;
    if (ae && ae !== document.body && !f.contains(ae)) ae.blur();
    s.select(a);
    const handle = t.closest('.so-end');
    if (handle) {
      const which = handle.dataset.end;
      const other = a[which === 'from' ? 'to' : 'from'];
      const otherIt = other && other.id ? byId(other.id) : null;
      const before = JSON.stringify(a[which]);
      document.body.classList.add('grabbing');
      drag(e, (ev) => {
        const over = cardAt(ev.clientX, ev.clientY, otherIt);
        const p = s.toWorld(ev.clientX, ev.clientY);
        a[which] = over ? { id: over.id } : { x: Math.round(p.x), y: Math.round(p.y) };
        markTarget(over);
        route(a, f);
      }, () => {
        markTarget(null);
        if (JSON.stringify(a[which]) !== before) ctx.change();
      });
      return;
    }
    // Drag the whole arrow: its free ends move, attached ends stay put.
    const ends = [a.from, a.to].filter((en) => en && !en.id).map((en) => ({ en, x: en.x, y: en.y }));
    if (!ends.length) return;
    const sx = e.clientX;
    const sy = e.clientY;
    drag(e, (ev) => {
      document.body.classList.add('grabbing');
      const dx = (ev.clientX - sx) / s.view.z;
      const dy = (ev.clientY - sy) / s.view.z;
      for (const k of ends) { k.en.x = Math.round(k.x + dx); k.en.y = Math.round(k.y + dy); }
      route(a, f);
    }, (_ev, moved) => { if (moved) ctx.change(); });
  }

  // ---------- resizing shapes, frames, charts and embeds ----------

  function resizeDown(e, it, f) {
    e.preventDefault();
    e.stopPropagation();
    s.select(it);
    const sx = e.clientX;
    const sy = e.clientY;
    const w0 = it.w;
    const h0 = it.height || f.offsetHeight;
    const [mw, mh] = MIN[it.type];
    const box = content(f) || [...f.children].find((k) => k.cnLayout);
    document.body.classList.add('grabbing');
    drag(e, (ev) => {
      document.body.classList.add('grabbing');
      let w = Math.max(mw, Math.round(w0 + (ev.clientX - sx) / s.view.z));
      let hh = Math.max(mh, Math.round(h0 + (ev.clientY - sy) / s.view.z));
      if (ev.shiftKey && h0) {
        const k = Math.max(w / w0, hh / h0);
        w = Math.max(mw, Math.round(w0 * k));
        hh = Math.max(mh, Math.round(h0 * k));
      }
      it.w = w;
      it.height = hh;
      f.style.width = `${w}px`;
      if (box && box.cnLayout) box.cnLayout();
    }, (_ev, moved) => { if (moved) ctx.change(); });
  }

  // ---------- keeping Tidy's order in step with frames ----------

  let snap = null; // positions when a gesture started

  function takeSnapshot() {
    const pos = new Map();
    const fr = [];
    for (const it of items()) {
      if (isArrow(it)) continue;
      pos.set(it.id, { x: it.x, y: it.y });
      if (isFrame(it)) fr.push({ it, r: frameRect(it) });
    }
    snap = { pos, frames: fr };
  }

  /** The smallest frame that holds the middle of `r`. */
  function frameAt(r, list, self) {
    const [cx, cy] = centerOf(r);
    let best = null;
    for (const f of list) {
      if (f.it === self || !inside(f.r, cx, cy)) continue;
      if (!best || f.r.w * f.r.h < best.r.w * best.r.h) best = f;
    }
    return best ? best.it : null;
  }

  function placeInSection(it, F, now) {
    const list = items();
    list.splice(list.indexOf(it), 1);
    let end = list.indexOf(F);
    list.forEach((o, i) => {
      if (i > end && o !== F && !isArrow(o) && !isFrame(o) && frameAt(rectOf(o), now, o) === F) end = i;
    });
    list.splice(end + 1, 0, it);
  }

  /**
   * After a gesture: a new frame moves up to where its first card is in Tidy,
   * cards that landed in a frame join the end of its section, and new or
   * freed cards outside every frame go above the first frame.
   */
  function resection() {
    const old = snap;
    snap = null;
    if (!old || !root.isConnected) return;
    const list = items();
    const now = list.filter(isFrame).map((it) => ({ it, r: frameRect(it) }));
    if (!now.length) return;
    let changed = false;
    for (const F of now.map((f) => f.it)) {
      if (old.pos.has(F.id)) continue;
      const first = list.findIndex((o) => o !== F && !isArrow(o) && !isFrame(o) && frameAt(rectOf(o), now, o) === F);
      if (first >= 0 && first < list.indexOf(F)) {
        list.splice(list.indexOf(F), 1);
        list.splice(first, 0, F);
        changed = true;
      }
    }
    const sameRect = (a, b) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
    const framesSame = old.frames.length === now.length
      && now.every((f) => { const o = old.frames.find((x) => x.it === f.it); return o && sameRect(o.r, f.r); });
    for (const it of [...list]) {
      if (isArrow(it) || isFrame(it)) continue;
      const was = old.pos.get(it.id);
      if (was && was.x === it.x && was.y === it.y && framesSame) continue;
      const r = rectOf(it);
      const before = was ? frameAt({ ...r, x: was.x, y: was.y }, old.frames, it) : null;
      const after = frameAt(r, now, it);
      if (after && after !== before) { placeInSection(it, after, now); changed = true; continue; }
      // A loose card (new, or taken out of a frame) goes above the first frame,
      // so Tidy doesn't show it under a frame's heading.
      if (!after && (before || !was)) {
        const first = list.findIndex(isFrame);
        const at = list.indexOf(it);
        if (first >= 0 && at > first) { list.splice(at, 1); list.splice(first, 0, it); changed = true; }
      }
    }
    if (changed) ctx.change();
  }

  // ---------- pointer entry point ----------

  function onDown(e) {
    if (e.button !== 0) return;
    if (!(e.target === root || world.contains(e.target))) return;
    closePalette();
    takeSnapshot();
    const up = () => { window.removeEventListener('pointerup', up, true); frameDrag = null; setTimeout(resection, 0); };
    window.addEventListener('pointerup', up, true);

    const tool = s.tool();
    if (MINE.has(tool)) {
      e.preventDefault();
      e.stopPropagation();
      const ae = document.activeElement;
      if (ae && ae !== document.body && root.contains(ae)) ae.blur();
      if (tool === 'arrow') arrowTool(e); else placeTool(e, tool);
      return;
    }
    if (tool !== 'select') return;
    const f = e.target.closest('.sitem');
    const it = f && byId(f.dataset.id);
    if (!it) return;
    if (isArrow(it)) { arrowDown(e, it, f); return; }
    if (twoWay(it) && e.target.closest('.s-resize')) { resizeDown(e, it, f); return; }
    if (isFrame(it) && !e.target.closest('.s-bar, input, .s-resize')) {
      const r = frameRect(it);
      const kids = [];
      for (const o of items()) {
        if (o === it || isArrow(o)) continue;
        const or = rectOf(o);
        const holds = isFrame(o)
          ? or.x >= r.x && or.y >= r.y && or.x + or.w <= r.x + r.w && or.y + or.h <= r.y + r.h
          : inside(r, ...centerOf(or));
        if (holds) kids.push({ it: o, x: o.x, y: o.y });
      }
      const ends = [];
      for (const a of items().filter(isArrow)) {
        for (const end of [a.from, a.to]) if (end && !end.id && inside(r, end.x, end.y)) ends.push({ a, end, x: end.x, y: end.y });
      }
      frameDrag = { frame: it, fx: it.x, fy: it.y, kids, ends };
    }
  }
  root.addEventListener('pointerdown', onDown, true);

  function onDblClick(e) {
    const f = e.target.closest && e.target.closest('.sitem.t-arrow');
    if (!f || !world.contains(f) || e.target.closest('.so-abar, .so-end')) return;
    const box = content(f);
    if (box && box.cnFocus) box.cnFocus();
  }
  world.addEventListener('dblclick', onDblClick);

  // ---------- shape picker next to the toolbar ----------

  const kindBtns = SHAPES.map((sh) => h('button', {
    class: `tbtn${sh.kind === shapeKind ? ' on' : ''}`, title: sh.label, 'aria-label': sh.label,
    onclick: () => { shapeKind = sh.kind; kindBtns.forEach((b, i) => b.classList.toggle('on', SHAPES[i].kind === shapeKind)); },
  }, shapeIcon(sh.kind, null, null, 18)));
  const shapeBar = h('div', { class: 'so-shapebar', role: 'toolbar', 'aria-label': 'Shapes' }, kindBtns);
  root.append(shapeBar);

  /** Put a tool's options bar level with its button (the toolbar's height varies). */
  function alignBar(bar, label) {
    const btn = root.querySelector(`.toolbar [aria-label="${label}"]`);
    if (!btn || !bar) return;
    const rr = root.getBoundingClientRect();
    const br = btn.getBoundingClientRect();
    const tb = btn.closest('.toolbar').getBoundingClientRect();
    bar.style.left = `${Math.round(tb.right - rr.left + 8)}px`;
    bar.style.top = `${Math.round(br.top + br.height / 2 - rr.top)}px`;
    bar.style.transform = 'translateY(-50%)';
  }
  let lastTool = null;
  const toolMo = new MutationObserver(() => {
    const t = s.tool();
    if (t === lastTool) return;
    lastTool = t;
    if (t === 'shape') {
      kindBtns.forEach((b, i) => b.classList.toggle('on', SHAPES[i].kind === shapeKind));
      alignBar(shapeBar, 'Shape');
    }
    // The pen options sit next to the Draw button, which moved when these tools were added.
    if (t === 'draw') alignBar(root.querySelector('.penbar'), 'Draw');
  });
  toolMo.observe(root, { attributes: true, attributeFilter: ['class'] });

  return {
    connect,
    connectFrom: (e, it) => arrowTool(e, it),
    destroy() {
      mo.disconnect();
      toolMo.disconnect();
      closePalette();
      root.removeEventListener('pointerdown', onDown, true);
      world.removeEventListener('dblclick', onDblClick);
    },
  };
}
