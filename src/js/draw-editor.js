// The drawing editor: one component for the Draw view, for a drawing opened to
// the full window, and for drawing right on a card. It changes the item's `els`
// in place and calls change() after every gesture.
//
// Moving around: hold the right button and drag (or the middle one, or the
// space bar, or the hand tool). A right click that doesn't move opens a menu.

import { h, svgEl, clamp } from './dom.js';
import { icon } from './icons.js';
import { openMenu, closeMenu, placeFloating, pickFiles, toast } from './ui.js';
import { api, settings } from './api.js';
import { isViewOnly } from './shared-boards.js';
import { snapRect } from './space-snap.js';
import { importFile } from './media.js';
import { panelBody } from './draw-panel.js';
import { elNode, placeNode, drawingFile, drawingPng } from './draw-dom.js';
import {
  STYLE, SHAPES, LINEAR, POINTY, HOLDS_TEXT, STICKS, newEl, newId, elsOf, isScene, toScene, setPts, absPts, boundsOf, boundsOfAll, inkBounds,
  toWorld, toLocal, rot, centerOf, polygon, sampleLine, stick, stickAt, shapeAt, hits, inside, textArea, textLines, fitText, fontOf, lineHeight, colorOf,
  moveEl, turnEl, scaleEl, copyEls, penWidths, camOf, fitCam, SIZES,
} from './draw-core.js';

export const TOOLS = [
  { t: 'select', icon: 'mouse-pointer-2', label: 'Select', keys: 'V1', hint: 'Hold the right button and drag to move around. Double-click to type.' },
  { t: 'hand', icon: 'hand', label: 'Move around', keys: 'H', hint: 'Drag to move around. The right button does this with any tool.', extra: true },
  { t: 'rect', icon: 'square', label: 'Rectangle', keys: 'R2', hint: 'Drag to draw. Shift makes a square, Alt draws from the center.' },
  { t: 'diamond', icon: 'diamond', label: 'Diamond', keys: 'D3', hint: 'Drag to draw. Shift keeps it even, Alt draws from the center.' },
  { t: 'ellipse', icon: 'circle', label: 'Ellipse', keys: 'O4', hint: 'Drag to draw. Shift makes a circle, Alt draws from the center.' },
  { t: 'arrow', icon: 'move-right', label: 'Arrow', keys: 'A5', hint: 'Drag from one shape to another to connect them. Click for a line with several points.' },
  { t: 'line', icon: 'minus', label: 'Line', keys: 'L6', hint: 'Drag for a straight line. Click for several points, and Esc or double-click to finish.' },
  { t: 'pen', icon: 'pencil', label: 'Draw', keys: 'P7', hint: 'Draw freely.' },
  { t: 'text', icon: 'type', label: 'Text', keys: 'T8', hint: 'Click to type. Double-click a shape to write inside it.' },
  { t: 'note', icon: 'sticky-note', label: 'Note', keys: 'N9', hint: 'Click or drag to add a note.', extra: true },
  { t: 'image', icon: 'image', label: 'Image', keys: 'I', extra: true },
  { t: 'eraser', icon: 'eraser', label: 'Eraser', keys: 'E0', hint: 'Drag over what you want to remove.' },
  { t: 'laser', icon: 'wand-sparkles', label: 'Laser pointer', keys: 'K', hint: 'Draw something that fades away, to point at things.', extra: true },
];
const toolOf = (t) => TOOLS.find((x) => x.t === t);
const MIME = 'application/x-canvasnotes-drawing+json';
const DRAWS = new Set(['rect', 'diamond', 'ellipse', 'arrow', 'line', 'pen', 'text', 'note']);

let clip = null; // copied elements, for the menu's Paste
let clipStyle = null;
let locked = false; // keep the tool after drawing, in every editor

// The look of new elements is remembered.
const style = () => ({ ...STYLE, ...(settings().drawStyle || {}) });
let saving = 0;
function remember(k, v) {
  if (!(k in STYLE)) return;
  settings().drawStyle = { ...(settings().drawStyle || {}), [k]: v };
  clearTimeout(saving);
  saving = setTimeout(() => api.saveLibrary(), 800);
}

/** The settings an element has. */
const USES = {
  rect: 's bg fill sw ss ro ed font fs ta va op', diamond: 's bg fill sw ss ro ed font fs ta va op', ellipse: 's bg fill sw ss ro font fs ta va op',
  arrow: 's sw ss ro kind a0 a1 font fs op', line: 's bg fill sw ss ro kind op', pen: 's bg sw pen op', text: 's font fs ta op', note: 's nbg ro ed font fs ta va op', image: 'op',
};
for (const k of Object.keys(USES)) USES[k] = new Set(USES[k].split(' '));
const readProp = (el, k) => (k === 'pen' ? (el.hl ? 'mark' : el.ws ? 'var' : 'even') : k === 'nbg' ? el.bg : k === 'op' ? el.op ?? 100 : k === 'bg' ? el.bg || 'none' : el[k]);

function writeProp(el, k, v) {
  if (k === 'nbg') el.bg = v;
  else if (k === 'pen') {
    delete el.hl; delete el.ws;
    if (v === 'mark') { el.hl = true; el.bg = 'none'; } else if (v === 'var') el.ws = penWidths(el.pts);
  } else if (k === 'kind') {
    if (el.t === 'line' && v === 'elbow') return;
    if (v === 'elbow' && el.pts.length > 2) { const P = absPts(el); setPts(el, [P[0], P[P.length - 1]]); }
    if (v !== 'elbow') { delete el.d0; delete el.d1; }
    el.kind = v;
  } else el[k] = v;
  if (['font', 'fs', 'ta'].includes(k)) fitText(el);
}

/** Where each editor was, so undo and coming back don't move the view or change the tool. */
const sessions = new Map();

/**
 * o: {
 *   key        remembers the view and tool under this name
 *   item()     the drawing
 *   change()   it changed (save it)
 *   card       drawing on a card: small toolbar, the view is kept in item.cam
 *   tool       the first tool
 *   left, right, corner   nodes for the top left, the top right and beside the zoom
 *   resume     go on with the view it had (the card was drawn again)
 *   onEscape() Esc with nothing left to cancel
 *   onExpand() the card's button for the full window
 * }
 */
