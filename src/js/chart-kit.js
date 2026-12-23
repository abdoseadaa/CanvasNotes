// What every chart drawing shares: colors, text, axes, the legend and the hover
// spots. chart-paint-axes.js and chart-paint-shapes.js draw with a kit;
// chart-draw.js makes it.
//
// Colors are CSS variables with light fallbacks, so a chart follows the theme
// on the board. `fixed: true` writes plain light colors instead, for files and
// print, where the app's styles aren't there. Series differ by color and also
// by pattern (bars, areas, slices) or marker shape and dash (lines, points).

import { svgEl } from './dom.js';
import { niceTicks, tickFormat, fmtValue, labelFormat } from './chart-data.js';
import { chartType } from './chart-types.js';

// Light fallbacks of the variables in css/chart.css and styles.css.
export const HEX = {
  'chart-1': '#257de0', 'chart-2': '#f47230', 'chart-3': '#00b894', 'chart-4': '#f2a600',
  'chart-5': '#ee7fac', 'chart-6': '#008a17', 'chart-7': '#6a4ce2', 'chart-8': '#ec4647',
  text: '#1f1f1e', 'text-2': '#65645f', 'text-3': '#9b9a96', card: '#ffffff', border: '#ebebea', 'border-strong': '#c2c2c0',
  accent: '#2f6fde',
};
const SHADES = [100, 72, 50, 86, 60, 40, 78, 32]; // % of the hue, for one-hue palettes
export const FONT = '"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif';
export const DASHES = ['', '7 4', '2 4', '10 3 2 3', '', '7 4', '2 4', '10 3 2 3'];

let mctx = null;
export function textWidth(s, size, weight = 400) {
  if (!mctx) mctx = document.createElement('canvas').getContext('2d');
  mctx.font = `${weight} ${size}px ${FONT}`;
  return mctx.measureText(s).width;
}
export function fit(s, max, size, weight) {
  s = String(s);
  if (textWidth(s, size, weight) <= max) return s;
  let a = 0;
  let b = s.length;
  while (a < b) { const m = (a + b + 1) >> 1; if (textWidth(`${s.slice(0, m).trimEnd()}…`, size, weight) <= max) a = m; else b = m - 1; }
  return a ? `${s.slice(0, a).trimEnd()}…` : '';
}

/** Splits a label over at most two lines of `max` px. */
export function wrap2(s, max, size) {
  if (textWidth(s, size) <= max) return [s];
  const words = s.split(' ');
  let a = '';
  while (words.length && textWidth(`${a} ${words[0]}`.trim(), size) <= max) a = `${a} ${words.shift()}`.trim();
  return a ? [a, fit(words.join(' '), max, size)] : [fit(s, max, size)];
}

export const mixHex = (a, pct) => {
  const n = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  return `#${n.map((v) => Math.round(v * (pct / 100) + 255 * (1 - pct / 100)).toString(16).padStart(2, '0')).join('')}`;
};

/** Color of a slot (0-7): CSS for the board, or a hex value when fixed. */
export function seriesColor(it, key, slot, fixed = false) {
  if (it.palette === 'accent' || it.palette === 'gray') {
    const base = it.palette === 'accent' ? 'accent' : 'text-2';
    const pct = SHADES[slot % 8];
    return fixed ? mixHex(HEX[base], pct) : `color-mix(in srgb, var(--${base}, ${HEX[base]}) ${pct}%, var(--card, #fff))`;
  }
  const own = it.colors && it.colors[key];
  const n = Number.isInteger(own) && own >= 1 && own <= 8 ? own : (slot % 8) + 1;
  return fixed ? HEX[`chart-${n}`] : `var(--chart-${n}, ${HEX[`chart-${n}`]})`;
}

