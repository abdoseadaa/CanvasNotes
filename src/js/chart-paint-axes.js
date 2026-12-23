// Chart types with an axis: columns, bars, lines, areas and points. Each painter
// gets a kit (chart-kit.js) and returns K.finish(spots).

import { barPath, rowPath, linePath, spread, DASHES } from './chart-kit.js';
import { niceTicks, tickFormat, fmtValue, labelFormat, quantile, dayText } from './chart-data.js';

const SHARE = { pre: '', post: '%' };
const total = (s) => s.reduce((a, b) => a + (b || 0), 0);
const pct = (v) => `${new Intl.NumberFormat(undefined, { maximumFractionDigits: v < 1 && v > 0 ? 1 : 0 }).format(v)}%`;

/**
 * Where each value starts and ends: side by side from zero, on top of each other, or as shares of 100.
 * Positives go up from zero, negatives down.
 */
function spansOf({ series, labels, stacks, full }) {
  const spans = series.map(() => []);
  let lo = Infinity;
  let hi = -Infinity;
  labels.forEach((_, i) => {
    let up = 0;
    let down = 0;
    const all = full ? total(series.map((s) => s.values[i])) || 1 : 1;
    series.forEach((s, k) => {
      const v = s.values[i];
      if (stacks) {
        const q = full ? ((v || 0) / all) * 100 : v || 0;
        const from = q < 0 ? down : up;
        if (q < 0) down += q; else up += q;
        spans[k][i] = [from, from + q];
        lo = Math.min(lo, down); hi = Math.max(hi, up);
      } else if (v != null) { spans[k][i] = [0, v]; lo = Math.min(lo, v); hi = Math.max(hi, v); }
    });
  });
  if (full) { lo = 0; hi = 100; }
  return { spans, lo, hi };
}

/** What the tip says about label i: every series, and the total of a stack. */
function tipRows(K, i, series = K.model.series) {
  const { model } = K;
  const all = total(series.map((s) => s.values[i]));
  const rows = series.map((s) => K.row(s, s.values[i] != null && model.full && all ? `${K.fmt(s.values[i])} (${pct((s.values[i] / all) * 100)})` : K.fmt(s.values[i])));
  if (model.stacks && series.length > 1) { rows.reverse(); rows.push({ name: 'Total', value: K.fmt(all) }); }
  return rows;
}

// ---------- columns ----------

function columns(K) {
  const { model, el } = K;
  const { stacks, kind } = model;
  const line = kind === 'combo' ? model.series[model.series.length - 1] : null;
  const bars = line ? model.series.slice(0, -1) : model.series;
  const { spans, lo, hi } = spansOf(model);
  const f = K.columns(Math.min(0, lo, model.goal ?? 0), Math.max(0, hi, model.goal ?? 0), { unit: model.full ? SHARE : model.unit });
  const { band, cx, y, zero, n } = f;
  K.svg.append(K.over);
  const m = stacks ? 1 : bars.length;
  const gap = m > 1 && band > m * 5 ? 2 : 0;
  const bw = Math.max(1, Math.min(stacks || m === 1 ? 32 : 24, (band * 0.76 - gap * (m - 1)) / m));
  const wide = bw * m + gap * (m - 1);
  bars.forEach((s, k) => {
    const fill = K.styleOf(s).fill;
    s.values.forEach((v, i) => {
      if (v == null || (v === 0 && stacks)) return;
      const x = cx(i) - wide / 2 + (stacks ? 0 : k * (bw + gap));
      if (kind === 'lollipop') {
        el('line', { x1: cx(i), x2: cx(i), y1: zero, y2: y(v) }, { stroke: K.styleOf(s).color, 'stroke-width': 2 });
        el('circle', { cx: cx(i), cy: y(v), r: Math.max(3, Math.min(6, band * 0.3)) }, { fill: K.styleOf(s).color });
      } else if (stacks) {
        const [a, b] = spans[k][i];
        const ya = y(Math.max(a, b));
        const yb = y(Math.min(a, b));
        // The outermost piece has the rounded end; pieces are 2px apart.
        const last = !bars.some((o, j) => j > k && o.values[i] && (o.values[i] < 0) === (v < 0));
        const h = yb - ya;
        const inset = h > 4 && Math.min(Math.abs(a), Math.abs(b)) > 0 ? 2 : 0;
        if (last) el('path', { d: v > 0 ? barPath(x, yb - inset, ya, bw) : barPath(x, ya + inset, yb, bw) }, { fill });
        else el('rect', { x, y: v > 0 ? ya : ya + inset, width: bw, height: Math.max(0.5, h - inset) }, { fill });
      } else if (v === 0) el('rect', { x, y: zero - 1, width: bw, height: 1 }, { fill });
      else el('path', { d: barPath(x, zero, Math.abs(y(v) - zero) < 1 ? zero + (v < 0 ? 1 : -1) : y(v), bw) }, { fill });
    });
  });
  if (line) {
    const k = model.series.length - 1;
    const st = K.styleOf(line);
    for (const run of runs(line.values)) el('path', { d: linePath(run.map((i) => [cx(i), y(spans[k][i][1])])) }, { fill: 'none', stroke: K.css('card'), 'stroke-width': 5, 'stroke-linejoin': 'round' });
    for (const run of runs(line.values)) el('path', { d: linePath(run.map((i) => [cx(i), y(spans[k][i][1])])) }, { fill: 'none', stroke: st.color, 'stroke-width': 2, 'stroke-linejoin': 'round' });
    if (n <= 24) line.values.forEach((v, i) => { if (v != null) K.dot(line, cx(i), y(v), 4, K.svg); });
  }
  // One short series: write each value on its bar.
  if (bars.length === 1 && !stacks && !line && n <= 14) {
    const vals = bars[0].values.map((v) => (v == null ? '' : K.fmt(v)));
    if (Math.max(...vals.map((s) => K.tw(s, 11.5, 600))) < band - 4) {
      const lift = kind === 'lollipop' ? 11 : 5;
      bars[0].values.forEach((v, i) => { if (v != null) K.text(vals[i], cx(i), v < 0 ? y(v) + lift + 9 : y(v) - lift, { anchor: 'middle', weight: 600, color: 'text', halo: true }); });
    }
  }
  K.goalLine(f);
  return bandSpots(K, f, (i) => ({ rows: tipRows(K, i), top: Math.max(...model.series.map((s, k) => (spans[k][i] ? Math.max(...spans[k][i]) : -Infinity))) }));
}

