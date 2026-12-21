// Draws a chart model (chart-data.js) as SVG.
//
// Colors are CSS variables with light fallbacks, so a chart follows the theme
// on the board. `fixed: true` writes plain light colors instead, for files and
// print, where the app's styles aren't there. Series differ by color and also
// by pattern (bars, areas, slices) or marker shape and dash (lines, points).

import { svgEl } from './dom.js';
import { buildModel, niceTicks, tickFormat, fmtValue, labelFormat, isPie } from './chart-data.js';

// Light fallbacks of the variables in css/chart.css and styles.css.
const HEX = {
  'chart-1': '#257de0', 'chart-2': '#f47230', 'chart-3': '#00b894', 'chart-4': '#f2a600',
  'chart-5': '#ee7fac', 'chart-6': '#008a17', 'chart-7': '#6a4ce2', 'chart-8': '#ec4647',
  text: '#1f1f1e', 'text-2': '#65645f', 'text-3': '#9b9a96', card: '#ffffff', border: '#ebebea', 'border-strong': '#c2c2c0',
  accent: '#2f6fde',
};
const SHADES = [100, 72, 50, 86, 60, 40, 78, 32]; // % of the hue, for one-hue palettes
const FONT = '"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif';
const DASHES = ['', '7 4', '2 4', '10 3 2 3', '', '7 4', '2 4', '10 3 2 3'];

let seq = 0;
let mctx = null;
function textWidth(s, size, weight = 400) {
  if (!mctx) mctx = document.createElement('canvas').getContext('2d');
  mctx.font = `${weight} ${size}px ${FONT}`;
  return mctx.measureText(s).width;
}
function fit(s, max, size, weight) {
  s = String(s);
  if (textWidth(s, size, weight) <= max) return s;
  let a = 0;
  let b = s.length;
  while (a < b) { const m = (a + b + 1) >> 1; if (textWidth(`${s.slice(0, m).trimEnd()}…`, size, weight) <= max) a = m; else b = m - 1; }
  return a ? `${s.slice(0, a).trimEnd()}…` : '';
}

/** Splits a label over at most two lines of `max` px. */
function wrap2(s, max, size) {
  if (textWidth(s, size) <= max) return [s];
  const words = s.split(' ');
  let a = '';
  while (words.length && textWidth(`${a} ${words[0]}`.trim(), size) <= max) a = `${a} ${words.shift()}`.trim();
  return a ? [a, fit(words.join(' '), max, size)] : [fit(s, max, size)];
}

