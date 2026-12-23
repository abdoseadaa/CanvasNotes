// Content of the Space object types: shapes, frames and arrows.
//
// Shapes and frames look like this in both views. Arrows only show in Space;
// Tidy skips them. Space wires up the interaction in space-objects.js.
//
// Data:
//   shape  { kind, text, fill, stroke, x, y, w, height }
//   frame  { title, x, y, w, height }
//   arrow  { from: { id } | { x, y }, to: ..., text, style: { line, dash, head, color }, x, y, w, ox, oy }
// `height` is the size you set; `h` stays the measured height Space keeps.

import { h, svgEl, autosize, focusTA } from './dom.js';
import { icon } from './icons.js';

export const SHAPES = [
  { kind: 'rect', label: 'Rectangle', icon: 'square' },
  { kind: 'rounded', label: 'Rounded rectangle', icon: 'square-round-corner' },
  { kind: 'ellipse', label: 'Ellipse', icon: 'circle' },
  { kind: 'diamond', label: 'Diamond', icon: 'diamond' },
  { kind: 'triangle', label: 'Triangle', icon: 'triangle' },
];
export const LINE_COLORS = ['ink', 'gray', 'red', 'orange', 'yellow', 'green', 'blue', 'purple'];
export const FILL_COLORS = ['none', 'white', 'gray', 'red', 'orange', 'yellow', 'green', 'blue', 'purple'];
export const COLOR_NAMES = {
  ink: 'Ink', none: 'No fill', white: 'White', gray: 'Gray', red: 'Red', orange: 'Orange',
  yellow: 'Yellow', green: 'Green', blue: 'Blue', purple: 'Purple',
};
export const ARROW_STYLE = { line: 'curved', dash: 'solid', head: 'end', color: 'ink' };

const shapeKind = (k) => (SHAPES.some((s) => s.kind === k) ? k : 'rounded');
export const lineVar = (c) => (c === 'none' ? 'transparent' : `var(--so-line-${LINE_COLORS.includes(c) ? c : 'ink'})`);
export const fillVar = (c) => (c === 'none' ? 'transparent' : `var(--so-fill-${FILL_COLORS.includes(c) ? c : 'white'})`);

/** Outline of a shape kind in a w × h box, as an SVG element. */
export function shapeOutline(kind, w, hh, inset = 1) {
  const a = inset;
  const r = w - inset;
  const b = hh - inset;
  switch (shapeKind(kind)) {
    case 'rect': return svgEl('rect', { x: a, y: a, width: Math.max(0, r - a), height: Math.max(0, b - a), rx: 2 });
    case 'ellipse': return svgEl('ellipse', { cx: w / 2, cy: hh / 2, rx: Math.max(0, w / 2 - a), ry: Math.max(0, hh / 2 - a) });
    case 'diamond': return svgEl('polygon', { points: `${w / 2},${a} ${r},${hh / 2} ${w / 2},${b} ${a},${hh / 2}` });
    case 'triangle': return svgEl('polygon', { points: `${w / 2},${a} ${r},${b} ${a},${b}`, 'stroke-linejoin': 'round' });
    default: {
      const rad = Math.min(16, w / 4, hh / 4);
      return svgEl('rect', { x: a, y: a, width: Math.max(0, r - a), height: Math.max(0, b - a), rx: rad });
    }
  }
}

/** Small picture of a shape, for buttons and Tidy rows. */
export function shapeIcon(kind, fill, stroke, size = 18) {
  const s = svgEl('svg', { width: size, height: size, viewBox: '0 0 20 20', class: 'so-icon', 'aria-hidden': 'true' });
  const k = shapeKind(kind);
  const o = k === 'rect' || k === 'rounded'
    ? shapeOutline(k, 20, 15, 1.5)
    : shapeOutline(k, 20, 20, 1.5);
  if (k === 'rect' || k === 'rounded') o.setAttribute('transform', 'translate(0 2.5)');
  o.style.fill = fill ? fillVar(fill) : 'none';
  o.style.stroke = stroke ? lineVar(stroke) : 'currentColor';
  o.setAttribute('stroke-width', '1.6');
  s.append(o);
  return s;
}

export function objectWidget(it, c) {
  if (it.type === 'shape') return c.mode === 'tidy' && !c.free ? shapeRow(it, c) : shapeWidget(it, c);
  if (it.type === 'frame') return c.mode === 'tidy' ? frameRow(it, c) : frameWidget(it, c);
  return arrowWidget(it, c);
}