/** One spot for each label, as wide as its share of the axis. */
function bandSpots(K, f, tell) {
  return K.finish(Array.from({ length: f.n }, (_, i) => {
    const t = tell(i);
    const v = Number.isFinite(t.top) ? Math.max(f.ax.lo, Math.min(f.ax.hi, t.top)) : f.ax.lo;
    return {
      x: f.cx(i), y: f.y(v), title: t.title ?? f.long(K.model.labels[i]), rows: t.rows, mark: t.mark,
      box: [f.cx(i) - f.band / 2, f.y0 - 6, f.band, f.y1 - f.y0 + 6], test: (px, py) => px >= f.cx(i) - f.band / 2 && px < f.cx(i) + f.band / 2 && py >= f.y0 - 10 && py <= K.bottom,
    };
  }));
}

/** Index runs without missing values, so a gap in the data is a gap in the line. */
function runs(values) {
  const out = [];
  let cur = null;
  values.forEach((v, i) => { if (v == null) cur = null; else { if (!cur) out.push(cur = []); cur.push(i); } });
  return out;
}

function pareto(K) {
  const { model, el } = K;
  const [s] = model.series;
  const f = K.columns(0, 100, { unit: SHARE });
  K.svg.append(K.over);
  const bw = Math.max(1, Math.min(32, f.band * 0.76));
  model.shares.forEach((q, i) => { if (q.share > 0) el('path', { d: barPath(f.cx(i) - bw / 2, f.zero, f.y(q.share * 100), bw) }, { fill: K.styleOf(s).fill }); });
  const run = { key: 'run', name: 'Running share', slot: 1 };
  const color = K.styleOf(run).color;
  el('path', { d: linePath(model.shares.map((q, i) => [f.cx(i), f.y(q.upTo * 100)])) }, { fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round' });
  if (f.n <= 24) model.shares.forEach((q, i) => K.dot(run, f.cx(i), f.y(q.upTo * 100), 4, K.svg));
  return bandSpots(K, f, (i) => ({
    top: model.shares[i].upTo * 100,
    rows: [K.row(s, `${K.fmt(s.values[i])} (${pct(model.shares[i].share * 100)})`), K.row(run, pct(model.shares[i].upTo * 100))],
  }));
}

function waterfall(K) {
  const { model, el } = K;
  const [up, down, sum] = model.series;
  const vals = model.steps.flatMap((s) => [s.from, s.to]);
  const f = K.columns(Math.min(0, ...vals), Math.max(0, ...vals));
  K.svg.append(K.over);
  const bw = Math.max(2, Math.min(48, f.band * 0.7));
  model.steps.forEach((s, i) => {
    const st = K.styleOf(s.total ? sum : s.v < 0 ? down : up);
    const a = f.y(s.from);
    const b = f.y(s.to);
    if (i) K.line(f.cx(i - 1) + bw / 2, Math.round(f.y(model.steps[i - 1].to)), f.cx(i) - bw / 2, Math.round(f.y(model.steps[i - 1].to)), 'border-strong');
    if (Math.abs(a - b) < 1) el('rect', { x: f.cx(i) - bw / 2, y: a - 0.5, width: bw, height: 1 }, { fill: st.fill });
    else el('path', { d: barPath(f.cx(i) - bw / 2, a, b, bw) }, { fill: st.fill });
    const t = (s.v > 0 && !s.total ? '+' : '') + K.fmt(s.v);
    if (f.n <= 14 && K.tw(t, 11.5, 600) < f.band - 2) K.text(t, f.cx(i), Math.min(a, b) - 5, { anchor: 'middle', weight: 600, color: 'text', halo: true });
  });
  return bandSpots(K, f, (i) => {
    const s = model.steps[i];
    return { top: Math.max(s.from, s.to), rows: s.total ? [K.row(sum, K.fmt(s.v))] : [K.row(s.v < 0 ? down : up, K.fmt(s.v)), { name: 'So far', value: K.fmt(s.to) }] };
  });
}

function candle(K) {
  const { model, el } = K;
  const [open, high, low, close] = model.rows;
  const [up, down] = model.series;
  const all = model.rows.flatMap((s) => s.values).filter((v) => v != null);
  const f = K.columns(Math.min(...all), Math.max(...all));
  K.svg.append(K.over);
  const bw = Math.max(2, Math.min(20, f.band * 0.6));
  for (let i = 0; i < f.n; i++) {
    const [o, h, l, c] = [open, high, low, close].map((s) => s.values[i]);
    if (o == null || c == null) continue;
    const st = K.styleOf(c >= o ? up : down);
    if (h != null && l != null) el('line', { x1: f.cx(i), x2: f.cx(i), y1: f.y(h), y2: f.y(l) }, { stroke: st.color, 'stroke-width': 1.5 });
    el('rect', { x: f.cx(i) - bw / 2, y: f.y(Math.max(o, c)), width: bw, height: Math.max(1.5, Math.abs(f.y(o) - f.y(c))), rx: 2 }, { fill: st.fill });
  }
  return bandSpots(K, f, (i) => ({ top: high.values[i] ?? -Infinity, rows: model.rows.map((s, j) => ({ name: K.type.roles[j], value: K.fmt(s.values[i]) })) }));
}

// ---------- lines and areas ----------

function lines(K) {
  const { model, el } = K;
  const { kind, series, stacks } = model;
  const area = ['area', 'fullarea', 'stream'].includes(kind);
  const how = kind === 'smooth' || kind === 'stream' ? 'smooth' : kind === 'step' ? 'step' : '';
  let { spans, lo, hi } = spansOf(model);
  if (kind === 'stream') { // around the middle instead of up from zero
    model.labels.forEach((_, i) => { const half = total(series.map((s) => s.values[i])) / 2; series.forEach((s, k) => { spans[k][i] = spans[k][i].map((v) => v - half); }); });
    hi = Math.max(...spans.flat(2));
    lo = -hi;
  }
  // Areas start at zero. A line may start higher when its values are close together.
  if (model.goal != null) { lo = Math.min(lo, model.goal); hi = Math.max(hi, model.goal); }
  if (kind !== 'stream' && (area || lo < 0 || lo < hi * 0.6)) { lo = Math.min(0, lo); hi = Math.max(0, hi); }
  const f = kind === 'stream' ? streamFrame(K, lo, hi) : K.columns(lo, hi, { unit: model.full ? SHARE : model.unit });
  const { cx, y, n } = f;
  K.svg.append(K.over);
  const at = (k, i, end = 1) => [cx(i), y(spans[k][i][end])];
  const cuts = (s) => (stacks ? [s.values.map((_, i) => i)] : runs(s.values));
  if (area) {
    series.forEach((s, k) => {
      for (const run of cuts(s)) {
        const base = run.slice().reverse().map((i) => (stacks ? at(k, i, 0) : [cx(i), y(0)]));
        el('path', { d: `${linePath(run.map((i) => at(k, i)), how)}${linePath(base, how).replace('M', 'L')}Z` }, { fill: K.styleOf(s).fill, 'fill-opacity': kind === 'stream' ? 0.8 : stacks ? 0.42 : 0.16 });
      }
    });
  }
  series.forEach((s, k) => {
    const g = el('g', {});
    const color = kind === 'stream' ? K.css('card') : K.styleOf(s).color;
    for (const run of cuts(s)) {
      el('path', { d: linePath(run.map((i) => at(k, i)), how), 'stroke-dasharray': area ? '' : DASHES[s.slot % 8] },
        { fill: 'none', stroke: color, 'stroke-width': kind === 'stream' ? 1.5 : 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, g);
      // Markers on short lines; on long ones only a few, plus single points between gaps.
      const step = n <= 24 ? 1 : Math.ceil(n / 12);
      if (!area || run.length === 1) run.forEach((i, j) => { if (run.length === 1 || (!K.bare && (i % step === 0 || j === run.length - 1))) K.dot(s, ...at(k, i), 4, g); });
    }
  });
  K.goalLine(f);
  return bandSpots(K, f, (i) => ({
    rows: tipRows(K, i), top: Math.max(...series.map((s, k) => (s.values[i] == null || !spans[k][i] ? -Infinity : spans[k][i][1]))),
    mark(over) {
      el('line', { x1: cx(i), y1: f.y0, x2: cx(i), y2: f.y1 }, { stroke: K.css('border-strong'), 'stroke-width': 1 }, over);
      if (kind === 'stream') return;
      const dots = el('g', { class: 'ch-over' });
      series.forEach((s, k) => { if (s.values[i] != null) K.dot(s, ...at(k, i), 5, dots); });
    },
  }));
}

/** A stream has no value axis: only its labels. */
function streamFrame(K, lo, hi) {
  const { model } = K;
  const n = model.labels.length;
  const names = model.labels.map(labelFormat(model.labels));
  const y1 = K.bottom - (K.bare ? 2 : 20);
  const left = K.PADX;
  const right = K.W - K.PADX;
  const band = (right - left) / n;
  const cx = (i) => (n < 2 ? (left + right) / 2 : left + 4 + ((right - left - 8) * i) / (n - 1));
  const every = Math.max(1, Math.ceil((Math.max(...names.map((s) => K.tw(s, 11.5))) + 10) / band));
  names.forEach((s, i) => { if (i % every === 0) K.text(s, Math.max(left, Math.min(right, cx(i))), y1 + 16, { anchor: i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle' }); });
  const y = (v) => y1 - ((v - lo) / (hi - lo || 1)) * (y1 - K.top);
  return { n, y, ax: { lo, hi }, left, right, band, cx, y0: K.top, y1, long: labelFormat(model.labels, true), zero: y(0) };
}

function bandArea(K) {
  const { model, el } = K;
  const [a, b] = model.series;
  const all = model.series.flatMap((s) => s.values).filter((v) => v != null);
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  if (lo > 0 && lo < hi * 0.6) lo = 0;
  if (hi < 0) hi = 0;
  const f = K.columns(lo, hi);
  K.svg.append(K.over);
  for (const run of runs(a.values.map((v, i) => (v == null || b.values[i] == null ? null : 1)))) {
    const top = run.map((i) => [f.cx(i), f.y(b.values[i])]);
    const low = run.map((i) => [f.cx(i), f.y(a.values[i])]);
    el('path', { d: `${linePath(top, 'smooth')}${linePath([...low].reverse(), 'smooth').replace('M', 'L')}Z` }, { fill: K.shade(100), 'fill-opacity': 0.16 });
    for (const [s, p] of [[b, top], [a, low]]) {
      el('path', { d: linePath(p, 'smooth') }, { fill: 'none', stroke: K.styleOf(s).color, 'stroke-width': 2, 'stroke-linejoin': 'round' });
      if (f.n <= 24 && !K.bare) p.forEach(([x, y]) => K.dot(s, x, y, 4, K.svg));
    }
  }
  return bandSpots(K, f, (i) => ({ top: b.values[i] ?? -Infinity, rows: [K.row(b, K.fmt(b.values[i])), K.row(a, K.fmt(a.values[i]))] }));
}

/** Lines between two moments, or places in a ranking, named at their ends. */
function slope(K) {
  const { model, el } = K;
  const { series, labels } = model;
  const rank = model.kind === 'bump';
  const val = (s, i) => (rank ? s.ranks[i] : s.values[i]);
  const all = series.flatMap((s) => labels.map((_, i) => val(s, i))).filter((v) => v != null);
  const n = labels.length;
  const names = series.map((s) => K.fit(s.name, K.W * 0.26, 12));
  const nums = rank ? [] : series.map((s) => [K.fmt(s.values[0]), K.fmt(s.values[1])]);
  const leftW = rank ? 12 : Math.max(0, ...nums.map((v) => K.tw(v[0], 12, 600))) + 12;
  const rightW = Math.max(0, ...names.map((s, i) => K.tw(s, 12) + (rank ? 0 : K.tw(nums[i][1], 12, 600) + 6))) + 14;
  const x0 = K.PADX + (K.bare ? 4 : leftW);
  const x1 = K.W - K.PADX - (K.bare ? 4 : rightW);
  const y0 = K.top + (K.bare ? 6 : 26);
  const y1 = K.bottom - 10;
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const x = (i) => x0 + ((x1 - x0) * i) / (n - 1);
  const y = (v) => (hi === lo ? (y0 + y1) / 2 : rank ? y0 + ((v - lo) / (hi - lo)) * (y1 - y0) : y1 - ((v - lo) / (hi - lo)) * (y1 - y0));
  const show = labelFormat(labels);
  const every = Math.max(1, Math.ceil((Math.max(...labels.map((l) => K.tw(show(l), 11.5))) + 10) / ((x1 - x0) / Math.max(1, n - 1))));
  labels.forEach((l, i) => {
    K.line(Math.round(x(i)), y0 - 8, Math.round(x(i)), y1 + 4);
    if (i % every === 0 || i === n - 1) K.text(show(l), x(i), K.top + 9, { anchor: 'middle' });
  });
  K.svg.append(K.over);
  series.forEach((s) => {
    const p = labels.map((_, i) => [i, val(s, i)]).filter(([, v]) => v != null).map(([i, v]) => [x(i), y(v)]);
    el('path', { d: linePath(p, rank ? 'smooth' : '') , 'stroke-dasharray': rank ? '' : DASHES[s.slot % 8] }, { fill: 'none', stroke: K.styleOf(s).color, 'stroke-width': rank ? 3 : 2, 'stroke-linecap': 'round' });
    p.forEach(([a, b]) => K.dot(s, a, b, rank && n <= 16 && !K.bare ? 5 : 4, K.svg));
  });
  const ends = series.map((s) => val(s, n - 1));
  const place = spread(ends.map((v) => (v == null ? y1 : y(v))), 15, y0, y1 + 4);
  series.forEach((s, i) => {
    if (ends[i] == null) return;
    const t = K.text(rank ? '' : `${nums[i][1]} `, x1 + 11, place[i] + 4, { size: 12, weight: 600, color: 'text' });
    K.text(names[i], x1 + 11 + (t && !rank ? K.tw(nums[i][1], 12, 600) + 6 : 0), place[i] + 4, { size: 12, full: s.name });
  });
  if (!rank) {
    const starts = spread(series.map((s) => (s.values[0] == null ? y1 : y(s.values[0]))), 15, y0, y1 + 4);
    series.forEach((s, i) => { if (s.values[0] != null) K.text(nums[i][0], x0 - 11, starts[i] + 4, { size: 12, weight: 600, color: 'text', anchor: 'end' }); });
  }
  const spots = series.flatMap((s) => labels.map((l, i) => (val(s, i) == null ? null : {
    x: x(i), y: y(val(s, i)), title: labelFormat(labels, true)(l), rows: [K.row(s, rank ? `No. ${s.ranks[i]} (${K.fmt(s.values[i])})` : K.fmt(s.values[i]))], mark: (over) => K.dot(s, x(i), y(val(s, i)), 6, over),
  })).filter(Boolean));
  return K.finish(spots, { near: 30 });
}

/** A small chart for each series, all on the same scale. */
function spark(K) {
  const { model, el } = K;
  const { series, labels } = model;
  const n = series.length;
  const w = K.W - K.PADX * 2;
  const h = K.bottom - K.top;
  const cols = K.bare ? 2 : Math.max(1, Math.min(n, Math.round(Math.sqrt((n * w) / (h * 2.4)))));
  const rows = Math.ceil(n / cols);
  const gx = K.bare ? 6 : 20;
  const gy = K.bare ? 5 : 12;
  const cw = (w - gx * (cols - 1)) / cols;
  const ch = (h - gy * (rows - 1)) / rows;
  const all = series.flatMap((s) => s.values).filter((v) => v != null);
  const lo = Math.min(0, ...all);
  const hi = Math.max(0, ...all) || 1;
  const spots = [];
  const long = labelFormat(labels, true);
  series.forEach((s, k) => {
    const x0 = K.PADX + (k % cols) * (cw + gx);
    const y0 = K.top + Math.floor(k / cols) * (ch + gy);
    const head = K.bare ? 0 : 18;
    const x = (i) => x0 + 3 + ((cw - 6) * i) / Math.max(1, labels.length - 1);
    const y = (v) => y0 + ch - 3 - ((v - lo) / (hi - lo)) * (ch - head - 6);
    const last = [...s.values].reverse().find((v) => v != null);
    const val = K.fmt(last);
    K.text(K.fit(s.name, cw - K.tw(val, 12, 600) - 10, 12), x0, y0 + 10, { size: 12, full: s.name });
    K.text(val, x0 + cw, y0 + 10, { size: 12, weight: 600, color: 'text', anchor: 'end' });
    K.line(x0, Math.round(y(0)), x0 + cw, Math.round(y(0)), 'border-strong');
    for (const run of runs(s.values)) {
      const p = run.map((i) => [x(i), y(s.values[i])]);
      el('path', { d: `${linePath(p)}L${p[p.length - 1][0].toFixed(1)} ${y(0).toFixed(1)}L${p[0][0].toFixed(1)} ${y(0).toFixed(1)}Z` }, { fill: K.shade(100), 'fill-opacity': 0.14 });
      el('path', { d: linePath(p) }, { fill: 'none', stroke: K.shade(100), 'stroke-width': 2, 'stroke-linejoin': 'round' });
    }
    s.values.forEach((v, i) => {
      if (v == null) return;
      spots.push({ x: x(i), y: y(v), title: s.name, rows: [{ name: long(labels[i]), value: K.fmt(v) }], mark: (over) => el('circle', { cx: x(i), cy: y(v), r: 4 }, { fill: K.shade(100), stroke: K.css('card'), 'stroke-width': 1.5 }, over) });
    });
  });
  return K.finish(spots, { near: 40 });
}

// ---------- bars lying down ----------

/** A spot for each row across the whole chart. */
const rowSpots = (K, f, tell) => K.finish(Array.from({ length: f.n }, (_, i) => {
  const t = tell(i);
  return { x: t.x, y: f.cy(i), title: t.title ?? f.long(K.model.labels[i]), rows: t.rows, box: [K.PADX, f.cy(i) - f.rowH / 2, K.W - K.PADX * 2, f.rowH] };
}));

function bars(K) {
  const { model, el } = K;
  const { series, stacks, goal } = model;
  const { spans, lo, hi } = spansOf(model);
  const m = stacks ? 1 : series.length;
  const texts = m === 1 && !stacks ? series[0].values.map((v) => (v == null ? '' : K.fmt(v))) : [];
  const ends = texts.length ? Math.max(...texts.map((s) => K.tw(s, 11.5, 600))) + 8 : 0;
  if (goal != null && !K.bare) K.top += 8;
  const f = K.rows(Math.min(0, lo, goal ?? 0), Math.max(0, hi, goal ?? 0), { unit: model.full ? SHARE : model.unit, ends: lo < 0 ? 0 : ends, min: Math.max(15, m * 6 + 6) });
  K.svg.insertBefore(K.over, null);
  const gap = m > 1 && f.rowH > m * 6 ? 2 : 0;
  const bh = Math.max(1, Math.min(stacks || m === 1 ? 26 : 18, (f.rowH * 0.74 - gap * (m - 1)) / m));
  const tall = bh * m + gap * (m - 1);
  series.forEach((s, k) => {
    const fill = K.styleOf(s).fill;
    s.values.slice(0, f.n).forEach((v, i) => {
      if (v == null || (v === 0 && stacks)) return;
      const y = f.cy(i) - tall / 2 + (stacks ? 0 : k * (bh + gap));
      if (stacks) {
        const [a, b] = spans[k][i];
        const last = !series.some((o, j) => j > k && o.values[i] && (o.values[i] < 0) === (v < 0));
        const dir = v < 0 ? -1 : 1;
        const inset = Math.abs(f.x(b) - f.x(a)) > 4 && Math.abs(a) > 0 ? 2 * dir : 0;
        if (last) el('path', { d: rowPath(y, f.x(a) + inset, f.x(b), bh) }, { fill });
        else el('rect', { x: Math.min(f.x(a) + inset, f.x(b)), y, width: Math.max(0.5, Math.abs(f.x(b) - f.x(a) - inset)), height: bh }, { fill });
      } else el('path', { d: rowPath(y, f.zero, Math.abs(f.x(v) - f.zero) < 1 ? f.zero + (v < 0 ? -1 : 1) : f.x(v), bh) }, { fill });
      if (texts.length) K.text(texts[i], v < 0 && lo < 0 ? f.zero + 6 : f.x(v) + 6, f.cy(i) + 4, { weight: 600, color: 'text', halo: true });
    });
  });
  K.goalLine(f, true);
  return rowSpots(K, f, (i) => ({ rows: tipRows(K, i), x: f.x(Math.min(f.ax.hi, Math.max(0, ...series.map((s, k) => (spans[k][i] ? spans[k][i][1] : 0))))) }));
}

function dots(K) {
  const { model, el } = K;
  const { series } = model;
  const pair = model.kind === 'dumbbell';
  const all = series.flatMap((s) => s.values).filter((v) => v != null);
  let lo = Math.min(...all);
  const hi = Math.max(...all);
  if (lo > 0 && lo < hi * 0.4) lo = 0;
  const f = K.rows(lo, hi, { min: 18 });
  for (let i = 0; i < f.n; i++) {
    const v = series.map((s) => s.values[i]).filter((q) => q != null);
    if (!v.length) continue;
    if (!pair) K.line(f.left, Math.round(f.cy(i)), f.right, Math.round(f.cy(i)));
    if (v.length > 1) el('line', { x1: f.x(Math.min(...v)), x2: f.x(Math.max(...v)), y1: f.cy(i), y2: f.cy(i) }, { stroke: K.css('border-strong'), 'stroke-width': pair ? 4 : 2, 'stroke-linecap': 'round' });
    series.forEach((s) => { if (s.values[i] != null) K.dot(s, f.x(s.values[i]), f.cy(i), Math.min(6, f.rowH * 0.3), K.svg); });
  }
  return rowSpots(K, f, (i) => {
    const rows = tipRows(K, i);
    const [a, b] = series.map((s) => s.values[i]);
    if (pair && a != null && b != null) rows.push({ name: 'Difference', value: `${b > a ? '+' : ''}${K.fmt(+(b - a).toPrecision(12))}` });
    return { rows, x: f.x(Math.max(lo, ...series.map((s) => s.values[i] ?? -Infinity))) };
  });
}

function rangeBars(K) {
  const { model, el } = K;
  const [a, b] = model.series;
  const all = [...a.values, ...b.values].filter((v) => v != null);
  let lo = Math.min(...all);
  const hi = Math.max(...all);
  if (lo > 0 && lo < hi * 0.4) lo = 0;
  const f = K.rows(lo, hi, { min: 18 });
  const bh = Math.max(4, Math.min(20, f.rowH * 0.5));
  for (let i = 0; i < f.n; i++) {
    const v = [a.values[i], b.values[i]].filter((q) => q != null);
    if (!v.length) continue;
    const x0 = f.x(Math.min(...v));
    const x1 = f.x(Math.max(...v));
    el('rect', { x: x0, y: f.cy(i) - bh / 2, width: Math.max(2, x1 - x0), height: bh, rx: bh / 2 }, { fill: K.shade(100) });
    const t = v.map(K.fmt);
    if (t.length === 2 && x1 - x0 > K.tw(t[0], 11, 600) + K.tw(t[1], 11, 600) + 24 && bh >= 15) {
      K.text(t[0], x0 + 8, f.cy(i) + 4, { size: 11, weight: 600, color: 'card' });
      K.text(t[1], x1 - 8, f.cy(i) + 4, { size: 11, weight: 600, color: 'card', anchor: 'end' });
    }
  }
  return rowSpots(K, f, (i) => ({ rows: [{ name: b.name, value: K.fmt(b.values[i]) }, { name: a.name, value: K.fmt(a.values[i]) }], x: f.x(Math.max(lo, a.values[i] ?? lo, b.values[i] ?? lo)) }));
}

function diverge(K) {
  const { model, el } = K;
  const v = model.rows[0].values;
  const [up, down] = model.series;
  const top = Math.max(...v.map((q) => Math.abs(q || 0))) || 1;
  const wide = Math.max(...v.map((q) => K.tw(K.fmt(q), 11.5, 600))) + 12;
  // Room for the numbers beyond the longest bars.
  const pad = K.bare ? 1 : 1 / Math.max(0.4, 1 - (2 * wide) / (K.W * 0.62));
  const lo = Math.min(...v, 0);
  const hi = Math.max(...v, 0);
  const f = K.rows(lo < 0 ? lo * pad : 0, hi > 0 ? Math.max(hi * pad, top * 0.1) : 0, { min: 16 });
  const bh = Math.max(2, Math.min(24, f.rowH * 0.66));
  v.slice(0, f.n).forEach((q, i) => {
    if (q == null) return;
    el('path', { d: rowPath(f.cy(i) - bh / 2, f.zero, Math.abs(f.x(q) - f.zero) < 1 ? f.zero + (q < 0 ? -1 : 1) : f.x(q), bh) }, { fill: K.styleOf(q < 0 ? down : up).fill });
    K.text(`${q > 0 ? '+' : ''}${K.fmt(q)}`, f.x(q) + (q < 0 ? -6 : 6), f.cy(i) + 4, { weight: 600, color: 'text', anchor: q < 0 ? 'end' : 'start', halo: true });
  });
  return rowSpots(K, f, (i) => ({ x: f.x(v[i] || 0), rows: [K.row((v[i] || 0) < 0 ? down : up, K.fmt(v[i]), model.rows[0].name)] }));
}

function bullet(K) {
  const { model, el } = K;
  const [now, goal] = model.series;
  const hi = Math.max(0, ...now.values, ...goal.values);
  const lo = Math.min(0, ...now.values, ...goal.values);
  const f = K.rows(lo, hi, { min: 18 });
  const bh = Math.max(4, Math.min(18, f.rowH * 0.46));
  for (let i = 0; i < f.n; i++) {
    const [v, t] = [now.values[i], goal.values[i]];
    if (t != null) el('rect', { x: Math.min(f.zero, f.x(t)), y: f.cy(i) - bh * 0.85, width: Math.max(1, Math.abs(f.x(t) - f.zero)), height: bh * 1.7, rx: 3 }, { fill: K.css('text'), 'fill-opacity': 0.07 });
    if (v != null) el('path', { d: rowPath(f.cy(i) - bh / 2, f.zero, f.x(v), bh) }, { fill: K.styleOf(now).fill });
    if (t != null) el('rect', { x: f.x(t) - 1.5, y: f.cy(i) - bh * 0.85, width: 3, height: bh * 1.7, rx: 1.5 }, { fill: K.styleOf(goal).color });
  }
  return rowSpots(K, f, (i) => {
    const [v, t] = [now.values[i], goal.values[i]];
    return { x: f.x(Math.max(v ?? 0, t ?? 0)), rows: [K.row(now, K.fmt(v)), K.row(goal, K.fmt(t)), ...(v != null && t > 0 ? [{ name: 'Reached', value: pct((v / t) * 100) }] : [])] };
  });
}

function butterfly(K) {
  const { model, el } = K;
  const [a, b] = model.series;
  const y1 = K.bottom - (K.bare ? 2 : 4);
  const y0 = K.top + (K.bare ? 0 : 12);
  const n = K.fitRows(model.labels.length, y1 - y0, 16);
  const names = model.labels.slice(0, n).map(labelFormat(model.labels));
  const mid = K.bare ? 4 : Math.min(K.W * 0.3, Math.max(...names.map((s) => K.tw(s, 12))) + 20);
  const texts = [a, b].map((s) => s.values.map((v) => (v == null ? '' : K.fmt(v))));
  const ends = K.bare ? 0 : Math.max(...texts.flat().map((s) => K.tw(s, 11.5, 600))) + 8;
  const c = K.W / 2;
  const len = c - mid / 2 - K.PADX - ends;
  const top = Math.max(...a.values, ...b.values) || 1;
  const rowH = (y1 - y0) / n;
  const bh = Math.max(2, Math.min(26, rowH * 0.74));
  K.text(K.fit(a.name, len, 12, 600), c - mid / 2, K.top + 2, { size: 12, weight: 600, anchor: 'end', full: a.name });
  K.text(K.fit(b.name, len, 12, 600), c + mid / 2, K.top + 2, { size: 12, weight: 600, full: b.name });
  const spots = names.map((nm, i) => {
    const cy = y0 + rowH * (i + 0.5);
    [[a, -1], [b, 1]].forEach(([s, dir], k) => {
      const v = s.values[i];
      if (v == null) return;
      const from = c + (dir * mid) / 2;
      const to = from + dir * Math.max(1, (v / top) * len);
      el('path', { d: rowPath(cy - bh / 2, from, to, bh) }, { fill: K.styleOf(s).fill });
      K.text(texts[k][i], to + dir * 6, cy + 4, { weight: 600, color: 'text', anchor: dir < 0 ? 'end' : 'start' });
    });
    K.text(K.fit(nm, mid - 12, 12), c, cy + 4, { size: 12, anchor: 'middle', full: model.labels[i] });
    return { x: c + mid / 2, y: cy, title: nm, rows: [K.row(a, K.fmt(a.values[i])), K.row(b, K.fmt(b.values[i]))], box: [K.PADX, cy - rowH / 2, K.W - K.PADX * 2, rowH] };
  });
  return K.finish(spots);
}

// ---------- start and end dates ----------

function timeline(K) {
  const { model, el } = K;
  const lo0 = Math.min(...model.spans.map((s) => s.from));
  const hi0 = Math.max(...model.spans.map((s) => s.to)) + 1;
  const pad = Math.max(0.5, (hi0 - lo0) * 0.03);
  const lo = lo0 - pad;
  const hi = hi0 + pad;
  const y0 = K.top + (K.bare ? 0 : 8); // room for "Today"
  const y1 = K.bottom - (K.bare ? 2 : 20);
  const n = K.fitRows(model.spans.length, y1 - y0, 17);
  const room = K.bare ? 0 : Math.min(K.W * 0.34, Math.max(...model.labels.slice(0, n).map((s) => K.tw(s, 12))));
  const left = K.PADX + room + (K.bare ? 0 : 10);
  const right = K.W - K.PADX;
  const x = (d) => left + ((d - lo) / (hi - lo)) * (right - left);
  // Marks at days, Mondays, months or years, whichever leaves room for its text.
  const most = Math.max(2, Math.floor((right - left) / 64));
  const days = hi - lo;
  const marks = [];
  const step = [1, 2, 7, 14].find((s) => days / s <= most);
  const f = new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', ...(step ? { day: 'numeric', month: 'short' } : days / 365 > most ? { year: 'numeric' } : { month: 'short', ...(days > 400 ? { year: '2-digit' } : {}) }) });
  if (step) for (let d = Math.ceil(lo) + (step >= 7 ? (7 - ((Math.ceil(lo) + 3) % 7)) % 7 : 0); d <= hi; d += step) marks.push(d);
  else {
    const months = [1, 2, 3, 6, 12, 24, 60, 120].find((s) => days / 30.4 / s <= most) || 240;
    const a = new Date(lo * 864e5);
    for (let m = Math.ceil((a.getUTCFullYear() * 12 + a.getUTCMonth()) / months) * months, i = 0; i < 200; m += months, i++) { const d = Date.UTC(Math.floor(m / 12), m % 12, 1) / 864e5; if (d > hi) break; if (d >= lo) marks.push(d); }
  }
  for (const d of marks) { K.line(Math.round(x(d)), y0, Math.round(x(d)), y1); K.text(f.format(new Date(d * 864e5)), x(d), y1 + 16, { anchor: x(d) > right - 20 ? 'end' : 'middle' }); }
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 864e5 + 0.5;
  const rowH = (y1 - y0) / n;
  const bh = Math.max(4, Math.min(22, rowH * 0.62));
  const long = new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
  const say = (d) => long.format(new Date(`${dayText(d)}T00:00Z`));
  const spots = model.spans.slice(0, n).map((s, i) => {
    const cy = y0 + rowH * (i + 0.5);
    const st = K.styleOf(model.series[s.slot]);
    const x0 = x(s.from);
    const x1 = x(s.to + 1);
    if (s.from === s.to) { const c = (x0 + x1) / 2; const r = Math.min(8, bh * 0.5); el('path', { d: `M${c} ${cy - r}L${c + r} ${cy}L${c} ${cy + r}L${c - r} ${cy}Z` }, { fill: st.color }); } // one day: a milestone
    else el('rect', { x: x0, y: cy - bh / 2, width: Math.max(3, x1 - x0), height: bh, rx: Math.min(5, bh / 2) }, { fill: st.fill });
    K.text(K.fit(s.name, room, 12), left - 10, cy + 4, { size: 12, anchor: 'end', full: s.name });
    const len = s.to - s.from + 1;
    return {
      x: Math.min(x1, right - 10), y: cy, title: s.name, box: [K.PADX, cy - rowH / 2, K.W - K.PADX * 2, rowH],
      rows: [{ name: s.from === s.to ? 'On' : 'From', value: say(s.from) }, ...(s.from === s.to ? [] : [{ name: 'To', value: say(s.to) }, { name: 'Length', value: `${len} days` }]), ...(s.group ? [K.row(model.series[s.slot], '', s.group)] : [])],
    };
  });
  if (today > lo && today < hi && !K.bare) {
    el('line', { x1: x(today), x2: x(today), y1: y0 - 4, y2: y1 }, { stroke: K.css('accent'), 'stroke-width': 1.5 });
    K.text('Today', x(today), y0 - 7, { size: 11, anchor: 'middle', color: 'accent', weight: 600, halo: true });
  }
  return K.finish(spots);
}

// ---------- points ----------

function points(K) {
  const { model, el } = K;
  const pts = model.series.flatMap((s) => s.points.map((p, i) => ({ ...p, s, i })));
  const range = (k) => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of pts) { lo = Math.min(lo, p[k]); hi = Math.max(hi, p[k]); }
    // Start at zero unless the values sit far from it.
    if (lo > 0 && lo < (hi - lo) * 1.5) lo = 0;
    if (hi < 0 && -hi < (hi - lo) * 1.5) hi = 0;
    return [lo, hi];
  };
  if (model.yName && !K.bare) { K.text(K.fit(model.yName, K.W - K.PADX * 2, 11.5), K.PADX, K.top + 2, { full: model.yName }); K.top += 18; }
  const y1 = K.bottom - (K.bare ? 2 : 38);
  const { y, left } = K.yAxis(...range('y'), y1);
  const right = K.W - K.PADX;
  const ax = niceTicks(...range('x'), Math.max(2, Math.min(8, Math.floor((right - left) / 80))));
  const big = model.sizeName ? Math.max(8, Math.min(34, (right - left) * 0.07)) : 0;
  const inset = K.bare ? 6 : Math.max(6, big * 0.6);
  const x = (v) => left + inset + ((v - ax.lo) / (ax.hi - ax.lo)) * (right - left - inset * 2);
  const f = tickFormat(ax, model.xUnit);
  if (!K.bare) for (const t of ax.ticks) K.text(f(t), x(t), y1 + 17, { anchor: 'middle' });
  K.text(K.fit(model.xName, right - left, 11.5), (left + right) / 2, y1 + 34, { anchor: 'middle', full: model.xName });
  const g = el('g', {});
  const small = pts.length > 200 || K.bare ? 3 : 4;
  const top = Math.max(...pts.map((p) => p.size || 0)) || 1;
  for (const p of pts) { p.px = x(p.x); p.py = y(p.y); p.r = big ? Math.max(3, Math.sqrt(p.size / top) * (K.bare ? 9 : big)) : small; }
  if (model.kind === 'path') {
    model.series.forEach((s) => { const q = pts.filter((p) => p.s === s); el('path', { d: linePath(q.map((p) => [p.px, p.py])) }, { fill: 'none', stroke: K.styleOf(s).color, 'stroke-width': 2, 'stroke-linejoin': 'round' }, g); });
  }
  if (model.trend) {
    const xs = pts.map((p) => p.x);
    const [a, b] = [Math.min(...xs), Math.max(...xs)];
    el('line', { x1: x(a), y1: y(model.trend.start + model.trend.slope * a), x2: x(b), y2: y(model.trend.start + model.trend.slope * b) }, { stroke: K.css('text'), 'stroke-width': 2, 'stroke-opacity': 0.7 }, g);
  }
  if (big) {
    for (const p of [...pts].sort((a, b) => b.r - a.r)) el('circle', { cx: p.px, cy: p.py, r: p.r }, { fill: K.styleOf(p.s).color, 'fill-opacity': 0.72, stroke: K.css('card'), 'stroke-width': 1.5 }, g);
  } else for (const p of pts) { const d = K.dot(p.s, p.px, p.py, small, g); d.style.fillOpacity = '.85'; }
  // Names beside the points while there are few, where they don't run into each other.
  if (pts.length <= 30 && pts.some((p) => p.label)) {
    const taken = [];
    for (const p of pts) {
      const s = K.fit(p.label || '', 110, 11);
      const w = K.tw(s, 11);
      const bx = [p.px + p.r + 4, p.py - 6, w, 12];
      if (!s || bx[0] + w > right || taken.some((t) => bx[0] < t[0] + t[2] && bx[0] + w > t[0] && bx[1] < t[1] + t[3] && bx[1] + 12 > t[1])) continue;
      taken.push(bx);
      K.text(s, bx[0], p.py + 4, { size: 11, color: 'text', halo: true });
    }
  }
  return K.finish(pts.map((p) => ({
    x: p.px, y: p.py, title: p.label || (model.series.length > 1 ? p.s.name : ''),
    rows: [
      { name: model.xName, value: fmtValue(p.x, model.xUnit) }, { name: model.yName || p.s.name, value: K.fmt(p.y) },
      ...(model.sizeName ? [{ name: model.sizeName, value: fmtValue(p.size, model.sizeUnit) }] : []), ...(p.label && model.series.length > 1 ? [K.row(p.s, '')] : []),
    ],
    mark: (over) => (big ? el('circle', { cx: p.px, cy: p.py, r: p.r + 2 }, { fill: 'none', stroke: K.css('text'), 'stroke-width': 2 }, over) : K.dot(p.s, p.px, p.py, 6, over)),
  })), { near: Math.max(28, big) });
}

// ---------- all values of a column ----------

function hist(K) {
  const { model, el } = K;
  const f0 = tickFormat({ lo: model.bins[0].from, hi: model.bins[model.bins.length - 1].to, step: model.bins[0].to - model.bins[0].from }, model.unit);
  const y1 = K.bottom - (K.bare ? 2 : 38);
  const { y, left } = K.yAxis(0, Math.max(...model.bins.map((b) => b.count)), y1, null);
  const right = K.W - K.PADX;
  const n = model.bins.length;
  const w = (right - left) / n;
  K.svg.append(K.over);
  const edges = [...model.bins.map((b) => b.from), model.bins[n - 1].to].map(f0);
  const every = Math.max(1, Math.ceil((Math.max(...edges.map((s) => K.tw(s, 11.5))) + 10) / w));
  const room = (s) => w * every - K.tw(edges[n - every] || '', 11.5) / 2 - K.tw(s, 11.5) > 8; // the last one ends at the edge
  edges.forEach((s, i) => { if (i % every === 0 && (i < n || room(s))) K.text(s, left + w * i, y1 + 17, { anchor: i === n ? 'end' : 'middle' }); });
  K.text(K.fit(model.xName, right - left, 11.5), (left + right) / 2, y1 + 34, { anchor: 'middle', full: model.xName });
  const gap = w > 6 ? 1 : 0;
  const spots = model.bins.map((b, i) => {
    const x = left + w * i;
    if (b.count) el('path', { d: barPath(x + gap, y1, y(b.count), Math.max(1, w - gap * 2)) }, { fill: K.shade(100) });
    return { x: x + w / 2, y: y(b.count), title: `${fmtValue(b.from, model.unit)} to ${fmtValue(b.to, model.unit)}`, rows: [{ name: b.count === 1 ? 'Value' : 'Values', value: String(b.count) }, { name: 'Share', value: pct((b.count / model.total) * 100) }], box: [x, K.top - 6, w, y1 - K.top + 6] };
  });
  return K.finish(spots);
}

function spreads(K) {
  const { model, el } = K;
  const { kind, groups } = model;
  const all = groups.flatMap((g) => g.values);
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  if (kind === 'violin') { const pad = (hi - lo) * 0.14; lo -= lo >= 0 ? Math.min(lo, pad) : pad; hi += pad; } // the shape reaches past the values
  if (lo > 0 && lo < hi * 0.35) lo = 0;
  const f = K.columns(lo, hi);
  K.svg.append(K.over);
  const color = K.shade(100);
  const stats = groups.map(({ values: v }) => {
    const [q1, med, q3] = [0.25, 0.5, 0.75].map((q) => quantile(v, q));
    const reach = (q3 - q1) * 1.5;
    return { q1, med, q3, lo: v.find((x) => x >= q1 - reach), hi: [...v].reverse().find((x) => x <= q3 + reach), out: v.filter((x) => x < q1 - reach || x > q3 + reach) };
  });
  groups.forEach((g, i) => {
    const c = f.cx(i);
    const s = stats[i];
    const w = Math.min(64, f.band * 0.6);
    if (kind === 'box') {
      for (const [a, b] of [[s.q3, s.hi], [s.q1, s.lo]]) el('line', { x1: c, x2: c, y1: f.y(a), y2: f.y(b) }, { stroke: color, 'stroke-width': 1.5 });
      for (const v of [s.hi, s.lo]) el('line', { x1: c - w / 5, x2: c + w / 5, y1: f.y(v), y2: f.y(v) }, { stroke: color, 'stroke-width': 1.5 });
      el('rect', { x: c - w / 2, y: f.y(s.q3), width: w, height: Math.max(1, f.y(s.q1) - f.y(s.q3)), rx: 4 }, { fill: K.shade(28), stroke: color, 'stroke-width': 1.5 });
      el('line', { x1: c - w / 2, x2: c + w / 2, y1: f.y(s.med), y2: f.y(s.med) }, { stroke: color, 'stroke-width': 3 });
      for (const v of s.out) el('circle', { cx: c, cy: f.y(v), r: 3 }, { fill: 'none', stroke: color, 'stroke-width': 1.5 });
    } else if (kind === 'violin') {
      const v = g.values;
      const mean = total(v) / v.length;
      const sd = Math.sqrt(total(v.map((q) => (q - mean) ** 2)) / v.length) || (hi - lo) / 20 || 1;
      const bw = 1.06 * Math.min(sd, (s.q3 - s.q1) / 1.34 || sd) * v.length ** -0.2;
      const a = Math.max(f.ax.lo, v[0] - bw * 1.5);
      const b = Math.min(f.ax.hi, v[v.length - 1] + bw * 1.5);
      const d = Array.from({ length: 41 }, (_, j) => { const at = a + ((b - a) * j) / 40; return [at, total(v.map((q) => Math.exp(-0.5 * ((q - at) / bw) ** 2)))]; });
      const top = Math.max(...d.map((q) => q[1])) || 1;
      const side = (dir) => d.map(([at, q]) => `${(c + dir * (q / top) * (w / 2) * 1.2).toFixed(1)} ${f.y(at).toFixed(1)}`);
      el('path', { d: `M${side(-1).join('L')}L${side(1).reverse().join('L')}Z` }, { fill: K.shade(35), stroke: color, 'stroke-width': 1.5, 'stroke-linejoin': 'round' });
      el('line', { x1: c, x2: c, y1: f.y(s.q1), y2: f.y(s.q3) }, { stroke: color, 'stroke-width': 4, 'stroke-linecap': 'round' });
      el('circle', { cx: c, cy: f.y(s.med), r: 3.5 }, { fill: K.css('card'), stroke: color, 'stroke-width': 2 });
    } else {
      const step = g.values.length > 400 ? Math.ceil(g.values.length / 400) : 1;
      g.values.forEach((v, j) => { if (j % step === 0) el('circle', { cx: c + (((j * 0.618) % 1) - 0.5) * w, cy: f.y(v), r: K.bare ? 2 : 3.5 }, { fill: color, 'fill-opacity': 0.55 }); });
      el('line', { x1: c - w / 2 - 4, x2: c + w / 2 + 4, y1: f.y(s.med), y2: f.y(s.med) }, { stroke: K.css('text'), 'stroke-width': 2 });
    }
  });
  if (kind !== 'violin' && !K.bare) K.note(kind === 'box' ? 'Box: the middle half. Line: the median' : 'Line: the median');
  return bandSpots(K, f, (i) => {
    const s = stats[i];
    return { top: groups[i].values[groups[i].values.length - 1], rows: [['Highest', groups[i].values[groups[i].values.length - 1]], ['Upper quarter', s.q3], ['Median', s.med], ['Lower quarter', s.q1], ['Lowest', groups[i].values[0]]].map(([name, v]) => ({ name, value: K.fmt(+v.toPrecision(12)) })).concat({ name: 'Values', value: String(groups[i].values.length) }) };
  });
}

export const AXES = {
  bar: columns, stacked: columns, full: columns, lollipop: columns, combo: columns, pareto, waterfall, candle,
  line: lines, smooth: lines, step: lines, area: lines, fullarea: lines, stream: lines, band: bandArea, slope, bump: slope, spark,
  hbar: bars, hstacked: bars, hfull: bars, dot: dots, dumbbell: dots, range: rangeBars, diverge, bullet, butterfly, timeline,
  scatter: points, bubble: points, trend: points, path: points, hist, box: spreads, violin: spreads, dots: spreads,
};