/** Fill pattern for a slot, drawn over the color. Slot 0 is solid. */
export function patternFor(id, slot, color, line) {
  const p = svgEl('pattern', { id, width: 8, height: 8, patternUnits: 'userSpaceOnUse' });
  const add = (tag, attrs, stroke = true) => {
    const e = svgEl(tag, attrs);
    e.style.cssText = stroke ? `stroke:${line};stroke-width:1.4;stroke-opacity:.5;fill:none` : `fill:${line};fill-opacity:.6`;
    p.append(e);
  };
  const bg = svgEl('rect', { width: 8, height: 8 });
  bg.style.fill = color;
  p.append(bg);
  const s = slot % 8;
  if (s === 1) add('path', { d: 'M-2 2L2 -2M0 8L8 0M6 10L10 6' });
  if (s === 2) { add('circle', { cx: 2, cy: 2, r: 1.1 }, false); add('circle', { cx: 6, cy: 6, r: 1.1 }, false); }
  if (s === 3) add('path', { d: 'M-2 6L2 10M0 0L8 8M6 -2L10 2' });
  if (s === 4) add('path', { d: 'M0 4H8' });
  if (s === 5) add('path', { d: 'M0 8L8 0M0 0L8 8' });
  if (s === 6) add('path', { d: 'M4 0V8' });
  if (s === 7) add('path', { d: 'M4 0V8M0 4H8' });
  return p;
}

/** Marker shape for a slot, centered on x, y. */
export function marker(slot, x, y, r) {
  const pts = (list) => svgEl('polygon', { points: list.map(([a, b]) => `${(x + a * r).toFixed(1)},${(y + b * r).toFixed(1)}`).join(' ') });
  switch (slot % 8) {
    case 1: return svgEl('rect', { x: x - r * 0.9, y: y - r * 0.9, width: r * 1.8, height: r * 1.8 });
    case 2: return pts([[0, -1.2], [1.1, 0.85], [-1.1, 0.85]]);
    case 3: return pts([[0, -1.3], [1.3, 0], [0, 1.3], [-1.3, 0]]);
    case 4: return pts([[0, 1.2], [1.1, -0.85], [-1.1, -0.85]]);
    case 5: return pts([[-0.4, -1.2], [0.4, -1.2], [0.4, -0.4], [1.2, -0.4], [1.2, 0.4], [0.4, 0.4], [0.4, 1.2], [-0.4, 1.2], [-0.4, 0.4], [-1.2, 0.4], [-1.2, -0.4], [-0.4, -0.4]]);
    case 6: return pts([[0, -1.25], [1.2, -0.38], [0.74, 1.02], [-0.74, 1.02], [-1.2, -0.38]]);
    case 7: return pts([[-1.2, -0.9], [1.2, -0.9], [0, 0], [1.2, 0.9], [-1.2, 0.9], [0, 0]]);
    default: return svgEl('circle', { cx: x, cy: y, r });
  }
}

/** Bar with rounded corners at its far end only. */
export function barPath(x, y0, y1, w) {
  const r = Math.min(4, w / 2, Math.abs(y1 - y0));
  const s = y1 < y0 ? 1 : -1; // up or down
  return `M${x} ${y0}V${y1 + s * r}Q${x} ${y1} ${x + r} ${y1}H${x + w - r}Q${x + w} ${y1} ${x + w} ${y1 + s * r}V${y0}Z`;
}

/** A bar lying down, rounded at its far end. */
export function rowPath(y, x0, x1, h) {
  const r = Math.min(4, h / 2, Math.abs(x1 - x0));
  const s = x1 > x0 ? 1 : -1;
  return `M${x0} ${y}H${x1 - s * r}Q${x1} ${y} ${x1} ${y + r}V${y + h - r}Q${x1} ${y + h} ${x1 - s * r} ${y + h}H${x0}Z`;
}