// ---------- shapes ----------

function shapeTA(it, c, placeholder) {
  const ta = h('textarea', { class: 'tx so-tx', rows: 1, spellcheck: 'true', placeholder });
  ta.value = it.text || '';
  ta.addEventListener('input', () => { it.text = ta.value; autosize(ta); c.change(); });
  return ta;
}

function shapeWidget(it, c) {
  const svg = svgEl('svg', { class: 'so-shape-svg', 'aria-hidden': 'true' });
  const ta = shapeTA(it, c, 'Type something');
  const box = h('div', { class: `so-shape k-${shapeKind(it.kind)}` }, svg, h('div', { class: 'so-shape-text' }, ta));

  function layout() {
    const w = box.offsetWidth || it.w;
    const hh = box.offsetHeight || it.height || 100;
    svg.setAttribute('viewBox', `0 0 ${w} ${hh}`);
    svg.setAttribute('width', w);
    svg.setAttribute('height', hh);
    const o = shapeOutline(it.kind, w, hh, 1.5);
    o.setAttribute('class', 'so-outline');
    o.style.fill = fillVar(it.fill || 'white');
    o.style.stroke = lineVar(it.stroke || 'ink');
    svg.replaceChildren(o);
  }
  /** Re-read size, kind and colors from the item. */
  box.cnLayout = () => {
    box.className = `so-shape k-${shapeKind(it.kind)}`;
    box.style.minHeight = `${Math.max(24, it.height || 100)}px`;
    layout();
  };
  box.cnLayout();
  const ro = new ResizeObserver(layout);
  ro.observe(box);
  box.addEventListener('dblclick', (e) => { if (e.target !== ta) focusTA(ta, 'end'); });
  box.cnTA = ta;
  box.cnFocus = (where) => focusTA(ta, where);
  box.cnDestroy = () => ro.disconnect();
  return box;
}

function shapeRow(it, c) {
  const ta = shapeTA(it, c, 'Shape');
  const row = h('div', { class: 'so-row' }, shapeIcon(it.kind, it.fill || 'white', it.stroke || 'ink', 20), ta);
  row.cnTA = ta;
  row.cnFocus = (where) => focusTA(ta, where);
  return row;
}

// ---------- frames ----------

function frameWidget(it, c) {
  const label = h('div', { class: 'so-frame-label', title: 'Double-click to rename' });
  const paintLabel = () => {
    label.textContent = it.title || 'Frame';
    label.classList.toggle('empty', !it.title);
  };
  paintLabel();
  const edges = ['t', 'r', 'b', 'l'].map((s) => h('div', { class: `so-frame-edge e-${s}` }));
  const box = h('div', { class: 'so-frame' }, label, edges);
  box.cnLayout = () => { box.style.height = `${Math.max(40, it.height || 320)}px`; };
  box.cnLayout();

  let input = null;
  function rename() {
    if (input) { input.focus({ preventScroll: true }); return; }
    input = h('input', { class: 'so-frame-input', value: it.title || '', placeholder: 'Frame', maxlength: '120', spellcheck: 'true' });
    const done = (keep) => {
      if (!input) return;
      // Clear `input` first: removing a focused field fires blur, which calls done again.
      const el = input;
      input = null;
      const v = el.value.trim();
      const changed = keep && v !== (it.title || '');
      if (changed) it.title = v;
      el.remove();
      label.style.display = '';
      paintLabel();
      if (changed) c.change();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); done(true); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
    });
    input.addEventListener('blur', () => done(true));
    label.style.display = 'none';
    box.append(input);
    input.focus({ preventScroll: true });
    input.select();
  }
  label.addEventListener('dblclick', rename);
  box.cnFocus = rename;
  return box;
}

function frameRow(it, c) {
  const input = h('input', { class: 'so-section-title', value: it.title || '', placeholder: 'Frame', maxlength: '120', spellcheck: 'true' });
  input.addEventListener('input', () => { it.title = input.value; c.change(); });
  const row = h('div', { class: 'so-section' }, icon('frame', 16), input);
  row.cnFocus = () => input.focus({ preventScroll: true });
  return row;
}

// ---------- arrows ----------

const r1 = (v) => Math.round(v * 10) / 10;