export function createDrawEditor(o) {
  const was = sessions.get(o.key) || {};
  /** The list to work on. What can't be drawn is left out: others may have written it. */
  const listOf = (d) => {
    toScene(d);
    const good = elsOf(d);
    if (good.length !== d.els.length) d.els = good;
    return d.els;
  };
  let it = o.item();
  let els = listOf(it);
  let cam = null;
  const viewing = isViewOnly(api.openId()); // someone else's board: only looking around
  let tool = viewing ? 'hand' : was.tool || o.tool || 'select';
  const sel = new Set((was.sel || []).filter((id) => els.some((el) => el.id === id)));
  let deep = null; // the group whose parts are picked one by one
  let typing = null; // { el, ta, finish }
  let multi = null; // a line that gets a point with every click
  let aim = null; // the shape an arrow end would stick to
  let marquee = null;
  let guides = [];
  let spaceDown = false;
  let gesture = false;
  let lastPt = null;
  let live = true;
  let W = 0;
  let H = 0;

  // ---------- parts ----------

  const layer = svgEl('g');
  const over = svgEl('g', { class: 'dw-over' });
  const svg = svgEl('svg', { class: 'dw-svg', role: 'img', 'aria-label': it.title || 'Drawing' });
  svg.append(layer, over);
  const stage = h('div', { class: 'dw-stage' }, svg);
  const root = h('div', { class: `dw nodrag${o.card ? ' dw-card' : ' dw-full'}${viewing ? ' dw-viewing' : ''}`, tabindex: '0' }, stage);
  const empty = h('div', { class: 'dw-empty' }, h('div', { class: 'dw-empty-t' }, o.card ? 'Draw here' : 'An empty drawing'), o.card || viewing ? null : h('div', {}, 'Pick a tool above, or start drawing.'));
  stage.append(empty);

  // ---------- view ----------

  const toScreen = (x, y) => [(x - cam.cx) * cam.z + W / 2, (y - cam.cy) * cam.z + H / 2];
  /** A pointer position in the stage's own pixels (a card may be scaled by the canvas around it). */
  function local(ev) {
    const r = stage.getBoundingClientRect();
    const k = r.width / (W || 1) || 1;
    return [(ev.clientX - r.left) / k, (ev.clientY - r.top) / k];
  }
  const fromLocal = ([x, y]) => [(x - W / 2) / cam.z + cam.cx, (y - H / 2) / cam.z + cam.cy];
  const pt = (ev) => fromLocal(local(ev));

  function applyCam() {
    layer.setAttribute('transform', `translate(${W / 2 - cam.cx * cam.z} ${H / 2 - cam.cy * cam.z}) scale(${cam.z})`);
    if (!o.card) {
      const step = 20 * cam.z * (cam.z < 0.35 ? 4 : cam.z < 0.7 ? 2 : 1);
      stage.style.backgroundSize = `${step}px ${step}px`;
      stage.style.backgroundPosition = `${(W / 2 - cam.cx * cam.z) % step}px ${(H / 2 - cam.cy * cam.z) % step}px`;
    }
    if (zoomLabel) zoomLabel.textContent = `${Math.round(cam.z * 100)}%`;
    if (typing) typing.place();
    paintOver();
    fitBtn.hidden = !(it.cam && it.cam.hand);
  }
  let camTimer = 0;
  const tidyCam = () => ({ cx: Math.round(cam.cx * 10) / 10, cy: Math.round(cam.cy * 10) / 10, z: Math.round(cam.z * 1000) / 1000 });
  /** The view was moved by hand: a card keeps showing that part. */
  function camMoved() {
    applyCam();
    if (!o.card) return;
    it.cam = { ...tidyCam(), hand: true };
    fitBtn.hidden = false;
    clearTimeout(camTimer);
    camTimer = setTimeout(() => { camTimer = 0; o.change(); }, 400);
  }
  function zoomAt(x, y, k) {
    const z = clamp(cam.z * k, 0.05, 8);
    const [px, py] = fromLocal([x, y]);
    cam = { cx: px - (x - W / 2) / z, cy: py - (y - H / 2) / z, z };
    camMoved();
  }
  const zoomBy = (k) => zoomAt(W / 2, H / 2, k);
  function fit(list = els, max = 1) {
    const b = list.length ? inkBounds(list) : null;
    if (!b) cam = { cx: 0, cy: 0, z: 1 };
    else if (o.card) cam = fitCam(list, W, H, 24, max);
    else {
      // Leave room for the bars and the panel.
      const [l, t] = [W > 900 ? 230 : 40, 80];
      const z = clamp(Math.min((W - l - 40) / b.w, (H - t - 70) / b.h), 0.05, max);
      cam = { cx: b.x + b.w / 2 - (l - 40) / 2 / z, cy: b.y + b.h / 2 - (t - 70) / 2 / z, z };
    }
    if (o.card) { if (it.cam) { delete it.cam; o.change(); } applyCam(); } else applyCam();
  }

  const ro = new ResizeObserver(() => {
    const [w, hh] = [stage.clientWidth, stage.clientHeight];
    if (!w || !hh || (w === W && hh === H)) return;
    W = w; H = hh;
    root.classList.toggle('narrow', W < (o.card ? 600 : 860));
    root.classList.toggle('tiny', W < 560);
    root.classList.toggle('mini', !!o.card && W < 440); // room for the main tools only
    root.style.setProperty('--dw-w', `${W}px`);
    if (!cam) { if ((!o.card || o.resume) && was.cam) cam = { ...was.cam }; else if (o.card) cam = camOf(it, els, W, H); else { fit(); } }
    else if (o.card && !it.cam && !gesture && !typing) cam = camOf(it, els, W, H);
    applyCam();
  });

  // ---------- painting ----------

  const nodes = new Map();
  const byId = () => new Map(els.map((el) => [el.id, el]));
  function draw(el) {
    const n = elNode(el, { noText: !!typing && typing.el === el });
    const old = nodes.get(el.id);
    if (old && old.parentNode === layer) old.replaceWith(n); else layer.append(n);
    nodes.set(el.id, n);
  }
  function drawAll() {
    nodes.clear();
    layer.replaceChildren(...els.map((el) => { const n = elNode(el, { noText: !!typing && typing.el === el }); nodes.set(el.id, n); return n; }));
    empty.hidden = els.length > 0;
  }
  function addEl(el) {
    els.push(el);
    draw(el);
    empty.hidden = true;
  }
  function dropEls(ids) {
    for (let i = els.length - 1; i >= 0; i--) if (ids.has(els[i].id)) { const n = nodes.get(els[i].id); if (n) n.remove(); nodes.delete(els[i].id); els.splice(i, 1); }
    ids.forEach((id) => sel.delete(id));
    empty.hidden = els.length > 0;
  }

  /** Arrows follow the shapes in ids. */
  function follow(ids) {
    const map = byId();
    for (const el of els) if (el.t === 'arrow' && ((el.b0 && ids.has(el.b0.id)) || (el.b1 && ids.has(el.b1.id))) && stick(el, map)) draw(el);
  }

  /** A gesture ended with a change. */
  function done() {
    if (camTimer) { clearTimeout(camTimer); camTimer = 0; }
    if (o.card && cam && els.length && !(it.cam && it.cam.hand)) it.cam = tidyCam(); // what was just drawn stays where it is
    o.change();
    if (api.commit) api.commit();
    paintOver();
    refresh();
  }

  // ---------- selection ----------

  const chosen = () => els.filter((el) => sel.has(el.id));
  const withGroup = (el) => (el.g && el.g !== deep ? els.filter((x) => x.g === el.g).map((x) => x.id) : [el.id]);
  function select(ids, add = false) {
    if (!add) sel.clear();
    for (const id of ids) sel.add(id);
    paintOver();
    refresh();
  }
  const clear = () => { deep = null; if (sel.size) select([]); };
  const under = (x, y, any = false) => {
    const tol = 7 / cam.z;
    for (let i = els.length - 1; i >= 0; i--) if ((any || !els[i].lock) && hits(els[i], x, y, tol)) return els[i];
    return null;
  };

  const HANDLES = [['nw', 0, 0], ['n', 0.5, 0], ['ne', 1, 0], ['e', 1, 0.5], ['se', 1, 1], ['s', 0.5, 1], ['sw', 0, 1], ['w', 0, 0.5]];
  const CURSORS = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'];
  function cursorFor(hx, hy, r) {
    const a = Math.atan2(hy - 0.5, hx - 0.5) + r;
    return CURSORS[((Math.round(a / (Math.PI / 4)) % 4) + 4) % 4];
  }
  const line = (cls, d) => svgEl('path', { class: cls, d });

  function paintOver() {
    if (!cam) return;
    const kids = [];
    const mine = chosen();
    if (aim) {
      const P = polygon(aim).map(([x, y]) => toScreen(...toWorld(aim, x, y)));
      kids.push(line('dw-aim', `M${P.map((p) => p.map((v) => v.toFixed(1)).join(' ')).join('L')}Z`));
    }
    const frame = (b, r, cls, pad = 5) => {
      const [x, y] = toScreen(b.x, b.y);
      const [w, hh] = [b.w * cam.z, b.h * cam.z];
      const g = svgEl('g', { transform: `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${(r * 180) / Math.PI} ${w / 2} ${hh / 2})` });
      g.append(svgEl('rect', { class: cls, x: -pad, y: -pad, width: w + pad * 2, height: hh + pad * 2 }));
      kids.push(g);
      return { g, w, h: hh, pad };
    };
    const one = mine.length === 1 ? mine[0] : null;
    if (one && LINEAR.has(one.t)) {
      const P = absPts(one);
      if (!gesture || gesture === 'point') {
        kids.push(line('dw-frame', `M${sampleLine(one).map(([x, y]) => toScreen(x + one.x, y + one.y).map((v) => v.toFixed(1)).join(' ')).join('L')}`));
        if (!one.lock && !multi) {
          const dot = (x, y, cls, data) => {
            const [sx, sy] = toScreen(x, y);
            const g = svgEl('g', { class: cls, transform: `translate(${sx} ${sy})` });
            g.append(svgEl('circle', { r: 11, class: 'dw-hit', 'data-h': data }), svgEl('circle', { r: cls === 'dw-mid' ? 3.5 : 5 }));
            kids.push(g);
          };
          if (one.kind !== 'elbow') for (let i = 1; i < P.length; i++) {
            const len = Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]) * cam.z;
            if (len > 44) { const S = one.kind === 'curve' && P.length > 2 ? midOfPiece(one, i) : [(P[i][0] + P[i - 1][0]) / 2, (P[i][1] + P[i - 1][1]) / 2]; dot(...S, 'dw-mid', `m${i}`); }
          }
          P.forEach((p, i) => { if (one.kind !== 'elbow' || i === 0 || i === P.length - 1) dot(...p, 'dw-dot', `p${i}`); });
        }
      }
    } else if (mine.length) {
      if (!one) for (const el of mine) if (!LINEAR.has(el.t)) frame(el, el.r || 0, 'dw-frame thin', 2);
      const b = one || boundsOfAll(mine);
      const r = one ? one.r || 0 : 0;
      const { g, w, h: hh, pad } = frame(b, r, `dw-frame${!one || one.lock ? ' dashed' : ''}`);
      const still = mine.some((el) => el.lock) || typing || gesture === 'move';
      if (!still) {
        for (const [name, hx, hy] of HANDLES) {
          const corner = hx !== 0.5 && hy !== 0.5;
          if (!corner && (!one || w < 24 || hh < 24)) continue;
          if (one && one.t === 'text' && hx === 0.5) continue; // text gets taller by itself
          const x = -pad + hx * (w + pad * 2);
          const y = -pad + hy * (hh + pad * 2);
          const hit = corner ? svgEl('rect', { x: x - 9, y: y - 9, width: 18, height: 18 })
            : hy === 0.5 ? svgEl('rect', { x: x - 5, y: 6, width: 10, height: Math.max(4, hh - 12) }) : svgEl('rect', { x: 6, y: y - 5, width: Math.max(4, w - 12), height: 10 });
          hit.setAttribute('class', 'dw-hit');
          hit.setAttribute('data-h', name);
          hit.style.cursor = cursorFor(hx, hy, r);
          if (corner) g.append(svgEl('rect', { class: 'dw-h', x: x - 4, y: y - 4, width: 8, height: 8, rx: 2 }));
          g.append(hit);
        }
        const top = -pad - 20;
        g.append(svgEl('circle', { class: 'dw-h', cx: w / 2, cy: top, r: 4.5 }));
        const hit = svgEl('circle', { class: 'dw-hit turn', cx: w / 2, cy: top, r: 11, 'data-h': 'turn' });
        g.append(hit);
      }
    }
    if (marquee) {
      const [x, y] = toScreen(marquee.x, marquee.y);
      kids.push(svgEl('rect', { class: 'dw-marquee', x, y, width: marquee.w * cam.z, height: marquee.h * cam.z }));
    }
    for (const gd of guides) {
      const [a, b] = gd.axis === 'x' ? [toScreen(gd.at, gd.from), toScreen(gd.at, gd.to)] : [toScreen(gd.from, gd.at), toScreen(gd.to, gd.at)];
      kids.push(line('dw-guide', `M${a[0]} ${a[1]}L${b[0]} ${b[1]}`));
    }
    over.replaceChildren(...kids);
  }
  function midOfPiece(el, i) {
    const S = sampleLine(el); // ten steps for every curved piece
    const p = S[Math.min(S.length - 1, (i - 1) * 10 + 5)];
    return [p[0] + el.x, p[1] + el.y];
  }

  // ---------- pointer ----------

  /** Follows the pointer until it is let go. */
  function grab(e, move, up) {
    gesture = gesture || true;
    try { stage.setPointerCapture(e.pointerId); } catch { /* it's gone already */ }
    const mv = (ev) => { if (ev.pointerId === e.pointerId) move(ev); };
    const end = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      stage.removeEventListener('pointermove', mv);
      stage.removeEventListener('pointerup', end);
      stage.removeEventListener('pointercancel', end);
      gesture = false;
      up(ev);
      if (live) paintOver();
    };
    stage.addEventListener('pointermove', mv);
    stage.addEventListener('pointerup', end);
    stage.addEventListener('pointercancel', end);
  }
  const far = (a, b, px = 4) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) >= px;

  function pan(e, onClick) {
    const s = local(e);
    const c = { ...cam };
    let on = false;
    gesture = 'pan';
    grab(e, (ev) => {
      if (!on && !far(ev, e)) return;
      on = true;
      root.classList.add('panning');
      const p = local(ev);
      cam = { ...c, cx: c.cx - (p[0] - s[0]) / c.z, cy: c.cy - (p[1] - s[1]) / c.z };
      camMoved();
    }, (ev) => { root.classList.remove('panning'); if (!on && onClick) onClick(ev); });
  }

  function onDown(e) {
    if (e.target.closest('.dw-type')) return;
    e.stopPropagation();
    if (!root.contains(document.activeElement) || typing) { if (typing) typing.finish(); root.focus({ preventScroll: true }); }
    if (!cam) return;
    closeMenu();
    if (e.button === 2) { pan(e, (ev) => menuAt(ev)); return; }
    if (e.button === 1 || (e.button === 0 && (spaceDown || tool === 'hand'))) { e.preventDefault(); pan(e); return; }
    if (e.button !== 0) return;
    e.preventDefault();
    const p = pt(e);
    if (multi) { addPoint(e, p); return; }
    if (tool === 'select') selectDown(e, p);
    else if (tool === 'pen') penDown(e, p);
    else if (tool === 'eraser') eraseDown(e);
    else if (tool === 'laser') laserDown(e);
    else if (tool === 'text') textDown(e, p);
    else if (tool === 'image') addImage(p);
    else if (LINEAR.has(tool)) lineDown(e, p);
    else shapeDown(e, p);
  }

  // ---------- select, move, resize, turn ----------

  function selectDown(e, p) {
    const grip = e.target.closest('[data-h]');
    if (grip) {
      const k = grip.getAttribute('data-h');
      const one = chosen()[0];
      if (/^[pm]\d/.test(k)) pointDrag(e, one, k);
      else if (k === 'turn') turnDrag(e);
      else resizeDrag(e, k);
      return;
    }
    const hit = under(...p);
    const mine = chosen();
    if (hit) {
      const ids = withGroup(hit);
      if (e.shiftKey) {
        const all = ids.every((id) => sel.has(id));
        if (all) { ids.forEach((id) => sel.delete(id)); select([], true); return; }
        select(ids, true);
      } else if (!sel.has(hit.id)) { if (hit.g !== deep) deep = null; select(withGroup(hit)); }
      moveDrag(e, p, () => { if (!e.shiftKey) select(withGroup(hit)); });
      return;
    }
    if (mine.length > 1 && !e.shiftKey) {
      const b = boundsOfAll(mine);
      if (p[0] >= b.x && p[1] >= b.y && p[0] <= b.x + b.w && p[1] <= b.y + b.h) { moveDrag(e, p, clear); return; }
    }
    if (mine.length === 1 && !LINEAR.has(mine[0].t) && !mine[0].lock && inside(mine[0], ...p)) { moveDrag(e, p, clear); return; }
    // A box around things picks them.
    const before = e.shiftKey ? [...sel] : [];
    if (!e.shiftKey) clear();
    grab(e, (ev) => {
      const q = pt(ev);
      marquee = { x: Math.min(p[0], q[0]), y: Math.min(p[1], q[1]), w: Math.abs(q[0] - p[0]), h: Math.abs(q[1] - p[1]) };
      const m = marquee;
      sel.clear();
      before.forEach((id) => sel.add(id));
      for (const el of els) {
        if (el.lock) continue;
        const b = boundsOf(el);
        if (b.x >= m.x && b.y >= m.y && b.x + b.w <= m.x + m.w && b.y + b.h <= m.y + m.h) withGroup(el).forEach((id) => sel.add(id));
      }
      paintOver();
    }, () => { marquee = null; paintOver(); refresh(); });
  }

  function moveDrag(e, p0, onClick) {
    let on = false;
    let orig = null;
    let box = null;
    let others = null;
    let ids = null;
    const start = (ev) => {
      let mine = chosen().filter((el) => !el.lock);
      if (!mine.length) return false;
      if (ev.altKey) {
        // Leaves a copy behind.
        const first = els.indexOf(mine[0]);
        els.splice(first, 0, ...copyEls(mine));
        drawAll();
        mine = chosen();
      }
      ids = new Set(mine.map((el) => el.id));
      for (const el of mine) for (const b of ['b0', 'b1']) if (el[b] && !ids.has(el[b].id)) delete el[b];
      orig = mine.map((el) => ({ el, x: el.x, y: el.y }));
      box = boundsOfAll(mine);
      others = els.length < 500 ? els.filter((el) => !ids.has(el.id) && !POINTY.has(el.t)).map(boundsOf) : [];
      return true;
    };
    grab(e, (ev) => {
      if (!on) { if (!far(ev, e)) return; if (!start(ev)) return; on = true; gesture = 'move'; }
      const q = pt(ev);
      let dx = q[0] - p0[0];
      let dy = q[1] - p0[1];
      if (ev.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      guides = [];
      if (!ev.ctrlKey && !ev.shiftKey && others.length) {
        const s = snapRect({ ...box, x: box.x + dx, y: box.y + dy }, others, 6 / cam.z);
        dx += s.dx; dy += s.dy; guides = s.guides;
      }
      for (const m of orig) { m.el.x = m.x; m.el.y = m.y; moveEl(m.el, dx, dy); placeNode(nodes.get(m.el.id), m.el); }
      follow(ids);
      paintOver();
    }, () => { guides = []; if (on) done(); else if (onClick) onClick(); });
  }

  function resizeDrag(e, k) {
    const mine = chosen();
    const one = mine.length === 1 ? mine[0] : null;
    const orig = structuredClone(mine);
    const ids = new Set(mine.map((el) => el.id));
    const [, hx, hy] = HANDLES.find((x) => x[0] === k);
    const p0 = pt(e);
    const b = one && !POINTY.has(one.t) ? { x: one.x, y: one.y, w: one.w, h: one.h } : boundsOfAll(mine);
    const r = one && !POINTY.has(one.t) ? one.r || 0 : 0;
    const c = [b.x + b.w / 2, b.y + b.h / 2];
    const l0 = rot(...p0, ...c, -r);
    let on = false;
    gesture = 'resize';
    grab(e, (ev) => {
      if (!on && !far(ev, e, 2)) return;
      on = true;
      const l = rot(...pt(ev), ...c, -r);
      const dx = (l[0] - l0[0]) * (hx === 0 ? -1 : hx === 1 ? 1 : 0) * (ev.altKey ? 2 : 1);
      const dy = (l[1] - l0[1]) * (hy === 0 ? -1 : hy === 1 ? 1 : 0) * (ev.altKey ? 2 : 1);
      const bw = Math.max(1, b.w);
      const bh = Math.max(1, b.h);
      let sx = Math.max(6 / bw, (bw + dx) / bw);
      let sy = Math.max(6 / bh, (bh + dy) / bh);
      const corner = hx !== 0.5 && hy !== 0.5;
      const even = corner && (!one || one.t === 'text' || (one.t === 'image') !== ev.shiftKey);
      if (even) sx = sy = Math.max(sx, sy);
      // The side across stays where it is (or the center, with Alt).
      const fx = ev.altKey || hx === 0.5 ? 0.5 : 1 - hx;
      const fy = ev.altKey || hy === 0.5 ? 0.5 : 1 - hy;
      if (one && one.t === 'text' && !corner) {
        const el = one;
        Object.assign(el, structuredClone(orig[0]), { wrap: true, w: Math.max(24, Math.round(b.w + dx)) });
        fitText(el);
        keepCorner(el, b, r, fx, 0);
      } else if (one && !POINTY.has(one.t)) {
        const el = one;
        Object.assign(el, structuredClone(orig[0]));
        scaleEl(el, orig[0], sx, sy, b.x, b.y);
        if (el.t !== 'text') fitText(el);
        keepCorner(el, b, r, fx, fy);
      } else {
        const ox = b.x + b.w * fx;
        const oy = b.y + b.h * fy;
        mine.forEach((el, i) => {
          const was0 = orig[i];
          Object.assign(el, structuredClone(was0));
          scaleEl(el, was0, sx, sy, ox, oy);
          if (el.text && el.t !== 'text' && el.fs) el.fs = clamp(Math.round(was0.fs * sx * 10) / 10, 6, 400);
        });
      }
      mine.forEach(draw);
      follow(ids);
      paintOver();
    }, () => { if (on) done(); });
  }
  /** Puts an element whose size changed so that one of its corners stays where it was. fx, fy: 0-1. */
  function keepCorner(el, b, r, fx, fy) {
    const c = [b.x + b.w / 2, b.y + b.h / 2];
    const keep = rot(b.x + b.w * fx, b.y + b.h * fy, ...c, r);
    const off = rot(el.w * (fx - 0.5), el.h * (fy - 0.5), 0, 0, r);
    el.x = Math.round((keep[0] - off[0] - el.w / 2) * 10) / 10;
    el.y = Math.round((keep[1] - off[1] - el.h / 2) * 10) / 10;
  }

  function turnDrag(e) {
    const mine = chosen();
    const orig = structuredClone(mine);
    const ids = new Set(mine.map((el) => el.id));
    const b = mine.length === 1 ? mine[0] : boundsOfAll(mine);
    const c = [b.x + b.w / 2, b.y + b.h / 2];
    const p0 = pt(e);
    const a0 = Math.atan2(p0[1] - c[1], p0[0] - c[0]);
    const base = mine.length === 1 ? orig[0].r || 0 : 0;
    let on = false;
    gesture = 'turn';
    grab(e, (ev) => {
      if (!on && !far(ev, e, 2)) return;
      on = true;
      const p = pt(ev);
      let a = Math.atan2(p[1] - c[1], p[0] - c[0]) - a0;
      const step = Math.PI / 12;
      const near = Math.round((base + a) / (Math.PI / 2)) * (Math.PI / 2);
      if (ev.shiftKey) a = Math.round((base + a) / step) * step - base;
      else if (Math.abs(base + a - near) < 0.04) a = near - base; // straight is easy to hit
      mine.forEach((el, i) => { turnEl(el, orig[i], a, ...c); draw(el); });
      follow(ids);
      paintOver();
    }, () => { if (on) done(); });
  }

  /** Where an arrow end goes: onto a shape if there is one. */
  function endAt(el, which, p, ev) {
    delete el[which];
    aim = ev.ctrlKey || el.t !== 'arrow' ? null : shapeAt(els, ...p, 8 / cam.z, el.id);
    const other = which === 'b0' ? el.b1 : el.b0;
    if (aim && other && other.id === aim.id) aim = null;
    if (aim) el[which] = stickAt(aim, ...p);
  }
  const straight = (a, p) => {
    const step = Math.PI / 12;
    const r = Math.hypot(p[0] - a[0], p[1] - a[1]);
    const t = Math.round(Math.atan2(p[1] - a[1], p[0] - a[0]) / step) * step;
    return [a[0] + Math.cos(t) * r, a[1] + Math.sin(t) * r];
  };

  function pointDrag(e, el, k) {
    let i = +k.slice(1);
    let P = absPts(el);
    let on = false;
    gesture = 'point';
    grab(e, (ev) => {
      if (!on) {
        if (!far(ev, e, 3)) return;
        on = true;
        if (k[0] === 'm') { P.splice(i, 0, pt(ev)); if (el.kind === 'elbow') el.kind = 'curve'; }
      }
      let p = pt(ev);
      if (ev.shiftKey && P.length > 1) p = straight(P[i ? i - 1 : 1], p);
      P[i] = p;
      const end = i === 0 ? 'b0' : i === P.length - 1 ? 'b1' : null;
      if (end) endAt(el, end, p, ev);
      setPts(el, P);
      stick(el, byId());
      draw(el);
      paintOver();
    }, () => { aim = null; if (on) done(); });
  }

  // ---------- drawing new things ----------

  function made(el) {
    aim = null;
    if (!locked) setTool('select', true);
    select([el.id]);
    done();
  }

  function shapeDown(e, p) {
    clear();
    const el = newEl(tool, { x: p[0], y: p[1] }, style());
    let on = false;
    grab(e, (ev) => {
      if (!on) { if (!far(ev, e)) return; on = true; addEl(el); }
      const q = pt(ev);
      let w = q[0] - p[0];
      let hh = q[1] - p[1];
      if (ev.shiftKey) { const m = Math.max(Math.abs(w), Math.abs(hh)); w = m * (w < 0 ? -1 : 1); hh = m * (hh < 0 ? -1 : 1); }
      const c = ev.altKey ? 2 : 1;
      el.w = Math.round(Math.abs(w) * c);
      el.h = Math.round(Math.abs(hh) * c);
      el.x = Math.round(ev.altKey ? p[0] - el.w / 2 : Math.min(p[0], p[0] + w));
      el.y = Math.round(ev.altKey ? p[1] - el.h / 2 : Math.min(p[1], p[1] + hh));
      draw(el);
    }, () => {
      if (!on) {
        // A click gives it a usual size.
        const [w, hh] = el.t === 'note' ? [170, 170] : [150, 100];
        Object.assign(el, { x: Math.round(p[0] - w / 2), y: Math.round(p[1] - hh / 2), w, h: hh });
        addEl(el);
      } else { el.w = Math.max(6, el.w); el.h = Math.max(6, el.h); draw(el); }
      made(el);
      if (el.t === 'note') editText(el);
    });
  }

  function lineDown(e, p) {
    clear();
    const el = newEl(tool, {}, style());
    setPts(el, [p, p]);
    endAt(el, 'b0', p, e);
    let on = false;
    gesture = 'point';
    grab(e, (ev) => {
      if (!on) { if (!far(ev, e)) return; on = true; addEl(el); }
      let q = pt(ev);
      if (ev.shiftKey) q = straight(p, q);
      endAt(el, 'b1', q, ev);
      setPts(el, [p, q]);
      stick(el, byId());
      draw(el);
      paintOver();
    }, () => {
      if (on) { made(el); return; }
      if (el.kind === 'elbow') el.kind = 'sharp';
      addEl(el);
      multi = { el, P: [p] };
      root.classList.add('multi');
      hint();
    });
  }
  function addPoint(e, p) {
    const l = multi.P[multi.P.length - 1];
    if (Math.hypot(p[0] - l[0], p[1] - l[1]) * cam.z < 6) { endMulti(); return; }
    // Back at the start closes the line.
    if (multi.el.t === 'line' && multi.P.length > 2 && Math.hypot(p[0] - multi.P[0][0], p[1] - multi.P[0][1]) * cam.z < 12) { multi.P.push([...multi.P[0]]); endMulti(); return; }
    multi.P.push(e.shiftKey ? straight(l, p) : p);
    grab(e, () => {}, () => {});
    multiMove(e);
  }
  function multiMove(ev) {
    const { el, P } = multi;
    let q = pt(ev);
    if (ev.shiftKey) q = straight(P[P.length - 1], q);
    endAt(el, 'b1', q, ev);
    setPts(el, [...P, q]);
    stick(el, byId());
    draw(el);
    paintOver();
  }
  function endMulti() {
    const { el, P } = multi;
    multi = null;
    root.classList.remove('multi');
    aim = null;
    if (P.length < 2) { dropEls(new Set([el.id])); paintOver(); hint(); return; }
    setPts(el, P);
    delete el.b1;
    if (el.t === 'arrow') endAt(el, 'b1', P[P.length - 1], {});
    stick(el, byId());
    draw(el);
    made(el);
  }

  function penDown(e, p) {
    clear();
    const st = style();
    const el = newEl('pen', {}, st);
    const real = e.pointerType === 'pen';
    if (st.pen === 'mark') { el.hl = true; el.bg = 'none'; }
    const P = [p];
    const press = [e.pressure || 0.5];
    const put = () => {
      setPts(el, P);
      if (st.pen === 'var') el.ws = real ? press.map((v) => Math.round((0.35 + v * 1.3) * 100) / 100) : penWidths(P.map(([x, y]) => [x * cam.z, y * cam.z]));
    };
    put();
    addEl(el);
    grab(e, (ev) => {
      const evs = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [];
      for (const v of evs.length ? evs : [ev]) {
        const q = pt(v);
        const l = P[P.length - 1];
        if (ev.shiftKey) { P.splice(1, P.length, q); press.splice(1, press.length, 0.5); continue; } // a straight line
        if (Math.hypot(q[0] - l[0], q[1] - l[1]) * cam.z < 1.6) continue;
        P.push(q);
        press.push(v.pressure || 0.5);
      }
      put();
      draw(el);
    }, () => done());
  }

  function eraseDown(e) {
    clear();
    const gone = new Set();
    let last = null;
    const at = (ev) => {
      const q = pt(ev);
      const from = last || q;
      const n = Math.max(1, Math.ceil((Math.hypot(q[0] - from[0], q[1] - from[1]) * cam.z) / 6));
      for (let i = 1; i <= n; i++) {
        const x = from[0] + ((q[0] - from[0]) * i) / n;
        const y = from[1] + ((q[1] - from[1]) * i) / n;
        for (const el of els) {
          if (el.lock || gone.has(el.id) || !hits(el, x, y, 6 / cam.z)) continue;
          for (const id of withGroup(el)) { gone.add(id); nodes.get(id).style.opacity = 0.2; }
        }
      }
      last = q;
    };
    at(e);
    grab(e, at, () => { if (!gone.size) return; dropEls(gone); follow(gone); done(); });
  }

  function laserDown(e) {
    const trail = svgEl('path', { class: 'dw-laser' });
    svg.append(trail);
    let pts = [[...pt(e), performance.now()]];
    let held = true;
    const paint = () => {
      if (!live) return;
      const now = performance.now();
      pts = pts.filter((q) => now - q[2] < 900);
      trail.setAttribute('d', pts.length > 1 ? `M${pts.map((q) => toScreen(q[0], q[1]).map((v) => v.toFixed(1)).join(' ')).join('L')}` : '');
      if (held || pts.length) requestAnimationFrame(paint); else trail.remove();
    };
    paint();
    grab(e, (ev) => pts.push([...pt(ev), performance.now()]), () => { held = false; });
  }

  // ---------- text ----------

  function textDown(e, p) {
    // Not before the pointer is up, or the click takes the focus from the field.
    grab(e, () => {}, () => {
      const hit = under(...p);
      if (hit && hit.t === 'text') { editText(hit); return; }
      newText(p);
    });
  }
  function newText(p) {
    const el = newEl('text', { x: Math.round(p[0]), y: Math.round(p[1]) }, { ...style(), ta: 'left' });
    el.y -= lineHeight(el) / 2;
    fitText(el);
    addEl(el);
    editText(el, true);
  }

  function editText(el, fresh = false) {
    if (typing) typing.finish();
    if (el.lock || !HOLDS_TEXT.has(el.t)) return;
    const before = JSON.stringify(el);
    const ta = h('textarea', { class: `dw-ta${el.t === 'arrow' ? ' label' : ''}`, dir: 'auto', rows: 1, spellcheck: 'false', 'aria-label': 'Text', value: el.text || '' });
    const box = h('div', { class: 'dw-type' }, ta);
    const place = () => {
      const [x, y] = toScreen(el.x, el.y);
      const z = cam.z;
      const fo = fontOf(el);
      const l = textLines(el);
      const a = textArea(el);
      const auto = (el.t === 'text' && !el.wrap) || el.t === 'arrow';
      const align = el.t === 'arrow' ? 'center' : el.ta || 'left';
      const w = auto ? Math.max(l.w, 10) + 14 : a.w + 1;
      const left = align === 'center' ? a.x + (a.w - w) / 2 : align === 'right' ? a.x + a.w - w : a.x;
      const hh = Math.max(l.h, lineHeight(el));
      const top = a.y + (el.t === 'text' || el.t === 'arrow' || el.va === 'top' ? 0 : el.va === 'bottom' ? a.h - hh : (a.h - hh) / 2);
      Object.assign(box.style, { left: `${x}px`, top: `${y}px`, width: `${el.w * z}px`, height: `${el.h * z}px`, transform: el.r ? `rotate(${el.r}rad)` : '' });
      Object.assign(ta.style, {
        left: `${left * z}px`, top: `${top * z}px`, width: `${w * z}px`, height: `${hh * z + 2}px`, fontFamily: fo.css, fontWeight: fo.weight, fontSize: `${(el.fs || 20) * fo.k * z}px`,
        lineHeight: `${lineHeight(el) * z}px`, color: colorOf(el.s, 's'), textAlign: align, whiteSpace: auto ? 'pre' : 'pre-wrap', opacity: (el.op ?? 100) / 100,
      });
    };
    const grow = () => {
      el.text = ta.value;
      fitText(el);
      if (el.t === 'text' && !el.text) el.w = 8;
      draw(el);
      follow(new Set([el.id]));
      place();
      paintOver();
    };
    const finish = () => {
      if (!typing || typing.el !== el) return;
      typing = null;
      box.remove();
      el.text = ta.value.replace(/\s+$/, '');
      if (!el.text && el.t !== 'text' && el.t !== 'note') delete el.text;
      if (el.t === 'text' && !el.text.trim()) {
        dropEls(new Set([el.id]));
        if (!fresh) done(); else { paintOver(); refresh(); }
        if (!locked && tool === 'text') setTool('select', true);
        return;
      }
      fitText(el);
      draw(el);
      if (fresh && !locked) setTool('select', true);
      if (JSON.stringify(el) !== before || fresh) { follow(new Set([el.id])); if (fresh) select([el.id]); done(); } else { paintOver(); refresh(); }
    };
    typing = { el, ta, finish, place, grow };
    sel.clear();
    sel.add(el.id);
    draw(el);
    ta.addEventListener('input', grow);
    ta.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Escape' || (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey))) { ev.preventDefault(); finish(); root.focus({ preventScroll: true }); }
    });
    ta.addEventListener('blur', () => { if (typing && typing.el === el && document.hasFocus()) finish(); });
    stage.append(box);
    place();
    ta.focus({ preventScroll: true });
    if (!fresh) ta.select();
    paintOver();
    refresh();
  }

  function onDouble(e) {
    if (e.target.closest('.dw-type') || (tool !== 'select' && !multi)) return;
    e.stopPropagation();
    if (multi) { endMulti(); return; }
    const p = pt(e);
    const grip = e.target.closest('[data-h]');
    if (grip) {
      // A second click on a point takes it away.
      const k = grip.getAttribute('data-h');
      const el = chosen()[0];
      if (k[0] === 'p' && el && el.pts.length > 2) { const P = absPts(el); P.splice(+k.slice(1), 1); setPts(el, P); stick(el, byId()); draw(el); done(); }
      return;
    }
    const hit = under(...p) || [...els].reverse().find((el) => !el.lock && (SHAPES.has(el.t) || el.t === 'note') && inside(el, ...p));
    if (hit && hit.g && hit.g !== deep) { deep = hit.g; select([hit.id]); return; }
    if (hit && HOLDS_TEXT.has(hit.t)) editText(hit);
    else if (!hit) newText(p);
  }

  // ---------- images ----------

  async function addImage(p, files) {
    const at = p || [cam.cx, cam.cy];
    const list = files || await pickFiles('image/*', true);
    let n = 0;
    const added = [];
    for (const file of list) {
      try {
        const im = await importFile(file);
        if (!im || im.type !== 'image' || !live) continue;
        const iw = im.iw || im.w || 400;
        const ih = im.ih || Math.round(iw * 0.75);
        const k = Math.min(1, 420 / iw, 420 / ih);
        const el = newEl('image', { file: im.file, w: Math.round(iw * k), h: Math.round(ih * k) }, style());
        el.x = Math.round(at[0] - el.w / 2 + n * 24);
        el.y = Math.round(at[1] - el.h / 2 + n * 24);
        n++;
        added.push(el.id);
        addEl(el);
      } catch (err) { console.error(err); toast(`Couldn't add ${file.name}.`); }
    }
    if (tool === 'image') setTool('select', true);
    if (added.length) { select(added); done(); }
  }

  // ---------- actions ----------

  /** Elements the actions work on. */
  const open = () => chosen().filter((el) => !el.lock);
  function reorder(fn) { const ids = new Set(sel); fn(ids); drawAll(); done(); }
  function align(fn) {
    const mine = open();
    const b = boundsOfAll(mine);
    // A group moves as one.
    const parts = new Map();
    for (const el of mine) { const k = el.g || el.id; if (!parts.has(k)) parts.set(k, []); parts.get(k).push(el); }
    for (const list of parts.values()) { const m = boundsOfAll(list); const [dx, dy] = fn(m, b); list.forEach((el) => moveEl(el, dx, dy)); }
    follow(sel);
    drawAll();
    done();
  }
  function spread(axis, size) {
    const mine = open().map((el) => ({ el, b: boundsOf(el) })).sort((m, n) => m.b[axis] - n.b[axis]);
    if (mine.length < 3) return;
    const first = mine[0].b;
    const last = mine[mine.length - 1].b;
    const gap = (last[axis] + last[size] - first[axis] - mine.reduce((n, m) => n + m.b[size], 0)) / (mine.length - 1);
    let at = first[axis];
    for (const m of mine) { moveEl(m.el, axis === 'x' ? at - m.b.x : 0, axis === 'y' ? at - m.b.y : 0); at += m.b[size] + gap; }
    follow(sel);
    drawAll();
    done();
  }
  function addCopies(list, dx, dy) {
    const c = copyEls(list, dx, dy);
    els.push(...c);
    drawAll();
    deep = null;
    select(c.map((el) => el.id));
    done();
  }
  const only = () => { const el = chosen()[0]; return el ? [el] : []; };

  const acts = {
    remove() { const mine = new Set(open().map((el) => el.id)); if (!mine.size) return; dropEls(mine); follow(mine); done(); },
    duplicate() { const mine = chosen(); if (mine.length) addCopies(mine, 16, 16); },
    all() { setTool('select', true); select(els.filter((el) => !el.lock).map((el) => el.id)); },
    front() { reorder((ids) => { const m = els.filter((el) => ids.has(el.id)); const r = els.filter((el) => !ids.has(el.id)); els.splice(0, els.length, ...r, ...m); }); },
    back() { reorder((ids) => { const m = els.filter((el) => ids.has(el.id)); const r = els.filter((el) => !ids.has(el.id)); els.splice(0, els.length, ...m, ...r); }); },
    forward() { reorder((ids) => { for (let i = els.length - 2; i >= 0; i--) if (ids.has(els[i].id) && !ids.has(els[i + 1].id)) [els[i], els[i + 1]] = [els[i + 1], els[i]]; }); },
    backward() { reorder((ids) => { for (let i = 1; i < els.length; i++) if (ids.has(els[i].id) && !ids.has(els[i - 1].id)) [els[i], els[i - 1]] = [els[i - 1], els[i]]; }); },
    group() { const mine = open(); if (mine.length < 2) return; const g = newId(); mine.forEach((el) => { el.g = g; }); deep = null; done(); },
    ungroup() { chosen().forEach((el) => { delete el.g; }); done(); },
    lock() { const mine = open(); if (!mine.length) return; mine.forEach((el) => { el.lock = true; }); clear(); done(); toast('Locked. Right-click it to unlock.', 2600); },
    unlock() { chosen().forEach((el) => { delete el.lock; }); done(); },
    alignL: () => align((m, b) => [b.x - m.x, 0]), alignC: () => align((m, b) => [b.x + b.w / 2 - m.x - m.w / 2, 0]), alignR: () => align((m, b) => [b.x + b.w - m.x - m.w, 0]),
    alignT: () => align((m, b) => [0, b.y - m.y]), alignM: () => align((m, b) => [0, b.y + b.h / 2 - m.y - m.h / 2]), alignB: () => align((m, b) => [0, b.y + b.h - m.y - m.h]),
    spreadH: () => spread('x', 'w'), spreadV: () => spread('y', 'h'),
    flip(sx, sy) {
      const mine = open();
      const b = boundsOfAll(mine);
      if (!b) return;
      for (const el of mine) {
        if (POINTY.has(el.t)) setPts(el, absPts(el).map(([x, y]) => [sx < 0 ? 2 * b.x + b.w - x : x, sy < 0 ? 2 * b.y + b.h - y : y]));
        else {
          if (sx < 0) el.x = 2 * b.x + b.w - el.x - el.w;
          if (sy < 0) el.y = 2 * b.y + b.h - el.y - el.h;
          if (el.r) el.r = -el.r;
        }
      }
      follow(sel);
      drawAll();
      done();
    },
    copyStyle() { const [el] = only(); if (!el) return; clipStyle = {}; for (const k of USES[el.t]) clipStyle[k] = readProp(el, k); toast('Style copied', 1500); },
    pasteStyle() {
      if (!clipStyle) return;
      for (const el of open()) { for (const k of Object.keys(clipStyle)) if (USES[el.t].has(k) && clipStyle[k] !== undefined) writeProp(el, k, clipStyle[k]); draw(el); }
      follow(sel);
      done();
    },
    copy(cut) { const mine = chosen(); if (!mine.length) return; root.focus({ preventScroll: true }); clip = structuredClone(mine); cutNext = cut; document.execCommand(cut ? 'cut' : 'copy'); },
    paste(p) { if (clip) pasteEls(clip, p); },
    async copyPng() {
      try {
        const blob = drawingPng(it, sel.size ? { els: chosen() } : {});
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        toast('Picture copied', 1800);
      } catch (err) { console.error(err); toast('Couldn\'t copy the picture.'); }
    },
    async copySvg() {
      try { await navigator.clipboard.writeText(await drawingFile(it, sel.size ? { els: chosen() } : {})); toast('SVG copied', 1800); } catch (err) { console.error(err); toast('Couldn\'t copy the SVG.'); }
    },
    async save(kind) {
      if (!els.length) { toast('There\'s nothing to save yet.', 2000); return; }
      const blob = kind === 'png' ? await drawingPng(it) : new Blob([await drawingFile(it, { pad: 20 })], { type: 'image/svg+xml' });
      const url = URL.createObjectURL(blob);
      const name = (it.title || 'Drawing').replace(/[\\/:*?"<>|]/g, ' ').trim() || 'Drawing';
      h('a', { href: url, download: `${name}.${kind}` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    },
    clear() { if (!els.length) return; els.splice(0, els.length); sel.clear(); drawAll(); done(); toast('Cleared the drawing', 5000, { label: 'Undo', onClick: () => api.undo() }); },
  };
  let cutNext = false;

  function pasteEls(list, p) {
    const b = boundsOfAll(list);
    const at = p || lastPt || [cam.cx, cam.cy];
    addCopies(list, at[0] - b.x - b.w / 2, at[1] - b.y - b.h / 2);
    setTool('select', true);
  }

  // ---------- right-click menu ----------

  function menuAt(ev) {
    const p = pt(ev);
    const hit = under(...p, true) || (sel.size && els.find((el) => sel.has(el.id) && inside(el, ...p)));
    if (hit && !sel.has(hit.id)) select(withGroup(hit));
    if (!hit) clear();
    const mine = chosen();
    const at = { x: ev.clientX, y: ev.clientY };
    if (!mine.length) {
      openMenu(at, [
        ...(clip ? [{ label: 'Paste', icon: 'clipboard-paste', keys: 'Ctrl+V', onClick: () => acts.paste(p) }] : []),
        ...(els.length ? [{ label: 'Select all', icon: 'mouse-pointer-2', keys: 'Ctrl+A', onClick: acts.all }] : []),
        { label: 'Show everything', icon: 'scan', keys: 'Shift+1', onClick: () => fit() },
        'sep',
        ...fileMenu(),
      ]);
      return;
    }
    if (mine.every((el) => el.lock)) { openMenu(at, [{ label: 'Unlock', icon: 'lock-open', onClick: acts.unlock }, { label: 'Copy', icon: 'copy', onClick: () => acts.copy() }]); return; }
    const grouped = mine.length > 1 && mine.every((el) => el.g && el.g === mine[0].g);
    openMenu(at, [
      { label: 'Cut', icon: 'scissors', keys: 'Ctrl+X', onClick: () => acts.copy(true) },
      { label: 'Copy', icon: 'copy', keys: 'Ctrl+C', onClick: () => acts.copy() },
      ...(clip ? [{ label: 'Paste', icon: 'clipboard-paste', keys: 'Ctrl+V', onClick: () => acts.paste(p) }] : []),
      { label: 'Copy as PNG', icon: 'image', onClick: acts.copyPng },
      { label: 'Copy as SVG', icon: 'square-pen', onClick: acts.copySvg },
      'sep',
      { label: 'Copy style', icon: 'pipette', keys: 'Ctrl+Alt+C', onClick: acts.copyStyle },
      ...(clipStyle ? [{ label: 'Paste style', icon: 'paintbrush', keys: 'Ctrl+Alt+V', onClick: acts.pasteStyle }] : []),
      'sep',
      ...(mine.length > 1 && !grouped ? [{ label: 'Group', icon: 'group', keys: 'Ctrl+G', onClick: acts.group }] : []),
      ...(mine.some((el) => el.g) ? [{ label: 'Ungroup', icon: 'ungroup', keys: 'Ctrl+Shift+G', onClick: acts.ungroup }] : []),
      {
        label: 'Arrange', icon: 'layers', children: () => [
          { label: 'Bring to front', icon: 'arrow-up-to-line', onClick: acts.front }, { label: 'Bring forward', icon: 'arrow-up', onClick: acts.forward },
          { label: 'Send backward', icon: 'arrow-down', onClick: acts.backward }, { label: 'Send to back', icon: 'arrow-down-to-line', onClick: acts.back },
          'sep',
          { label: 'Flip left to right', icon: 'flip-horizontal-2', onClick: () => acts.flip(-1, 1) }, { label: 'Flip top to bottom', icon: 'flip-vertical-2', onClick: () => acts.flip(1, -1) },
        ],
      },
      { label: 'Duplicate', icon: 'copy-plus', keys: 'Ctrl+D', onClick: acts.duplicate },
      { label: 'Lock', icon: 'lock', keys: 'Ctrl+Shift+L', onClick: acts.lock },
      'sep',
      { label: 'Delete', icon: 'trash-2', danger: true, keys: 'Del', onClick: acts.remove },
    ]);
  }
  const fileMenu = () => [
    { label: 'Copy as PNG', icon: 'image', onClick: () => { clear(); acts.copyPng(); } },
    { label: 'Copy as SVG', icon: 'square-pen', onClick: () => { clear(); acts.copySvg(); } },
    { label: 'Save as PNG', icon: 'file-image', onClick: () => acts.save('png') },
    { label: 'Save as SVG', icon: 'file-code', onClick: () => acts.save('svg') },
    ...(els.length ? ['sep', { label: 'Clear the drawing', icon: 'trash-2', danger: true, onClick: acts.clear }] : []),
  ];

  // ---------- keys and clipboard ----------

  const PASS = new Set(['z', 'y', 's', 'k', '\\', '1', '2', '3', '4', '5', 'n', 'p', 'f']); // Ctrl shortcuts of the app
  function keyOf(e) {
    // Shortcuts also work with a keyboard for another alphabet.
    if (e.key.length === 1 && e.key.charCodeAt(0) > 127) { const m = /^(?:Key|Digit)(.)$/.exec(e.code); if (m) return m[1].toLowerCase(); }
    return e.key.length === 1 ? e.key.toLowerCase() : e.key;
  }
  /** True when the key was for the drawing. */
  function onKey(e) {
    if (typing || e.isComposing) return false;
    const k = keyOf(e);
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.altKey) {
      if (k === 'c') acts.copyStyle(); else if (k === 'v') acts.pasteStyle(); else return false;
      return true;
    }
    if (mod) {
      if (k === 'a') acts.all();
      else if (k === 'd') acts.duplicate();
      else if (k === 'g') { if (e.shiftKey) acts.ungroup(); else acts.group(); }
      else if (k === 'l' && e.shiftKey) { if (chosen().some((el) => el.lock)) acts.unlock(); else acts.lock(); }
      else if (k === ']' || k === '}' || e.code === 'BracketRight') acts[e.shiftKey ? 'front' : 'forward']();
      else if (k === '[' || k === '{' || e.code === 'BracketLeft') acts[e.shiftKey ? 'back' : 'backward']();
      else if (k === '=' || k === '+') zoomBy(1.2);
      else if (k === '-' || k === '_') zoomBy(1 / 1.2);
      else if (k === '0') zoomBy(1 / cam.z);
      else return false;
      return true;
    }
    if (k === 'Escape') {
      if (multi) endMulti();
      else if (sel.size) clear();
      else if (tool !== 'select') setTool('select');
      else if (o.onEscape) o.onEscape();
      else return false;
      return true;
    }
    if (multi && k === 'Enter') { endMulti(); return true; }
    if (k === 'Delete' || k === 'Backspace') { acts.remove(); return true; }
    if (k === ' ') { if (!spaceDown) { spaceDown = true; root.classList.add('hand'); } return true; }
    if (/^Arrow/.test(k)) {
      const d = e.shiftKey ? 10 : 1;
      const [dx, dy] = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }[k];
      const mine = open();
      if (!mine.length) { cam.cx += dx * 40 / cam.z; cam.cy += dy * 40 / cam.z; camMoved(); return true; }
      for (const el of mine) { moveEl(el, dx, dy); placeNode(nodes.get(el.id), el); }
      follow(sel);
      paintOver();
      o.change();
      return true;
    }
    if (k === 'Enter') { const [el] = only(); if (el && sel.size === 1 && HOLDS_TEXT.has(el.t)) editText(el); return true; }
    if (e.shiftKey) {
      if (e.code === 'Digit1') fit();
      else if (e.code === 'Digit2') { if (sel.size) fit(chosen(), 2); }
      else if (k === 'h') acts.flip(-1, 1);
      else if (k === 'v') acts.flip(1, -1);
      else return false;
      return true;
    }
    if (k === 'q') { setLock(!locked); return true; }
    const t = k.length === 1 && TOOLS.find((x) => x.keys.toLowerCase().includes(k));
    if (t) { if (t.t === 'image') addImage(); else setTool(t.t); return true; }
    return false;
  }

  /** Whether keys and the clipboard are for this editor. */
  function mine(e) {
    if (!live || document.querySelector('.modal, .palette, .popover, .menu')) return false;
    const a = document.activeElement;
    if (a && root.contains(a)) return true;
    return !o.card && (!a || a === document.body) && (!e || !(e.target instanceof Element) || e.target === document.body || root.contains(e.target));
  }
  const keydown = (e) => {
    if (!mine(e) || e.target.closest('input, textarea, select')) return;
    if (['Enter', ' '].includes(e.key) && e.target.closest('button')) return; // presses the button
    if (onKey(e)) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    // The view behind must not take the rest, apart from the app's own shortcuts.
    const mod = e.ctrlKey || e.metaKey;
    if (e.key !== 'Tab' && !(mod && PASS.has(keyOf(e))) && !/^F\d/.test(e.key)) e.stopImmediatePropagation();
  };
  const keyup = (e) => { if (e.key === ' ' && spaceDown) { spaceDown = false; root.classList.remove('hand'); if (mine(e)) e.stopImmediatePropagation(); } };

  const inField = () => { const a = document.activeElement; return !!a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName); };
  const oncopy = (e) => {
    if (!mine() || inField() || !sel.size || !e.clipboardData) return;
    const list = chosen();
    clip = structuredClone(list);
    e.clipboardData.setData(MIME, JSON.stringify(list));
    e.clipboardData.setData('text/plain', list.map((el) => el.text || '').filter(Boolean).join('\n'));
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type === 'cut' || cutNext) acts.remove();
    cutNext = false;
  };
  const onpaste = (e) => {
    // Pasted into text here: the field takes it, not the page behind.
    if (live && inField() && root.contains(document.activeElement)) { e.stopImmediatePropagation(); return; }
    if (!mine() || inField() || !e.clipboardData) return;
    const dt = e.clipboardData;
    e.preventDefault();
    e.stopImmediatePropagation();
    const own = dt.getData(MIME);
    if (own) {
      try { const list = elsOf({ els: JSON.parse(own) }); if (list.length) { pasteEls(list); return; } } catch { /* not ours after all */ }
    }
    const files = [...dt.files].filter((f) => f.type.startsWith('image/'));
    if (files.length) { addImage(lastPt, files); return; }
    const text = dt.getData('text/plain').replace(/\r\n?/g, '\n').trim();
    if (!text) return;
    const el = newEl('text', { text: text.slice(0, 20000) }, { ...style(), ta: 'left' });
    if (textLines(el).w > 600) { el.wrap = true; el.w = 600; }
    fitText(el);
    const at = lastPt || [cam.cx, cam.cy];
    el.x = Math.round(at[0] - el.w / 2);
    el.y = Math.round(at[1] - el.h / 2);
    addEl(el);
    setTool('select', true);
    select([el.id]);
    done();
  };

  // ---------- bars ----------

  const MAIN = new Set(['select', 'rect', 'pen', 'text']);
  const toolBtns = new Map();
  let zoomLabel = null;
  const lockBtn = h('button', { class: 'dw-tool dw-extra', type: 'button', title: 'Keep the tool after drawing (Q)', 'aria-label': 'Keep the tool after drawing', onclick: () => setLock(!locked) }, icon('lock-open', 15));
  const more = h('button', { class: 'dw-tool dw-more', type: 'button', title: 'More tools', 'aria-label': 'More tools', onclick: () => {
    menuFrom(more, [...TOOLS.filter((t) => t.extra || (root.classList.contains('mini') && !MAIN.has(t.t))).map((t) => ({ label: t.label, icon: t.icon, keys: t.keys[0], active: t.t === tool, onClick: () => (t.t === 'image' ? addImage() : setTool(t.t)) })),
      'sep', { label: 'Keep the tool after drawing', icon: locked ? 'lock' : 'lock-open', keys: 'Q', active: locked, onClick: () => setLock(!locked) }]);
  } }, icon('ellipsis', 16));
  const bar = h('div', { class: 'dw-bar', role: 'toolbar', 'aria-label': 'Drawing tools' }, lockBtn, h('span', { class: 'dw-sep dw-extra' }), TOOLS.map((t) => {
    const b = h('button', {
      class: `dw-tool${t.extra ? ' dw-extra' : ''}`, type: 'button', title: `${t.label} (${[...t.keys].join(' or ')})`, 'aria-label': t.label, 'data-tool': t.t,
      onclick: () => { if (typing) typing.finish(); if (t.t === 'image') { setTool('select', true); addImage(); } else setTool(t.t); },
    }, icon(t.icon, 16), o.card ? null : h('span', { class: 'dw-key' }, t.keys[1] || t.keys[0]));
    if (!MAIN.has(t.t)) b.classList.add('dw-minor');
    toolBtns.set(t.t, b);
    return b;
  }), more);
  function menuFrom(btn, entries) {
    const r = btn.getBoundingClientRect();
    openMenu({ x: r.left, y: r.bottom + 6, flipY: r.top }, entries);
  }

  const fitBtn = h('button', { class: 'dw-tool dw-fit', type: 'button', title: 'Show everything', 'aria-label': 'Show everything', onclick: () => fit() }, icon('scan', 15));
  const hintEl = h('div', { class: 'dw-hint', 'aria-live': 'polite' });
  const panel = h('div', { class: 'dw-panel', role: 'group', 'aria-label': 'Settings' });
  let looksBtn = null;
  let pop = null;

  if (o.card) {
    looksBtn = h('button', { class: 'dw-tool dw-looks', type: 'button', title: 'Colors and style', 'aria-label': 'Colors and style', onclick: () => (pop ? closePop() : openPop()) }, h('span', { class: 'dw-look' }));
    bar.append(h('span', { class: 'dw-sep' }), looksBtn);
    const ex = h('button', { class: 'dw-tool', type: 'button', title: 'Full window', 'aria-label': 'Full window', onclick: () => o.onExpand && o.onExpand() }, icon('maximize-2', 15));
    root.append(bar, h('div', { class: 'dw-br' }, fitBtn, ex));
  } else {
    zoomLabel = h('button', { class: 'zlabel', type: 'button', title: 'Zoom to 100% (Ctrl+0)', onclick: () => zoomBy(1 / cam.z) }, '100%');
    const z = (name, label, run) => h('button', { class: 'dw-tool', type: 'button', title: label, 'aria-label': label, onclick: run }, icon(name, 15));
    root.append(
      h('div', { class: 'dw-tl' }, o.left || null), bar, h('div', { class: 'dw-tr' }, o.right || null), hintEl, panel,
      h('div', { class: 'dw-bl' }, h('div', { class: 'dw-box' }, z('minus', 'Zoom out (Ctrl+-)', () => zoomBy(1 / 1.2)), zoomLabel, z('plus', 'Zoom in (Ctrl+=)', () => zoomBy(1.2)), z('scan', 'Show everything (Shift+1)', () => fit())),
        h('div', { class: 'dw-box' }, z('undo-2', 'Undo (Ctrl+Z)', () => api.undo()), z('redo-2', 'Redo (Ctrl+Y)', () => api.redo()))),
    );
  }

  // The settings: a panel at the side, or a popover from a card.
  const ed = {
    chosen: () => sel.size > 0,
    targets: () => { const m = chosen(); if (m.length) return m; return DRAWS.has(tool) ? [pretend(tool)] : []; },
    get(k) {
      let v;
      for (const el of ed.targets()) {
        if (!USES[el.t].has(k)) continue;
        const x = el.fake && k === 'pen' ? style().pen : readProp(el, k);
        if (v !== undefined && v !== x) return null;
        v = x;
      }
      return v;
    },
    set(k, v, { live: moving = false } = {}) {
      const mineNow = chosen().filter((el) => USES[el.t].has(k));
      for (const el of mineNow) { writeProp(el, k, v); if (k === 'kind' && el.t === 'arrow') stick(el, byId()); draw(el); }
      if (mineNow.length) { follow(sel); if (typing) typing.place(); }
      if (k !== 'va' && !(k === 'ta' && !mineNow.some((el) => el.t === 'text'))) remember(k, v);
      if (moving) { paintOver(); looks(); return; }
      if (mineNow.length) done(); else refresh();
    },
    menu: (btn, entries) => menuFrom(btn, entries),
    acts,
  };
  function pretend(t) {
    const el = newEl(t, { fake: true }, style());
    if (t === 'pen') { el.hl = style().pen === 'mark'; }
    return el;
  }

  let holding = false; // the pointer is down in the panel: rebuilding it now would swallow the click
  const keep = (e) => {
    holding = true;
    if (!e.target.closest('input, label')) e.preventDefault(); // typing goes on
    window.addEventListener('pointerup', () => { holding = false; setTimeout(refresh); }, { once: true, capture: true });
  };
  panel.addEventListener('pointerdown', keep);
  function looks() {
    if (!looksBtn) return;
    const el = ed.targets()[0];
    const dot = looksBtn.firstChild;
    looksBtn.classList.toggle('dim', !el);
    const s = el ? el.s : style().s;
    const bg = el ? (el.t === 'note' ? colorOf(el.bg, 'note') : colorOf(el.bg || 'none', 'bg')) : 'none';
    dot.style.borderColor = colorOf(s, 's');
    dot.style.background = bg === 'none' ? 'transparent' : bg;
  }
  function refresh() {
    if (!live) return;
    looks();
    if (holding) return;
    const body = panelBody(ed);
    const box = pop || panel;
    const top = box.scrollTop;
    if (body) box.replaceChildren(...body);
    if (!pop) panel.hidden = !body;
    else if (!body) closePop();
    box.scrollTop = top;
    hint();
  }
  function openPop() {
    if (!ed.targets().length) { toast('Pick a tool, or select something first.', 2200); return; }
    pop = h('div', { class: 'dw-panel dw-pop', role: 'dialog', 'aria-label': 'Colors and style' });
    pop.addEventListener('pointerdown', keep);
    document.body.append(pop);
    refresh();
    const r = looksBtn.getBoundingClientRect();
    placeFloating(pop, { x: r.right - 100, y: r.bottom + 10, flipY: r.top - 8 });
    looksBtn.classList.add('on');
  }
  function closePop() {
    if (!pop) return;
    pop.remove();
    pop = null;
    looksBtn.classList.remove('on');
  }

  function hint() {
    if (o.card) return;
    let t = (toolOf(tool) || {}).hint || '';
    if (multi) t = 'Click to add points. Esc, Enter or a double-click finishes the line.';
    else if (typing) t = 'Esc finishes. Enter starts a new line.';
    else if (tool === 'select' && sel.size === 1) {
      const el = chosen()[0];
      t = el && LINEAR.has(el.t) ? 'Drag a point to move it, or the dot between two points to bend the line.' : 'Shift keeps the shape while resizing, Alt resizes from the center. Alt+drag makes a copy.';
    } else if (tool === 'select' && sel.size > 1) t = 'Ctrl+G groups these. Double-click a group to pick one part of it.';
    hintEl.textContent = t;
  }

  function setLock(v) {
    locked = v;
    lockBtn.classList.toggle('on', v);
    lockBtn.replaceChildren(icon(v ? 'lock' : 'lock-open', 15));
  }
  function setTool(t, quiet = false) {
    if (viewing) t = 'hand';
    if (multi) endMulti();
    if (typing && !quiet) typing.finish();
    if (tool === t && quiet) return;
    tool = t;
    toolBtns.forEach((b, k) => { b.classList.toggle('on', k === t); b.setAttribute('aria-pressed', String(k === t)); });
    more.classList.toggle('on', !!(toolOf(t) || {}).extra);
    root.dataset.tool = t;
    aim = null;
    if (t !== 'select' && !quiet) { deep = null; sel.clear(); }
    paintOver();
    refresh();
  }

  // ---------- wiring ----------

  stage.addEventListener('pointerdown', onDown);
  stage.addEventListener('dblclick', onDouble);
  stage.addEventListener('contextmenu', (e) => { if (!e.target.closest('textarea')) { e.preventDefault(); e.stopPropagation(); } });
  stage.addEventListener('pointermove', (e) => {
    if (!cam) return;
    lastPt = pt(e);
    if (multi && !gesture) multiMove(e);
    else if (tool === 'arrow' && !gesture) {
      const a = e.ctrlKey ? null : shapeAt(els, ...lastPt, 8 / cam.z);
      if (a !== aim) { aim = a; paintOver(); }
    } else if (tool === 'select' && !gesture) {
      const on = under(...lastPt);
      stage.style.cursor = on || (sel.size > 1 && (() => { const b = boundsOfAll(chosen()); return lastPt[0] >= b.x && lastPt[1] >= b.y && lastPt[0] <= b.x + b.w && lastPt[1] <= b.y + b.h; })()) ? 'move' : '';
    }
  });
  stage.addEventListener('pointerleave', () => { lastPt = null; if (aim && !gesture) { aim = null; paintOver(); } });
  root.addEventListener('wheel', (e) => {
    if (!cam || e.target.closest('.dw-panel')) return;
    if (o.card && !e.ctrlKey) return; // the page scrolls
    e.preventDefault();
    e.stopPropagation();
    if (e.ctrlKey || e.metaKey) { const [x, y] = local(e); zoomAt(x, y, Math.exp(-clamp(e.deltaY, -120, 120) * 0.0035)); return; }
    const u = e.deltaMode === 1 ? 24 : 1;
    const [dx, dy] = e.shiftKey && !e.deltaX ? [e.deltaY, 0] : [e.deltaX, e.deltaY];
    cam.cx += (dx * u) / cam.z;
    cam.cy += (dy * u) / cam.z;
    camMoved();
  }, { passive: false });
  root.addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  root.addEventListener('drop', (e) => {
    const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault();
    addImage(pt(e), files);
  });
  root.addEventListener('pointerdown', (e) => { if (e.target.closest('.dw-bar, .dw-br, .dw-tl, .dw-tr, .dw-bl')) e.stopPropagation(); });
  root.addEventListener('dblclick', (e) => e.stopPropagation());
  window.addEventListener('keydown', keydown, true);
  window.addEventListener('keyup', keyup, true);
  window.addEventListener('copy', oncopy, true);
  window.addEventListener('cut', oncopy, true);
  window.addEventListener('paste', onpaste, true);
  const pasted = document.fonts && document.fonts.ready;
  if (pasted) pasted.then(() => { if (live) drawAll(); });

  drawAll();
  setLock(locked);
  { const t = tool; tool = null; setTool(t, true); }
  ro.observe(stage);

  return {
    el: root,
    fileMenu,
    fit,
    focus: () => root.focus({ preventScroll: true }),
    get empty() { return !els.length; },
    /** The item was swapped (undo) or changed elsewhere. */
    reload() {
      if (typing) { typing.el = null; stage.querySelectorAll('.dw-type').forEach((n) => n.remove()); typing = null; }
      multi = null;
      it = o.item();
      els = listOf(it);
      for (const id of [...sel]) if (!els.some((el) => el.id === id)) sel.delete(id);
      drawAll();
      if (o.card && W) { cam = camOf(it, els, W, H); applyCam(); }
      paintOver();
      refresh();
    },
    /** Hands over a press that started before the editor was there. */
    press: (e) => { W = W || stage.clientWidth; H = H || stage.clientHeight; if (!cam) { cam = camOf(it, els, W, H); applyCam(); } onDown(e); },
    menu: menuAt,
    contains: (n) => root.contains(n) || (!!pop && pop.contains(n)),
    finish() { if (typing) typing.finish(); if (multi) endMulti(); },
    destroy() {
      if (!live) return;
      this.finish();
      if (camTimer) { clearTimeout(camTimer); o.change(); }
      live = false;
      closePop();
      ro.disconnect();
      sessions.set(o.key, { cam, tool, sel: [...sel], at: performance.now() });
      window.removeEventListener('keydown', keydown, true);
      window.removeEventListener('keyup', keyup, true);
      window.removeEventListener('copy', oncopy, true);
      window.removeEventListener('cut', oncopy, true);
      window.removeEventListener('paste', onpaste, true);
      root.remove();
    },
  };
}

export const sessionOf = (key) => sessions.get(key) || null;
