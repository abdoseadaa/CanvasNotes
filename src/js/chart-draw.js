// Draws a chart model (chart-data.js) as SVG. chart-kit.js has the parts every
// chart shares, chart-paint-axes.js the types with an axis and
// chart-paint-shapes.js the rest.

import { buildModel, fmtValue, isPie } from './chart-data.js';
import { chartType } from './chart-types.js';
import { makeKit, seriesColor, textWidth } from './chart-kit.js';
import { AXES } from './chart-paint-axes.js';
import { SHAPES } from './chart-paint-shapes.js';

const PAINT = { ...AXES, ...SHAPES };
// These name their series beside the marks, or have none to name.
const NO_LEGEND = new Set(['slope', 'bump', 'spark', 'heat', 'calendar', 'tiles', 'numtrend', 'number', 'gauge', 'ring', 'progress', 'funnel', 'pyramid', 'sankey', 'butterfly', 'range']);

/**
 * Draws the chart at width × height px. Returns { svg, model, count, hit(x, y), at(i) }:
 * hit gives the index of the category, slice or point under a spot (or -1) and
 * at(i) says what to show for it: { x, y, title, rows: [{ color, slot, name, value }], mark() }.
 * `bare` leaves the text out, for small previews.
 */
export function drawChart(it, { width, height, fixed = false, bare = false, model = buildModel(it) }) {
  const W = Math.max(bare ? 60 : 120, Math.round(width));
  const H = Math.max(bare ? 40 : 100, Math.round(height));
  const run = () => {
    const K = makeKit(it, model, { W, H, fixed, bare });
    K.svg.setAttribute('aria-label', describe(model));
    K.top = 4;
    K.bottom = H - 4;
    if (!bare) {
      K.text(K.fit(model.title, W - K.PADX * 2, 14, 600), K.PADX, 26, { size: 14, weight: 600, color: 'text', full: model.title });
      K.top = 40;
      K.bottom = H - 12;
    }
    if (model.error) { complain(K); return [K, { svg: K.svg, model, count: 0, hit: () => -1, at: () => null }]; }
    const notes = [...(model.notes || [])];
    if (notes.length && !bare) {
      const all = notes.join(' · ');
      K.text(K.fit(all, W - K.PADX * 2, 11), K.PADX, H - 11, { size: 11, color: 'text-3', full: all });
      K.bottom -= 18;
    }
    if (model.series && !NO_LEGEND.has(model.kind)) K.legend(model.series, model.kind === 'combo' ? model.series.length - 1 : Infinity);
    if (!model.slices && !bare) K.top += 8;
    return [K, PAINT[model.kind](K)];
  };
  let [K, out] = run();
  if (K.asked.length && !bare) { // the drawing had something to add under the chart, which takes room
    model = { ...model, notes: [...(model.notes || []), ...K.asked] };
    [K, out] = run();
  }
  return out;
}

/** What's wrong, in the middle of the card. */
function complain(K) {
  const lines = [''];
  for (const w of K.model.error.split(' ')) {
    const next = `${lines[lines.length - 1]} ${w}`.trim();
    if (textWidth(next, 13) > K.W - 48 && lines[lines.length - 1]) lines.push(w); else lines[lines.length - 1] = next;
  }
  const y = Math.max(K.top + 14, K.H / 2 - (lines.length - 1) * 9);
  lines.forEach((l, i) => K.text(l, K.W / 2, y + i * 19, { size: 13, anchor: 'middle' }));
}

/** One sentence about the chart for screen readers. */
function describe(m) {
  const kind = `${chartType(m.kind).label} chart`;
  if (m.error) return `${kind}: ${m.title}. ${m.error}`;
  if (m.slices) return `${kind}: ${m.title}. ${m.slices.map((s) => `${s.name} ${fmtValue(s.value, m.unit)}`).join(', ')}`;
  if (m.value != null) return `${kind}: ${m.title}. ${fmtValue(m.value, m.unit)}`;
  if (m.bins) return `${kind}: ${m.title}. ${m.total} values.`;
  if (m.spans) return `${kind}: ${m.title}. ${m.spans.map((s) => s.name).join(', ')}`;
  if (m.series.some((s) => s.points)) return `${kind}: ${m.title}. ${m.series.reduce((n, s) => n + s.points.length, 0)} points.`;
  return `${kind}: ${m.title}. ${m.labels.length} ${m.labels.length === 1 ? 'category' : 'categories'}, ${(m.rows || m.series).map((s) => s.name).join(', ')}.`;
}

/** A chart as SVG text with fixed light colors, for exported files. */
export function chartSvg(it, { width = Math.max(320, Math.round(+it.w || 560)), height = Math.max(200, Math.round(+it.height || 320)) } = {}) {
  return new XMLSerializer().serializeToString(drawChart(it, { width, height, fixed: true }).svg);
}

export { isPie, seriesColor };