function arrowWidget(it, c) {
  const svg = svgEl('svg', { class: 'so-arrow-svg', width: 1, height: 1 });
  const hit = svgEl('path', { class: 'so-hit', fill: 'none' });
  const line = svgEl('path', { class: 'so-line', fill: 'none' });
  const heads = svgEl('path', { class: 'so-heads' });
  svg.append(hit, line, heads);
  const label = h('div', { class: 'so-label', spellcheck: 'true' });
  label.textContent = it.text || '';
  const handles = [h('div', { class: 'so-end', 'data-end': 'from' }), h('div', { class: 'so-end', 'data-end': 'to' })];
  const box = h('div', { class: 'so-arrow' }, svg, label, handles);

  /** Draws the arrow from geometry in the item's own coordinates. */
  box.cnDraw = (g) => {
    const st = { ...ARROW_STYLE, ...(it.style || {}) };
    const [p1, c1, c2, p2] = g.pts;
    const color = lineVar(st.color);
    const headStart = st.head === 'both';
    const headEnd = st.head !== 'none';
    const L = 12;
    const dir = (tip, from) => {
      let dx = tip[0] - from[0];
      let dy = tip[1] - from[1];
      const d = Math.hypot(dx, dy) || 1;
      dx /= d; dy /= d;
      return [dx, dy];
    };
    const u2 = dir(p2, Math.hypot(p2[0] - c2[0], p2[1] - c2[1]) > 1 ? c2 : p1);
    const u1 = dir(p1, Math.hypot(p1[0] - c1[0], p1[1] - c1[1]) > 1 ? c1 : p2);
    // Stop the line short of each head so the tip stays sharp.
    const e1 = headStart ? [p1[0] - u1[0] * L * 0.6, p1[1] - u1[1] * L * 0.6] : p1;
    const e2 = headEnd ? [p2[0] - u2[0] * L * 0.6, p2[1] - u2[1] * L * 0.6] : p2;
    const d = g.straight
      ? `M${r1(e1[0])} ${r1(e1[1])} L${r1(e2[0])} ${r1(e2[1])}`
      : `M${r1(e1[0])} ${r1(e1[1])} C${r1(c1[0])} ${r1(c1[1])} ${r1(c2[0])} ${r1(c2[1])} ${r1(e2[0])} ${r1(e2[1])}`;
    hit.setAttribute('d', d);
    line.setAttribute('d', d);
    line.setAttribute('stroke-dasharray', st.dash === 'dashed' ? '7 6' : 'none');
    line.style.stroke = color;
    const head = (tip, u) => {
      const bx = tip[0] - u[0] * L;
      const by = tip[1] - u[1] * L;
      const nx = -u[1] * L * 0.45;
      const ny = u[0] * L * 0.45;
      return `M${r1(tip[0])} ${r1(tip[1])} L${r1(bx + nx)} ${r1(by + ny)} L${r1(bx - nx)} ${r1(by - ny)} Z`;
    };
    heads.setAttribute('d', `${headEnd ? head(p2, u2) : ''}${headStart ? head(p1, u1) : ''}`);
    heads.style.fill = color;
    heads.style.stroke = color;
    label.style.left = `${r1(g.mid[0])}px`;
    label.style.top = `${r1(g.mid[1])}px`;
    label.style.color = st.color === 'ink' ? '' : color;
    handles[0].style.left = `${r1(p1[0])}px`;
    handles[0].style.top = `${r1(p1[1])}px`;
    handles[1].style.left = `${r1(p2[0])}px`;
    handles[1].style.top = `${r1(p2[1])}px`;
    box.classList.toggle('has-label', !!it.text);
  };

  /** Edit the label in place. */
  box.cnFocus = () => {
    label.contentEditable = 'plaintext-only';
    box.classList.add('editing');
    label.focus({ preventScroll: true });
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(label);
    if (sel) { sel.removeAllRanges(); sel.addRange(range); }
  };
  label.addEventListener('input', () => {
    it.text = label.textContent.replace(/\n+/g, ' ').slice(0, 300);
    box.classList.toggle('has-label', !!it.text);
    c.change();
  });
  label.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); label.blur(); }
  });
  label.addEventListener('blur', () => {
    label.contentEditable = 'false';
    box.classList.remove('editing');
    const t = String(it.text || '').trim();
    if (t !== it.text) { it.text = t; c.change(); }
    label.textContent = it.text;
    box.classList.toggle('has-label', !!it.text);
  });
  box.cnLabel = label;
  return box;
}