const mixHex = (a, pct) => {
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
function patternFor(id, slot, color, line) {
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
function marker(slot, x, y, r) {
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
function barPath(x, y0, y1, w) {
  const r = Math.min(4, w / 2, Math.abs(y1 - y0));
  const s = y1 < y0 ? 1 : -1; // up or down
  return `M${x} ${y0}V${y1 + s * r}Q${x} ${y1} ${x + r} ${y1}H${x + w - r}Q${x + w} ${y1} ${x + w} ${y1 + s * r}V${y0}Z`;
}

/**
 * Draws the chart at width × height px. Returns { svg, model, count, hit(x, y), at(i) }:
 * hit gives the index of the category, slice or point under a spot (or -1) and
 * at(i) says what to show for it: { x, y, title, rows: [{ color, slot, name, value }], mark(on) }.
 */
export function drawChart(it, { width, height, fixed = false, model = buildModel(it) }) {
  const W = Math.max(120, Math.round(width));
  const H = Math.max(100, Math.round(height));
  const id = `ch${++seq}`;
  const css = (n) => (fixed ? HEX[n] : `var(--${n}, ${HEX[n]})`);
  const svg = svgEl('svg', { xmlns: 'http://www.w3.org/2000/svg', viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'ch-svg', role: 'img', 'aria-label': describe(model) });
  svg.style.fontFamily = FONT;
  const defs = svgEl('defs');
  const over = svgEl('g', { class: 'ch-over' });
  const none = { svg, model, count: 0, hit: () => -1, at: () => null };

  const text = (s, x, y, { size = 11.5, weight = 400, color = 'text-2', anchor = 'start', full = null, rotate = 0 } = {}) => {
    const t = svgEl('text', { x: +x.toFixed(1), y: +y.toFixed(1), 'font-size': size, 'font-weight': weight, 'text-anchor': anchor });
    if (rotate) t.setAttribute('transform', `rotate(${rotate} ${x.toFixed(1)} ${y.toFixed(1)})`);
    t.style.fill = css(color);
    t.textContent = s;
    if (full && full !== s) { const tt = svgEl('title'); tt.textContent = full; t.append(tt); }
    svg.append(t);
    return t;
  };
  const line = (x1, y1, x2, y2, color) => {
    const l = svgEl('line', { x1, y1, x2, y2, 'shape-rendering': 'crispEdges' });
    l.style.cssText = `stroke:${css(color)};stroke-width:1`;
    svg.append(l);
  };

  const PADX = 16;
  let top = 28;
  text(fit(model.title, W - PADX * 2, 14, 600), PADX, top - 2, { size: 14, weight: 600, color: 'text', full: model.title });
  top += 12;

  if (model.error) {
    const words = model.error.split(' ');
    const lines = [''];
    for (const w of words) {
      const next = `${lines[lines.length - 1]} ${w}`.trim();
      if (textWidth(next, 13) > W - 48 && lines[lines.length - 1]) lines.push(w); else lines[lines.length - 1] = next;
    }
    const y = Math.max(top + 14, H / 2 - (lines.length - 1) * 9);
    lines.forEach((l, i) => text(l, W / 2, y + i * 19, { size: 13, anchor: 'middle', color: 'text-2' }));
    return none;
  }

  // ---------- series styles ----------

  const entries = model.slices || model.series;
  const lines = model.kind === 'line' || model.kind === 'scatter';
  const fills = new Map();
  const styleOf = (s) => {
    if (fills.has(s.key)) return fills.get(s.key);
    const color = seriesColor(it, s.key, s.slot, fixed);
    let fill = color;
    if (!lines && !it.plain && entries.length > 1 && s.slot % 8) {
      const pid = `${id}p${s.slot}`;
      defs.append(patternFor(pid, s.slot, color, css('card')));
      fill = `url(#${pid})`;
    }
    const st = { color, fill };
    fills.set(s.key, st);
    return st;
  };
  svg.append(defs);

  /** Small key for the legend, drawn like the mark it stands for. */
  const keyMark = (s, x, y) => {
    const st = styleOf(s);
    if (lines) {
      if (model.kind === 'line') {
        const l = svgEl('line', { x1: x, y1: y, x2: x + 18, y2: y, 'stroke-dasharray': DASHES[s.slot % 8] });
        l.style.cssText = `stroke:${st.color};stroke-width:2`;
        svg.append(l);
      }
      const m = marker(s.slot, x + 9, y, 4);
      m.style.fill = st.color;
      svg.append(m);
    } else {
      const r = svgEl('rect', { x: x + 3, y: y - 6, width: 12, height: 12, rx: 3 });
      r.style.fill = st.fill;
      svg.append(r);
    }
  };

  const notes = (model.notes || []).join(' · ');
  let bottom = H - 12;
  if (notes) { text(fit(notes, W - PADX * 2, 11), PADX, H - 11, { size: 11, color: 'text-3', full: notes }); bottom -= 18; }

  if (model.slices) return pie();

  // Legend above the plot, wrapped into rows (two at most).
  if (model.series.length > 1) {
    let x = PADX;
    let row = 0;
    const shown = [];
    for (const s of model.series) {
      const label = fit(s.name, Math.min(180, W - PADX * 2 - 24), 12);
      const w = 23 + textWidth(label, 12) + 16;
      if (x + w - 16 > W - PADX && x > PADX) { x = PADX; row++; }
      if (row > 2) break;
      shown.push({ s, label, x, row });
      x += w;
    }
    for (const e of shown) {
      keyMark(e.s, e.x - 2, top + 7 + e.row * 19);
      text(e.label, e.x + 21, top + 11 + e.row * 19, { size: 12, full: e.s.name });
    }
    top += (Math.min(row, 2) + 1) * 19 + 4;
  }
  top += 8;
  return model.kind === 'scatter' ? scatter() : cartesian();

  // ---------- axes ----------

  /** Horizontal grid lines with their values. Returns the y scale and the left edge. */
  function yAxis(lo, hi, y1, unit, left0) {
    const ax = niceTicks(lo, hi, Math.max(2, Math.min(6, Math.floor((y1 - top) / 42))));
    const f = tickFormat(ax, unit);
    const names = ax.ticks.map(f);
    const left = left0 + Math.max(...names.map((n) => textWidth(n, 11.5))) + 8;
    const y = (v) => y1 - ((v - ax.lo) / (ax.hi - ax.lo)) * (y1 - top);
    ax.ticks.forEach((t, i) => {
      line(left, Math.round(y(t)), W - PADX, Math.round(y(t)), t === 0 ? 'border-strong' : 'border');
      text(names[i], left - 8, y(t) + 4, { anchor: 'end' });
    });
    return { y, left, ax };
  }

  // ---------- bars, lines and areas ----------

  function cartesian() {
    const n = model.labels.length;
    const { series, unit } = model;
    const bars = model.kind === 'bar' || model.kind === 'stacked';
    const stacked = model.stacks;

    // Stacks: from/to of each value; positives go up from zero, negatives down.
    const spans = series.map(() => []);
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < n; i++) {
      let up = 0;
      let down = 0;
      series.forEach((s, k) => {
        const v = s.values[i];
        if (stacked) {
          const from = (v || 0) < 0 ? down : up;
          const to = from + (v || 0);
          if ((v || 0) < 0) down = to; else up = to;
          spans[k][i] = [from, to];
          lo = Math.min(lo, down); hi = Math.max(hi, up);
        } else if (v != null) { spans[k][i] = [0, v]; lo = Math.min(lo, v); hi = Math.max(hi, v); }
      });
    }
    // Bars and areas start at zero. A line may start higher when its values are close together.
    if (model.kind !== 'line' || lo < 0 || lo < hi * 0.6) { lo = Math.min(0, lo); hi = Math.max(0, hi); }

    // Category labels: flat if they fit (on two lines if need be), else slanted, else every few.
    const nice = labelFormat(model.labels);
    const long = labelFormat(model.labels, true);
    const names = model.labels.map(nice);
    const guess = (W - PADX * 2 - 48) / n;
    const widest = Math.max(...names.map((s) => textWidth(s, 11.5)));
    const twoLines = widest > guess - 6 && guess >= 64;
    const flat = widest <= guess - 6 || twoLines;
    const every = flat ? 1 : Math.max(1, Math.ceil(17 / guess));
    const maxLabel = Math.min(96, (bottom - top) * 0.4);
    const labelH = twoLines ? 34 : flat ? 20 : Math.min(maxLabel, widest) * 0.72 + 16;
    const y1 = bottom - labelH;
    // A slanted first label needs room on its left.
    const lean = flat ? 0 : Math.max(0, Math.min(maxLabel, textWidth(names[0], 11.5)) * 0.72 - 40);
    const { y, left, ax } = yAxis(lo, hi, y1, unit, PADX + lean);
    const right = W - PADX;
    const band = (right - left) / n;
    const cx = (i) => left + band * (i + 0.5);
    names.forEach((s, i) => {
      if (i % every) return;
      if (twoLines) wrap2(s, band - 8, 11.5).forEach((l, j) => text(l, cx(i), y1 + 17 + j * 14, { anchor: 'middle', full: long(model.labels[i]) }));
      else if (flat) text(s, cx(i), y1 + 17, { anchor: 'middle' });
      else text(fit(s, maxLabel, 11.5), cx(i) + 4, y1 + 13, { anchor: 'end', rotate: -45, full: long(model.labels[i]) });
    });

    const zero = y(Math.max(ax.lo, Math.min(ax.hi, 0)));
    const g = svgEl('g');
    svg.append(over, g);
    if (bars) drawBars(); else drawLines();

    function drawBars() {
      const m = stacked ? 1 : series.length;
      const gap = m > 1 && band > m * 5 ? 2 : 0;
      const bw = Math.max(1, Math.min(stacked || m === 1 ? 32 : 24, (band * 0.76 - gap * (m - 1)) / m));
      const total = bw * m + gap * (m - 1);
      series.forEach((s, k) => {
        const st = styleOf(s);
        s.values.forEach((v, i) => {
          if (v == null || (v === 0 && stacked)) return;
          const x = cx(i) - total / 2 + (stacked ? 0 : k * (bw + gap));
          let el;
          if (stacked) {
            const [a, b] = spans[k][i];
            const ya = y(Math.max(a, b));
            const yb = y(Math.min(a, b));
            // The outermost piece has the rounded end; pieces are 2px apart.
            const last = !series.some((o, j) => j > k && o.values[i] && (o.values[i] < 0) === (v < 0));
            const hgt = yb - ya;
            const inset = hgt > 4 && Math.abs(Math.min(Math.abs(a), Math.abs(b))) > 0 ? 2 : 0;
            if (last) el = svgEl('path', { d: v > 0 ? barPath(x, yb - inset, ya, bw) : barPath(x, ya + inset, yb, bw) });
            else el = svgEl('rect', { x, y: v > 0 ? ya : ya + inset, width: bw, height: Math.max(0.5, hgt - inset) });
          } else {
            const yv = y(v);
            el = v === 0 ? svgEl('rect', { x, y: zero - 1, width: bw, height: 1 }) : svgEl('path', { d: barPath(x, zero, Math.abs(yv - zero) < 1 ? zero + (v < 0 ? 1 : -1) : yv, bw) });
          }
          el.style.fill = st.fill;
          g.append(el);
        });
      });
      // One short series: write each value on its bar.
      if (m === 1 && !stacked && n <= 14) {
        const vals = series[0].values.map((v) => (v == null ? null : fmtValue(v, unit)));
        if (Math.max(...vals.map((s) => (s ? textWidth(s, 11.5, 600) : 0))) < band - 4) {
          series[0].values.forEach((v, i) => {
            if (v == null) return;
            const t = text(vals[i], cx(i), v < 0 ? y(v) + 14 : y(v) - 5, { anchor: 'middle', weight: 600, color: 'text' });
            // Keep the label readable over a grid line.
            t.style.paintOrder = 'stroke';
            t.style.stroke = css('card');
            t.style.strokeWidth = '3px';
          });
        }
      }
    }

    function drawLines() {
      const area = model.kind === 'area';
      const order = series.map((s, k) => [s, k]);
      if (area) {
        for (const [s, k] of order) {
          const st = styleOf(s);
          for (const run of runs(s, k)) {
            const topEdge = run.map((i) => `${cx(i).toFixed(1)} ${y(spans[k][i][1]).toFixed(1)}`);
            const base = run.slice().reverse().map((i) => `${cx(i).toFixed(1)} ${y(stacked ? spans[k][i][0] : 0).toFixed(1)}`);
            const p = svgEl('path', { d: `M${topEdge.join('L')}L${base.join('L')}Z` });
            p.style.cssText = `fill:${st.fill};fill-opacity:${stacked ? 0.42 : 0.16}`;
            g.append(p);
          }
        }
      }
      for (const [s, k] of order) {
        const st = styleOf(s);
        const wrap = svgEl('g');
        for (const run of runs(s, k)) {
          const p = svgEl('path', {
            d: `M${run.map((i) => `${cx(i).toFixed(1)} ${y(spans[k][i][1]).toFixed(1)}`).join('L')}`,
            'stroke-dasharray': area ? '' : DASHES[s.slot % 8],
          });
          p.style.cssText = `fill:none;stroke:${st.color};stroke-width:2;stroke-linejoin:round;stroke-linecap:round`;
          wrap.append(p);
          // Markers on short lines; on long ones only a few, plus single points between gaps.
          const step = n <= 24 ? 1 : Math.ceil(n / 12);
          if (!area || run.length === 1) run.forEach((i, j) => { if (run.length === 1 || i % step === 0 || j === run.length - 1) wrap.append(dot(s, cx(i), y(spans[k][i][1]))); });
        }
        g.append(wrap);
      }
    }

    /** Index runs without missing values, so a gap in the data is a gap in the line. */
    function runs(s) {
      if (stacked) return [s.values.map((_, i) => i)];
      const out = [];
      let cur = null;
      s.values.forEach((v, i) => { if (v == null) cur = null; else { if (!cur) out.push(cur = []); cur.push(i); } });
      return out;
    }

    return {
      svg, model, count: n,
      hit: (px, py) => (px < left || px > right || py < top - 10 || py > bottom ? -1 : Math.max(0, Math.min(n - 1, Math.floor((px - left) / band)))),
      at(i) {
        const vals = series.map((s, k) => ({ s, v: s.values[i], k }));
        const peak = Math.max(...vals.map(({ v, k }) => (v == null ? -Infinity : spans[k][i][1])));
        const rows = vals.map(({ s, v }) => ({ color: styleOf(s).color, slot: s.slot, name: s.name, value: fmtValue(v, unit) }));
        if (stacked && series.length > 1) {
          rows.reverse();
          rows.push({ name: 'Total', value: fmtValue(vals.reduce((a, { v }) => a + (v || 0), 0), unit) });
        }
        return {
          x: cx(i), y: y(Number.isFinite(peak) ? Math.max(ax.lo, Math.min(ax.hi, peak)) : ax.lo), title: long(model.labels[i]), rows,
          mark() {
            if (bars) {
              const r = svgEl('rect', { x: cx(i) - band / 2, y: top, width: band, height: y1 - top, rx: 4 });
              r.style.cssText = `fill:${css('text')};fill-opacity:.06`;
              over.append(r);
              return;
            }
            const l = svgEl('line', { x1: cx(i), y1: top, x2: cx(i), y2: y1 });
            l.style.cssText = `stroke:${css('border-strong')};stroke-width:1`;
            over.append(l);
            const dots = svgEl('g', { class: 'ch-over' });
            for (const { s, v, k } of vals) if (v != null) dots.append(dot(s, cx(i), y(spans[k][i][1]), 5));
            svg.append(dots);
          },
        };
      },
    };
  }

  function dot(s, x, y, r = 4) {
    const m = marker(s.slot, x, y, r);
    m.style.cssText = `fill:${styleOf(s).color};stroke:${css('card')};stroke-width:1.5;paint-order:stroke`;
    return m;
  }

  // ---------- scatter ----------

  function scatter() {
    const pts = model.series.flatMap((s) => s.points.map((p) => ({ ...p, s })));
    const range = (k) => {
      let lo = Infinity;
      let hi = -Infinity;
      for (const p of pts) { lo = Math.min(lo, p[k]); hi = Math.max(hi, p[k]); }
      // Start at zero unless the values sit far from it.
      if (lo > 0 && lo < (hi - lo) * 1.5) lo = 0;
      if (hi < 0 && -hi < (hi - lo) * 1.5) hi = 0;
      return [lo, hi];
    };
    if (model.yName) { text(fit(model.yName, W - PADX * 2, 11.5), PADX, top + 2, { full: model.yName }); top += 18; }
    const y1 = bottom - 38;
    const [ylo, yhi] = range('y');
    const { y, left } = yAxis(ylo, yhi, y1, model.unit, PADX);
    const right = W - PADX;
    const [xlo, xhi] = range('x');
    const ax = niceTicks(xlo, xhi, Math.max(2, Math.min(8, Math.floor((right - left) / 80))));
    const x = (v) => left + 6 + ((v - ax.lo) / (ax.hi - ax.lo)) * (right - left - 12);
    const f = tickFormat(ax, model.xUnit);
    for (const t of ax.ticks) text(f(t), x(t), y1 + 17, { anchor: 'middle' });
    text(fit(model.xName, right - left, 11.5), (left + right) / 2, y1 + 34, { anchor: 'middle', full: model.xName });
    const g = svgEl('g');
    svg.append(g);
    const small = pts.length > 200 ? 3 : 4;
    for (const p of pts) { p.px = x(p.x); p.py = y(p.y); const d = dot(p.s, p.px, p.py, small); d.style.fillOpacity = '.85'; g.append(d); }
    svg.append(over);
    return {
      svg, model, count: pts.length,
      hit(px, py) {
        let best = -1;
        let d = 28 * 28;
        pts.forEach((p, i) => { const q = (p.px - px) ** 2 + (p.py - py) ** 2; if (q < d) { d = q; best = i; } });
        return best;
      },
      at(i) {
        const p = pts[i];
        return {
          x: p.px, y: p.py, title: model.series.length > 1 ? p.s.name : '',
          rows: [{ name: model.xName, value: fmtValue(p.x, model.xUnit) }, { name: model.yName || p.s.name, value: fmtValue(p.y, model.unit) }],
          mark: () => over.append(dot(p.s, p.px, p.py, 6)),
        };
      },
    };
  }

  // ---------- pie and donut ----------

  function pie() {
    const { slices, unit } = model;
    const pct = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 0 });
    const pct1 = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
    const share = (v) => (v < 0.01 || v > 0.99 ? pct1 : pct).format(v);
    const area = bottom - top;
    // The list of slices goes beside the pie, or below it on a narrow card.
    const wide = W >= 330;
    const rowH = 21;
    const listH = slices.length * rowH;
    const R = Math.max(24, Math.min((area - (wide ? 8 : listH + 14)) / 2, wide ? W * 0.24 : W / 2 - PADX));
    const px = wide ? PADX + R + 6 : W / 2;
    const py = wide ? top + area / 2 : top + R + 4;
    const inner = model.kind === 'donut' ? R * 0.6 : 0;
    const g = svgEl('g');
    svg.append(g);
    const pt = (a, r) => `${(px + Math.sin(a) * r).toFixed(2)} ${(py - Math.cos(a) * r).toFixed(2)}`;
    let a0 = 0;
    for (const s of slices) {
      const a1 = a0 + s.share * Math.PI * 2;
      s.a0 = a0;
      s.a1 = a1;
      const big = a1 - a0 > Math.PI ? 1 : 0;
      let d;
      if (s.share > 0.9999) {
        const ring = (r, dir) => `M${px} ${py - r}A${r} ${r} 0 1 ${dir} ${px} ${py + r}A${r} ${r} 0 1 ${dir} ${px} ${py - r}Z`;
        d = ring(R, 1) + (inner ? ring(inner, 0) : '');
      } else {
        d = inner
          ? `M${pt(a0, R)}A${R} ${R} 0 ${big} 1 ${pt(a1, R)}L${pt(a1, inner)}A${inner} ${inner} 0 ${big} 0 ${pt(a0, inner)}Z`
          : `M${px} ${py}L${pt(a0, R)}A${R} ${R} 0 ${big} 1 ${pt(a1, R)}Z`;
      }
      const p = svgEl('path', { d, 'stroke-linejoin': 'round' });
      p.style.cssText = `fill:${styleOf(s).fill};stroke:${css('card')};stroke-width:${slices.length > 1 ? 2 : 0}`;
      g.append(p);
      a0 = a1;
    }
    if (inner) {
      const t = fmtValue(model.total, unit);
      const size = Math.min(22, (inner * 1.5 * 16) / Math.max(1, textWidth(t, 16, 600)));
      if (size >= 11) text(t, px, py + size * 0.35, { size: +size.toFixed(1), weight: 600, anchor: 'middle', color: 'text' });
    }
    const lx = wide ? px + R + 24 : PADX;
    let ly = wide ? py - listH / 2 + rowH / 2 : py + R + 24;
    const lw = W - PADX - lx;
    const nums = slices.map((s) => share(s.share));
    const nw = Math.max(...nums.map((s) => textWidth(s, 12, 600)));
    slices.forEach((s, i) => {
      if (ly > bottom + 4) return;
      keyMark(s, lx - 3, ly);
      const label = fit(s.name, Math.min(lw - nw - 34, 260), 12.5);
      text(nums[i], lx + 22 + nw, ly + 4, { size: 12, weight: 600, anchor: 'end', color: 'text' });
      text(label, lx + 30 + nw, ly + 4, { size: 12.5, full: s.name });
      ly += rowH;
    });
    svg.append(over);
    return {
      svg, model, count: slices.length,
      hit(mx, my) {
        const r = Math.hypot(mx - px, my - py);
        if (r > R + 4 || r < inner - 4) return -1;
        const a = (Math.atan2(mx - px, py - my) + Math.PI * 2) % (Math.PI * 2);
        return slices.findIndex((s) => a >= s.a0 && a < s.a1);
      },
      at(i) {
        const s = slices[i];
        const mid = (s.a0 + s.a1) / 2;
        const r = (R + inner) / 2;
        return {
          x: px + Math.sin(mid) * r, y: py - Math.cos(mid) * r, title: s.name,
          rows: [{ color: styleOf(s).color, slot: s.slot, name: share(s.share), value: fmtValue(s.value, unit) }],
          mark() {
            const o = svgEl('path', { d: `M${pt(s.a0, R + 4)}A${R + 4} ${R + 4} 0 ${s.a1 - s.a0 > Math.PI ? 1 : 0} 1 ${pt(s.a1 - 0.0001, R + 4)}` });
            o.style.cssText = `fill:none;stroke:${styleOf(s).color};stroke-width:3`;
            over.append(o);
          },
        };
      },
    };
  }
}

/** One sentence about the chart for screen readers. */
function describe(m) {
  const kind = { bar: 'Bar chart', stacked: 'Stacked bar chart', line: 'Line chart', area: 'Area chart', pie: 'Pie chart', donut: 'Donut chart', scatter: 'Scatter chart' }[m.kind];
  if (m.error) return `${kind}: ${m.title}. ${m.error}`;
  if (m.slices) return `${kind}: ${m.title}. ${m.slices.map((s) => `${s.name} ${fmtValue(s.value, m.unit)}`).join(', ')}`;
  if (m.kind === 'scatter') return `${kind}: ${m.title}. ${m.series.reduce((n, s) => n + s.points.length, 0)} points.`;
  return `${kind}: ${m.title}. ${m.labels.length} ${m.labels.length === 1 ? 'category' : 'categories'}, ${m.series.map((s) => s.name).join(', ')}.`;
}

/** A chart as SVG text with fixed light colors, for exported files. */
export function chartSvg(it, { width = Math.max(320, Math.round(+it.w || 560)), height = Math.max(200, Math.round(+it.height || 320)) } = {}) {
  return new XMLSerializer().serializeToString(drawChart(it, { width, height, fixed: true }).svg);
}

export { isPie };