/** Part of a ring between two angles (clockwise from the top), or a slice when r0 is 0. */
export function arcPath(cx, cy, r0, r1, a0, a1) {
  const pt = (a, r) => `${(cx + Math.sin(a) * r).toFixed(2)} ${(cy - Math.cos(a) * r).toFixed(2)}`;
  if (a1 - a0 > Math.PI * 2 - 1e-4) {
    const ring = (r, dir) => `M${cx} ${cy - r}A${r} ${r} 0 1 ${dir} ${cx} ${cy + r}A${r} ${r} 0 1 ${dir} ${cx} ${cy - r}Z`;
    return ring(r1, 1) + (r0 > 0 ? ring(r0, 0) : '');
  }
  const big = a1 - a0 > Math.PI ? 1 : 0;
  return r0 > 0
    ? `M${pt(a0, r1)}A${r1} ${r1} 0 ${big} 1 ${pt(a1, r1)}L${pt(a1, r0)}A${r0} ${r0} 0 ${big} 0 ${pt(a0, r0)}Z`
    : `M${cx} ${cy}L${pt(a0, r1)}A${r1} ${r1} 0 ${big} 1 ${pt(a1, r1)}Z`;
}

/** A line through points: straight, 'smooth' (never past the values) or 'step'. */
export function linePath(p, how = '') {
  const f = (v) => v.toFixed(1);
  if (how === 'step') return `M${p.map(([x, y], i) => (i ? `H${f((p[i - 1][0] + x) / 2)}V${f(y)}H${f(x)}` : `${f(x)} ${f(y)}`)).join('')}`;
  if (how !== 'smooth' || p.length < 3) return `M${p.map(([x, y]) => `${f(x)} ${f(y)}`).join('L')}`;
  const d = p.slice(1).map((q, i) => (q[1] - p[i][1]) / (q[0] - p[i][0]));
  const t = p.map((_, i) => (i === 0 ? d[0] : i === p.length - 1 ? d[i - 1] : d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i])));
  let s = `M${f(p[0][0])} ${f(p[0][1])}`;
  for (let i = 1; i < p.length; i++) {
    const h = (p[i][0] - p[i - 1][0]) / 3;
    s += `C${f(p[i - 1][0] + h)} ${f(p[i - 1][1] + t[i - 1] * h)} ${f(p[i][0] - h)} ${f(p[i][1] - t[i] * h)} ${f(p[i][0])} ${f(p[i][1])}`;
  }
  return s;
}

/** Moves label positions apart until each has `gap` px, staying between lo and hi. */
export function spread(ys, gap, lo, hi) {
  const idx = ys.map((y, i) => i).sort((a, b) => ys[a] - ys[b]);
  const out = [...ys];
  let last = -Infinity;
  for (const i of idx) { out[i] = Math.max(out[i], last + gap, lo); last = out[i]; }
  last = hi + gap;
  for (const i of idx.reverse()) { out[i] = Math.min(out[i], last - gap); last = out[i]; }
  return out;
}

let seq = 0;

/** Everything a painter needs to draw one chart. `bare` leaves all text out, for small previews. */
export function makeKit(it, model, { W, H, fixed, bare }) {
  const id = `ch${++seq}`;
  const css = (n) => (fixed ? HEX[n] : `var(--${n}, ${HEX[n]})`);
  const svg = svgEl('svg', { xmlns: 'http://www.w3.org/2000/svg', viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'ch-svg', role: 'img' });
  svg.style.fontFamily = FONT;
  const defs = svgEl('defs');
  svg.append(defs);
  const type = chartType(model.kind);
  const tw = bare ? () => 0 : textWidth;
  const K = {
    it, model, type, W, H, fixed, bare, svg, css, tw, PADX: bare ? 4 : 16, top: 0, bottom: H, asked: [],
    over: svgEl('g', { class: 'ch-over' }),
    fit: (s, max, size, weight) => (bare ? '' : fit(s, max, size, weight)),
    fmt: (v) => fmtValue(v, model.unit),
    /** A note under the chart about something only the drawing knows. */
    note: (s) => { if (!(model.notes || []).includes(s)) K.asked.push(s); },
  };

  /** Adds an element: el('rect', { x, … }, { fill: 'red' }). */
  K.el = (tag, attrs, style = null, to = svg) => {
    for (const k in attrs) if (typeof attrs[k] === 'number') attrs[k] = +attrs[k].toFixed(2);
    const e = svgEl(tag, attrs);
    if (style) for (const k in style) e.style.setProperty(k, style[k]);
    if (to) to.append(e);
    return e;
  };

  K.text = (s, x, y, { size = 11.5, weight = 400, color = 'text-2', anchor = 'start', full = null, rotate = 0, halo = false, to = svg } = {}) => {
    if (bare) return null;
    const t = svgEl('text', { x: +x.toFixed(1), y: +y.toFixed(1), 'font-size': +size.toFixed(1), 'font-weight': weight, 'text-anchor': anchor });
    if (rotate) t.setAttribute('transform', `rotate(${rotate} ${x.toFixed(1)} ${y.toFixed(1)})`);
    t.style.fill = css(color);
    if (halo) { t.style.paintOrder = 'stroke'; t.style.stroke = css('card'); t.style.strokeWidth = '3px'; } // readable over a line
    t.textContent = s;
    if (full && full !== s) { const tt = svgEl('title'); tt.textContent = full; t.append(tt); }
    to.append(t);
    return t;
  };
  K.line = (x1, y1, x2, y2, color = 'border', to = svg) => K.el('line', { x1, y1, x2, y2, 'shape-rendering': 'crispEdges' }, { stroke: css(color), 'stroke-width': 1 }, to);

  // ---------- colors ----------

  const fills = new Map();
  K.styleOf = (s) => {
    if (fills.has(s.key)) return fills.get(s.key);
    const color = seriesColor(it, s.key, s.slot, fixed);
    let fill = color;
    const many = (model.slices || model.series || []).length > 1;
    if (!type.lines && !type.mono && !it.plain && !bare && many && s.slot % 8) {
      const pid = `${id}p${s.slot}`;
      defs.append(patternFor(pid, s.slot, color, css('card')));
      fill = `url(#${pid})`;
    }
    const st = { color, fill };
    fills.set(s.key, st);
    return st;
  };
  /** The chart's first color at a strength from 0 to 100, for amounts. */
  K.shade = (pct, key = 'value') => {
    const c = seriesColor(it, key, 0, fixed);
    return fixed ? mixHex(c, pct) : `color-mix(in srgb, ${c} ${Math.round(pct)}%, var(--card, #fff))`;
  };
  K.ink = (pct) => (pct >= 90 ? 'card' : 'text'); // the text that reads best on such a shade, light or dark

  K.dot = (s, x, y, r = 4, to = null) => {
    const m = marker(s.slot, x, y, r);
    m.style.cssText = `fill:${K.styleOf(s).color};stroke:${css('card')};stroke-width:1.5;paint-order:stroke`;
    if (to) to.append(m);
    return m;
  };

  /** Small key for the legend, drawn like the mark it stands for. */
  K.keyMark = (s, x, y, asLine = type.lines && type.fam !== 'xy' && !['dot', 'dumbbell'].includes(type.key)) => {
    const st = K.styleOf(s);
    if (type.lines || asLine) {
      if (asLine) K.el('line', { x1: x, y1: y, x2: x + 18, y2: y, 'stroke-dasharray': DASHES[s.slot % 8] }, { stroke: st.color, 'stroke-width': 2 });
      const m = marker(s.slot, x + 9, y, 4);
      m.style.fill = st.color;
      svg.append(m);
    } else K.el('rect', { x: x + 3, y: y - 6, width: 12, height: 12, rx: 3 }, { fill: st.fill });
  };

  /** Series names above the plot, wrapped into at most three rows. */
  K.legend = (list = model.series, lineFrom = Infinity) => {
    if (bare || list.length < 2) return;
    let x = K.PADX;
    let row = 0;
    const shown = [];
    list.forEach((s, i) => {
      const label = fit(s.name, Math.min(180, W - K.PADX * 2 - 24), 12);
      const w = 23 + textWidth(label, 12) + 16;
      if (x + w - 16 > W - K.PADX && x > K.PADX) { x = K.PADX; row++; }
      if (row > 2) return;
      shown.push({ s, label, x, row, i });
      x += w;
    });
    for (const e of shown) {
      if (e.i >= lineFrom) K.keyMark(e.s, e.x - 2, K.top + 7 + e.row * 19, true); else K.keyMark(e.s, e.x - 2, K.top + 7 + e.row * 19);
      K.text(e.label, e.x + 21, K.top + 11 + e.row * 19, { size: 12, full: e.s.name });
    }
    K.top += (Math.min(row, 2) + 1) * 19 + 4;
  };

  // ---------- axes ----------

  /** Horizontal grid lines with their values. Returns the y scale and the left edge. */
  K.yAxis = (lo, hi, y1, unit = model.unit, left0 = K.PADX, right = W - K.PADX) => {
    const ax = niceTicks(lo, hi, Math.max(2, Math.min(6, Math.floor((y1 - K.top) / 32))));
    const f = tickFormat(ax, unit);
    const names = ax.ticks.map(f);
    const left = left0 + (bare ? 0 : Math.max(...names.map((n) => tw(n, 11.5))) + 8);
    const y = (v) => y1 - ((v - ax.lo) / (ax.hi - ax.lo)) * (y1 - K.top);
    ax.ticks.forEach((t, i) => {
      if (bare && t !== 0) return;
      K.line(left, Math.round(y(t)), right, Math.round(y(t)), t === 0 ? 'border-strong' : 'border');
      K.text(names[i], left - 8, y(t) + 4, { anchor: 'end' });
    });
    return { y, left, ax };
  };

  /** Values going up, labels in a row underneath: flat if they fit (on two lines if need be), else slanted, else every few. */
  K.columns = (lo, hi, { labels = model.labels, unit = model.unit, right = W - K.PADX } = {}) => {
    const n = labels.length;
    const nice = labelFormat(labels);
    const long = labelFormat(labels, true);
    const names = labels.map(nice);
    const guess = (right - K.PADX - 48) / n;
    const widest = Math.max(...names.map((s) => tw(s, 11.5)));
    const twoLines = widest > guess - 6 && guess >= 64;
    const flat = widest <= guess - 6 || twoLines;
    const every = flat ? 1 : Math.max(1, Math.ceil(17 / guess));
    const maxLabel = Math.min(96, (K.bottom - K.top) * 0.4);
    const labelH = bare ? 2 : twoLines ? 34 : flat ? 20 : Math.min(maxLabel, widest) * 0.72 + 16;
    const y1 = K.bottom - labelH;
    // A slanted first label needs room on its left.
    const lean = flat ? 0 : Math.max(0, Math.min(maxLabel, tw(names[0], 11.5)) * 0.72 - 40);
    const { y, left, ax } = K.yAxis(lo, hi, y1, unit, K.PADX + lean, right);
    const band = (right - left) / n;
    const cx = (i) => left + band * (i + 0.5);
    names.forEach((s, i) => {
      if (i % every || bare) return;
      if (twoLines) wrap2(s, band - 8, 11.5).forEach((l, j) => K.text(l, cx(i), y1 + 17 + j * 14, { anchor: 'middle', full: long(labels[i]) }));
      else if (flat) K.text(s, cx(i), y1 + 17, { anchor: 'middle' });
      else K.text(fit(s, maxLabel, 11.5), cx(i) + 4, y1 + 13, { anchor: 'end', rotate: -45, full: long(labels[i]) });
    });
    return { n, y, ax, left, right, band, cx, y0: K.top, y1, long, zero: y(Math.max(ax.lo, Math.min(ax.hi, 0))) };
  };

  /** How many rows of at least `min` px fit, with a note when some don't. */
  K.fitRows = (n, space, min = 15) => {
    if (bare) return Math.min(n, 7);
    const max = Math.max(1, Math.floor(space / min));
    if (n <= max) return n;
    K.note(`Showing the first ${max} of ${n}. A taller chart shows more`);
    return max;
  };

  /** Labels down the left side, values going right. `ends` is room for text after the longest bar. */
  K.rows = (lo, hi, { labels = model.labels, unit = model.unit, ends = 0, axis = true, min = 15 } = {}) => {
    const y0 = K.top;
    const y1 = K.bottom - (axis && !bare ? 20 : 2);
    const n = K.fitRows(labels.length, y1 - y0, min);
    const long = labelFormat(labels, true);
    const names = labels.slice(0, n).map(labelFormat(labels));
    const room = bare ? 0 : Math.min(W * 0.36, Math.max(...names.map((s) => tw(s, 12))));
    const left = K.PADX + room + (bare ? 0 : 10);
    const right = W - K.PADX - ends;
    const ax = niceTicks(lo, hi, Math.max(2, Math.min(7, Math.floor((right - left) / 58))));
    const f = tickFormat(ax, unit);
    const x = (v) => left + ((v - ax.lo) / (ax.hi - ax.lo)) * (right - left);
    if (axis) {
      for (const t of ax.ticks) {
        if (bare && t !== 0) continue;
        K.line(Math.round(x(t)), y0, Math.round(x(t)), y1, t === 0 ? 'border-strong' : 'border');
        K.text(f(t), x(t), y1 + 16, { anchor: t === ax.hi && !ends ? 'end' : 'middle' });
      }
    }
    const rowH = (y1 - y0) / n;
    const cy = (i) => y0 + rowH * (i + 0.5);
    names.forEach((s, i) => K.text(K.fit(s, room, 12), left - 10, cy(i) + 4, { size: 12, anchor: 'end', full: long(labels[i]) }));
    return { n, x, ax, left, right, y0, y1, rowH, cy, long, zero: x(Math.max(ax.lo, Math.min(ax.hi, 0))) };
  };

  /** A set goal across the plot. */
  K.goalLine = (f, sideways = false) => {
    if (model.goal == null) return;
    const g = K.el('line', sideways
      ? { x1: f.x(model.goal), x2: f.x(model.goal), y1: f.y0, y2: f.y1 }
      : { x1: f.left, x2: f.right, y1: f.y(model.goal), y2: f.y(model.goal) }, { stroke: css('text'), 'stroke-width': 1.5, 'stroke-dasharray': '5 4' });
    const label = `Goal ${K.fmt(model.goal)}`;
    if (sideways) K.text(label, Math.min(f.right - tw(label, 11.5) / 2, f.x(model.goal)), f.y0 - 3, { anchor: 'middle', color: 'text', halo: true });
    else K.text(label, f.right, f.y(model.goal) - 5, { anchor: 'end', color: 'text', halo: true });
    return g;
  };

  // ---------- hover ----------

  const inside = (b, x, y) => x >= b[0] && x <= b[0] + b[2] && y >= b[1] && y <= b[1] + b[3];
  /**
   * The spots that react to the pointer: { x, y (where the tip goes), title, rows, box: [x, y, w, h] | test(x, y), mark() }.
   * With `near`, the closest spot within that many px answers.
   */
  K.finish = (spots, { near = 0 } = {}) => {
    if (!K.over.parentNode) svg.append(K.over);
    return {
      svg, model, count: spots.length,
      hit(px, py) {
        if (near) {
          let best = -1;
          let d = near * near;
          spots.forEach((s, i) => { const q = (s.x - px) ** 2 + (s.y - py) ** 2; if (q < d) { d = q; best = i; } });
          return best;
        }
        for (let i = spots.length - 1; i >= 0; i--) { const s = spots[i]; if (s.test ? s.test(px, py) : inside(s.box, px, py)) return i; }
        return -1;
      },
      at(i) {
        const s = spots[i];
        return {
          x: s.x, y: s.y, title: s.title || '', rows: s.rows,
          mark: () => { if (s.mark) s.mark(K.over); else if (s.box) K.el('rect', { x: s.box[0], y: s.box[1], width: s.box[2], height: s.box[3], rx: 4 }, { fill: css('text'), 'fill-opacity': 0.06 }, K.over); },
        };
      },
    };
  };
  K.row = (s, value, name = s.name) => ({ color: K.styleOf(s).color, slot: s.slot, name, value });
  return K;
}
