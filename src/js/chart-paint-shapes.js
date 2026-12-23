// Chart types without a value axis: slices, tiles, grids, rings, steps and single
// numbers. Each painter gets a kit (chart-kit.js) and returns K.finish(spots).

import { arcPath, linePath } from './chart-kit.js';
import { fmtValue, labelFormat, niceTicks, dayNumber, dayText } from './chart-data.js';

const TAU = Math.PI * 2;
const pct0 = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 0 });
const pct1 = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const share = (v) => ((v > 0 && v < 0.01) || (v > 0.99 && v < 1) ? pct1 : pct0).format(v);

// ---------- slices ----------

/** The parts with their shares, listed from x, y down. */
function list(K, x, y, w, max = Infinity) {
  const { slices } = K.model;
  if (K.bare) return;
  const nums = slices.map((s) => share(s.share));
  const nw = Math.max(...nums.map((s) => K.tw(s, 12, 600)));
  slices.forEach((s, i) => {
    const ly = y + i * 21;
    if (ly > max) return;
    K.keyMark(s, x - 3, ly);
    K.text(nums[i], x + 22 + nw, ly + 4, { size: 12, weight: 600, anchor: 'end', color: 'text' });
    K.text(K.fit(s.name, Math.min(w - nw - 34, 260), 12.5), x + 30 + nw, ly + 4, { size: 12.5, full: s.name });
  });
}

const sliceTip = (K, s) => ({ title: s.name, rows: [K.row(s, K.fmt(s.value), share(s.share))] });

/** Room for a round shape with its list beside it, or below on a narrow card. `flat` is height / width of the shape. */
function round(K, flat = 1) {
  const n = K.model.slices.length;
  const area = K.bottom - K.top;
  const wide = K.W >= 280 && !K.bare;
  const listH = K.bare ? 0 : n * 21;
  const h = wide ? area - 8 : area - listH - 14;
  // Beside the list, the shape leaves the names the room they need.
  const names = wide ? Math.min(160, Math.max(...K.model.slices.map((s) => K.tw(s.name, 12.5))) + 72) : 0;
  const R = Math.max(K.bare ? 12 : 24, Math.min(h / (flat * 2), wide ? Math.min(K.W * 0.27, (K.W - K.PADX * 2 - 30 - names) / 2) : K.W / 2 - K.PADX));
  const cx = wide ? K.PADX + R + 6 : K.W / 2;
  const mid = wide || K.bare ? K.top + area / 2 : K.top + R * flat + 4;
  if (wide) list(K, cx + R + 24, mid - listH / 2 + 10.5, K.W - K.PADX - (cx + R + 24), K.bottom + 4);
  else list(K, K.PADX, mid + R * flat + 24, K.W - K.PADX * 2, K.bottom + 4);
  return { R, cx, cy: mid };
}

function pie(K) {
  const { model, el } = K;
  const { slices, kind } = model;
  const half = kind === 'half';
  const { R, cx, cy: mid } = round(K, half ? 0.55 : 1);
  const cy = half ? mid + R * 0.5 : mid;
  const inner = kind === 'pie' ? 0 : R * (half ? 0.62 : 0.6);
  let a = half ? -Math.PI / 2 : 0;
  const spots = slices.map((s) => {
    const a0 = a;
    const a1 = a + s.share * (half ? Math.PI : TAU);
    a = a1;
    el('path', { d: arcPath(cx, cy, inner, R, a0, a1), 'stroke-linejoin': 'round' }, { fill: K.styleOf(s).fill, stroke: K.css('card'), 'stroke-width': slices.length > 1 ? 2 : 0 });
    const m = (a0 + a1) / 2;
    const r = (R + inner) / 2;
    return {
      x: cx + Math.sin(m) * r, y: cy - Math.cos(m) * r, ...sliceTip(K, s),
      test(px, py) {
        const d = Math.hypot(px - cx, py - cy);
        if (d > R + 4 || d < inner - 4) return false;
        let q = Math.atan2(px - cx, cy - py);
        if (!half && q < 0) q += TAU;
        return q >= a0 && q < a1;
      },
      mark: (over) => el('path', { d: arcPath(cx, cy, R + 2, R + 5, a0, Math.min(a1, a0 + TAU - 0.001)) }, { fill: K.styleOf(s).color }, over),
    };
  });
  if (inner) {
    const t = K.fmt(model.total);
    const size = Math.min(22, (inner * 1.5 * 16) / Math.max(1, K.tw(t, 16, 600)));
    if (size >= 11) K.text(t, cx, half ? cy - 4 : cy + size * 0.35, { size, weight: 600, anchor: 'middle', color: 'text' });
  }
  return K.finish(spots);
}

function rose(K) {
  const { model, el } = K;
  const { slices } = model;
  const { R, cx, cy } = round(K);
  const top = Math.max(...slices.map((s) => s.value));
  const step = TAU / slices.length;
  for (const q of [0.5, 1]) el('circle', { cx, cy, r: R * Math.sqrt(q) }, { fill: 'none', stroke: K.css('border') });
  return K.finish(slices.map((s, i) => {
    const r = Math.max(2, R * Math.sqrt(s.value / top)); // the area says how much
    el('path', { d: arcPath(cx, cy, 0, r, step * i, step * (i + 1)), 'stroke-linejoin': 'round' }, { fill: K.styleOf(s).fill, stroke: K.css('card'), 'stroke-width': 2 });
    const m = step * (i + 0.5);
    return {
      x: cx + Math.sin(m) * r * 0.7, y: cy - Math.cos(m) * r * 0.7, ...sliceTip(K, s),
      test: (px, py) => Math.hypot(px - cx, py - cy) <= R && Math.floor(((Math.atan2(px - cx, cy - py) + TAU) % TAU) / step) === i,
      mark: (over) => el('path', { d: arcPath(cx, cy, r + 2, r + 5, step * i, step * (i + 1)) }, { fill: K.styleOf(s).color }, over),
    };
  }));
}

function strip(K) {
  const { model, el } = K;
  const { slices } = model;
  const w = K.W - K.PADX * 2;
  const listH = K.bare ? 0 : slices.length * 21 + 14;
  const h = Math.max(20, Math.min(64, K.bottom - K.top - listH));
  const y = K.bare ? (K.H - 26) / 2 : K.top + Math.max(4, Math.min(20, (K.bottom - K.top - listH - h) / 2));
  const bh = K.bare ? 26 : h;
  let x = K.PADX;
  const spots = slices.map((s, i) => {
    const sw = s.share * w;
    const gap = i < slices.length - 1 && sw > 4 ? 2 : 0;
    el('rect', { x, y, width: Math.max(0.5, sw - gap), height: bh, rx: Math.min(4, sw / 3) }, { fill: K.styleOf(s).fill });
    const spot = { x: x + sw / 2, y: y + bh / 2, ...sliceTip(K, s), box: [x, y - 4, sw, bh + 8] };
    x += sw;
    return spot;
  });
  list(K, K.PADX, y + bh + 22, w, K.bottom + 4);
  return K.finish(spots);
}

function waffle(K) {
  const { model, el } = K;
  const { slices } = model;
  const { R, cx, cy } = round(K);
  // A hundred squares, handed out so they always add up.
  const n = slices.map((s) => Math.floor(s.share * 100));
  const rest = slices.map((s, i) => [s.share * 100 - n[i], i]).sort((a, b) => b[0] - a[0]);
  for (let left = 100 - n.reduce((a, b) => a + b, 0), i = 0; left > 0; left--, i++) n[rest[i % rest.length][1]]++;
  const side = R * 2;
  const cell = side / 10;
  const x0 = cx - R;
  const y0 = cy - R;
  const owner = slices.flatMap((_, i) => Array(n[i]).fill(i));
  owner.forEach((o, i) => el('rect', { x: x0 + (i % 10) * cell + 1, y: y0 + Math.floor(i / 10) * cell + 1, width: cell - 2, height: cell - 2, rx: Math.min(3, cell / 5) }, { fill: K.styleOf(slices[o]).fill }));
  return K.finish(slices.map((s, i) => {
    const mid = owner.indexOf(i) + Math.max(0, Math.floor(n[i] / 2));
    return {
      x: x0 + ((mid % 10) + 0.5) * cell, y: y0 + (Math.floor(mid / 10) + 0.5) * cell, ...sliceTip(K, s),
      test: (px, py) => px >= x0 && px < x0 + side && py >= y0 && py < y0 + side && owner[Math.floor((py - y0) / cell) * 10 + Math.floor((px - x0) / cell)] === i,
      mark: (over) => owner.forEach((o, q) => { if (o === i) el('rect', { x: x0 + (q % 10) * cell, y: y0 + Math.floor(q / 10) * cell, width: cell, height: cell, rx: 3 }, { fill: 'none', stroke: K.css('text'), 'stroke-width': 1.5 }, over); }),
    };
  }));
}

/** Shades from the biggest part to the smallest. */
const strength = (s, top) => 38 + 62 * Math.sqrt(s.value / top);

/** Tiles as close to squares as they get, biggest first. */
function squares(items, x, y, w, h) {
  const out = [];
  const all = items.reduce((a, b) => a + b.value, 0);
  let list = items.map((s) => ({ s, a: (s.value / all) * w * h }));
  while (list.length) {
    const side = Math.min(w, h);
    let row = [];
    let best = Infinity;
    while (list.length) {
      const next = [...row, list[0]];
      const t = next.reduce((a, b) => a + b.a, 0) / side;
      const worst = Math.max(...next.map((q) => Math.max(t / (q.a / t), q.a / t / t)));
      if (row.length && worst > best) break;
      best = worst;
      row = next;
      list = list.slice(1);
    }
    const t = row.reduce((a, b) => a + b.a, 0) / side;
    let p = 0;
    for (const q of row) {
      const len = q.a / t;
      out.push(w >= h ? { s: q.s, x, y: y + p, w: t, h: len } : { s: q.s, x: x + p, y, w: len, h: t });
      p += len;
    }
    if (w >= h) { x += t; w -= t; } else { y += t; h -= t; }
  }
  return out;
}

function treemap(K) {
  const { model, el } = K;
  const top = model.slices[0].value;
  const tiles = squares(model.slices, K.PADX, K.top, K.W - K.PADX * 2, K.bottom - K.top);
  return K.finish(tiles.map(({ s, x, y, w, h }) => {
    const p = strength(s, top);
    el('rect', { x: x + 1, y: y + 1, width: Math.max(0.5, w - 2), height: Math.max(0.5, h - 2), rx: Math.min(5, w / 4, h / 4) }, { fill: K.shade(p) });
    const room = w - 18;
    if (h >= 24 && room > 20) {
      const name = K.fit(s.name, room, 12, 600);
      if (name.length > 2 || name === s.name) {
        K.text(name, x + 9, y + 18, { size: 12, weight: 600, color: K.ink(p), full: s.name });
        const v = `${K.fmt(s.value)}`;
        if (h >= 42 && K.tw(v, 11.5) < room) K.text(v, x + 9, y + 34, { color: K.ink(p) });
      }
    }
    return { x: x + w / 2, y: y + h / 2, title: s.name, rows: [{ name: share(s.share), value: K.fmt(s.value) }], box: [x, y, w, h], mark: (over) => el('rect', { x: x + 1, y: y + 1, width: w - 2, height: h - 2, rx: 5 }, { fill: 'none', stroke: K.css('text'), 'stroke-width': 2 }, over) };
  }));
}

function packed(K) {
  const { model, el } = K;
  const top = model.slices[0].value;
  // Each circle goes where it touches two others, as near the middle as it can.
  const done = [];
  for (const s of model.slices) {
    const r = Math.sqrt(s.value / top) * 100;
    if (!done.length) { done.push({ s, r, x: 0, y: 0 }); continue; }
    if (done.length === 1) { done.push({ s, r, x: done[0].r + r + 3, y: 0 }); continue; }
    let best = null;
    for (let i = 0; i < done.length; i++) for (let j = i + 1; j < done.length; j++) {
      const [a, b] = [done[i], done[j]];
      const ra = a.r + r + 3;
      const rb = b.r + r + 3;
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      if (d > ra + rb) continue;
      const q = (ra * ra - rb * rb + d * d) / (2 * d);
      const h = Math.sqrt(Math.max(0, ra * ra - q * q));
      for (const dir of [1, -1]) {
        const x = a.x + (q * (b.x - a.x) + dir * h * (b.y - a.y)) / d;
        const y = a.y + (q * (b.y - a.y) - dir * h * (b.x - a.x)) / d;
        if (done.some((o) => Math.hypot(o.x - x, o.y - y) < o.r + r + 2.5)) continue;
        const far = Math.hypot(x * 0.8, y * 1.2); // cards are wider than they are tall
        if (!best || far < best.far) best = { x, y, far };
      }
    }
    if (best) done.push({ s, r, x: best.x, y: best.y });
  }
  const [x0, x1, y0, y1] = [Math.min(...done.map((c) => c.x - c.r)), Math.max(...done.map((c) => c.x + c.r)), Math.min(...done.map((c) => c.y - c.r)), Math.max(...done.map((c) => c.y + c.r))];
  const k = Math.min((K.W - K.PADX * 2) / (x1 - x0), (K.bottom - K.top) / (y1 - y0));
  const ox = K.W / 2 - ((x0 + x1) / 2) * k;
  const oy = (K.top + K.bottom) / 2 - ((y0 + y1) / 2) * k;
  return K.finish(done.map((c) => {
    const [x, y, r] = [ox + c.x * k, oy + c.y * k, c.r * k];
    const p = strength(c.s, top);
    el('circle', { cx: x, cy: y, r }, { fill: K.shade(p) });
    const name = K.fit(c.s.name, r * 1.6, 12, 600);
    if (r > 15 && (name === c.s.name || name.length > 4)) {
      const two = r > 25;
      K.text(name, x, y + (two ? -2 : 4), { size: 12, weight: 600, anchor: 'middle', color: K.ink(p), full: c.s.name });
      if (two) K.text(K.fmt(c.s.value), x, y + 14, { anchor: 'middle', color: K.ink(p) });
    }
    return { x, y, title: c.s.name, rows: [{ name: share(c.s.share), value: K.fmt(c.s.value) }], test: (px, py) => Math.hypot(px - x, py - y) <= r, mark: (over) => el('circle', { cx: x, cy: y, r: r - 1 }, { fill: 'none', stroke: K.css('text'), 'stroke-width': 2 }, over) };
  }));
}

// ---------- around a middle ----------

function radar(K) {
  const { model, el } = K;
  const { series, labels } = model;
  const n = labels.length;
  const show = labelFormat(labels);
  const cx = K.W / 2;
  const pad = K.bare ? 4 : 20;
  const names = labels.map((l) => K.fit(show(l), K.W * 0.27, 12));
  const side = Math.max(...names.map((s) => K.tw(s, 12)));
  const R = Math.max(20, Math.min((K.bottom - K.top - pad * 2) / 2, K.W / 2 - K.PADX - side - 8));
  const cy = (K.top + K.bottom) / 2;
  const ax = niceTicks(0, Math.max(...series.flatMap((s) => s.values).map((v) => v || 0)) || 1, 4);
  const pt = (i, v) => { const a = (i / n) * TAU; const r = (v / ax.hi) * R; return [cx + Math.sin(a) * r, cy - Math.cos(a) * r]; };
  const ring = (v) => `${linePath(labels.map((_, i) => pt(i, v)))}Z`;
  for (const t of ax.ticks) if (t > 0) el('path', { d: ring(t) }, { fill: 'none', stroke: K.css(t === ax.hi ? 'border-strong' : 'border') });
  labels.forEach((_, i) => { const [x, y] = pt(i, ax.hi); el('line', { x1: cx, y1: cy, x2: x, y2: y }, { stroke: K.css('border') }); });
  names.forEach((s, i) => {
    const a = (i / n) * TAU;
    const [x, y] = [cx + Math.sin(a) * (R + 9), cy - Math.cos(a) * (R + 11)];
    K.text(s, x, y + 4, { size: 12, anchor: Math.abs(Math.sin(a)) < 0.12 ? 'middle' : Math.sin(a) > 0 ? 'start' : 'end', full: show(labels[i]) });
  });
  K.svg.append(K.over);
  series.forEach((s) => {
    const color = K.styleOf(s).color;
    const p = s.values.map((v, i) => pt(i, v || 0));
    el('path', { d: `${linePath(p)}Z`, 'stroke-linejoin': 'round' }, { fill: color, 'fill-opacity': 0.12, stroke: color, 'stroke-width': 2 });
    if (!K.bare) p.forEach(([x, y]) => K.dot(s, x, y, 4, K.svg));
  });
  // Ring values up the first spoke, over the shapes.
  for (const t of ax.ticks) if (t > 0 && t < ax.hi) K.text(K.fmt(t), cx + 5, pt(0, t)[1] + 4, { size: 10.5, color: 'text-3', halo: true });
  return K.finish(labels.map((l, i) => {
    const [x, y] = pt(i, Math.max(...series.map((s) => s.values[i] || 0)));
    return {
      x, y, title: labelFormat(labels, true)(l), rows: series.map((s) => K.row(s, K.fmt(s.values[i]))),
      test(px, py) { const d = Math.hypot(px - cx, py - cy); if (d > R + 30) return false; return Math.round((((Math.atan2(px - cx, cy - py) + TAU) % TAU) / TAU) * n) % n === i; },
      mark(over) { const [ex, ey] = pt(i, ax.hi); el('line', { x1: cx, y1: cy, x2: ex, y2: ey }, { stroke: K.css('text'), 'stroke-width': 1.5 }, over); },
    };
  }));
}

function radial(K) {
  const { model, el } = K;
  const [s] = model.series;
  const n = model.labels.length;
  const show = labelFormat(model.labels);
  const top = Math.max(model.goal ?? 0, niceTicks(0, Math.max(...s.values.map((v) => v || 0)), 4).hi);
  const R = Math.max(20, Math.min((K.bottom - K.top) / 2 - 2, K.W / 2 - K.PADX));
  const cx = K.W / 2;
  const cy = (K.top + K.bottom) / 2;
  const inner = R * 0.26;
  const step = (R - inner) / n;
  const w = Math.min(18, step * 0.72);
  const full = TAU * 0.75;
  return K.finish(model.labels.map((l, i) => {
    const r1 = R - step * i - (step - w) / 2;
    const r0 = r1 - w;
    const v = s.values[i] || 0;
    const a = Math.min(1, v / top) * full;
    el('path', { d: arcPath(cx, cy, r0, r1, 0, full) }, { fill: K.css('text'), 'fill-opacity': 0.07 });
    if (v > 0) el('path', { d: arcPath(cx, cy, r0, r1, 0, Math.max(0.02, a)) }, { fill: K.styleOf(s).fill });
    const val = K.fmt(s.values[i]);
    if (step >= 13) {
      const vw = K.tw(val, 11.5, 600);
      K.text(val, cx - 8, cy - (r0 + r1) / 2 + 4, { weight: 600, color: 'text', anchor: 'end' });
      K.text(K.fit(show(l), cx - K.PADX - vw - 16, 11.5), cx - 14 - vw, cy - (r0 + r1) / 2 + 4, { anchor: 'end', full: show(l) });
    }
    return { x: cx + Math.sin(a / 2) * r1, y: cy - Math.cos(a / 2) * r1, title: labelFormat(model.labels, true)(l), rows: [K.row(s, val)], test: (px, py) => { const d = Math.hypot(px - cx, py - cy); return d <= R - step * i && d > R - step * (i + 1); }, mark: (over) => el('path', { d: arcPath(cx, cy, r0 - 2, r1 + 2, 0, full) }, { fill: K.css('text'), 'fill-opacity': 0.08 }, over) };
  }));
}

// ---------- grids ----------

/** From light to strong, with the lowest and highest value at its ends. */
function scale(K, lo, hi, y) {
  if (K.bare) return;
  const n = 5;
  const a = K.fmt(lo);
  const b = K.fmt(hi);
  let x = K.W - K.PADX - K.tw(b, 11) - 8 - n * 16 - K.tw(a, 11) - 8;
  K.text(a, x, y, { size: 11 });
  x += K.tw(a, 11) + 8;
  for (let i = 0; i < n; i++) el5(K, x + i * 16, y - 9, 12 + (88 * i) / (n - 1));
  K.text(b, x + n * 16 + 4, y, { size: 11 });
}
const el5 = (K, x, y, p) => K.el('rect', { x, y, width: 14, height: 11, rx: 3 }, { fill: K.shade(p) });

function heat(K) {
  const { model, el } = K;
  const { series, labels } = model;
  const all = series.flatMap((s) => s.values).filter((v) => v != null);
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const show = labelFormat(labels);
  scale(K, lo, hi, K.bottom);
  const y1 = K.bottom - (K.bare ? 0 : 18);
  const y0 = K.top + (K.bare ? 0 : 14);
  const n = K.fitRows(labels.length, y1 - y0, 14);
  const names = labels.slice(0, n).map(show);
  const room = K.bare ? 0 : Math.min(K.W * 0.3, Math.max(...names.map((s) => K.tw(s, 12))));
  const left = K.PADX + room + (K.bare ? 0 : 10);
  const cw = (K.W - K.PADX - left) / series.length;
  const ch = (y1 - y0) / n;
  const heads = series.map((s) => K.fit(s.name, Math.max(cw - 6, 24), 11.5));
  const every = Math.max(1, Math.ceil(28 / cw));
  heads.forEach((s, j) => { if (j % every === 0) K.text(s, left + cw * (j + 0.5), y0 - 7, { anchor: 'middle', full: series[j].name }); });
  const inside = !K.bare && ch >= 18 && Math.max(...all.map((v) => K.tw(K.fmt(v), 11.5))) < cw - 8;
  const spots = [];
  names.forEach((nm, i) => {
    K.text(K.fit(nm, room, 12), left - 10, y0 + ch * (i + 0.5) + 4, { size: 12, anchor: 'end', full: nm });
    series.forEach((s, j) => {
      const v = s.values[i];
      const [x, y] = [left + cw * j, y0 + ch * i];
      const p = v == null ? 0 : hi === lo ? 60 : 12 + (88 * (v - lo)) / (hi - lo);
      el('rect', { x: x + 1, y: y + 1, width: Math.max(1, cw - 2), height: Math.max(1, ch - 2), rx: Math.min(4, cw / 5, ch / 5) }, v == null ? { fill: K.css('text'), 'fill-opacity': 0.04 } : { fill: K.shade(p) });
      if (v == null) return;
      if (inside) K.text(K.fmt(v), x + cw / 2, y + ch / 2 + 4, { anchor: 'middle', color: K.ink(p) });
      spots.push({ x: x + cw / 2, y: y + ch / 2, title: nm, rows: [{ name: s.name, value: K.fmt(v) }], box: [x, y, cw, ch], mark: (over) => el('rect', { x: x + 1, y: y + 1, width: cw - 2, height: ch - 2, rx: 4 }, { fill: 'none', stroke: K.css('text'), 'stroke-width': 2 }, over) });
    });
  });
  return K.finish(spots);
}

function calendar(K) {
  const { model, el } = K;
  const [s] = model.series;
  const got = new Map(model.labels.map((l, i) => [dayNumber(l), s.values[i]]));
  const first = Math.min(...got.keys());
  const last = Math.max(...got.keys());
  const monday = (d) => d - ((((d + 3) % 7) + 7) % 7);
  const head = K.bare ? 0 : 16;
  const side = K.bare ? 0 : 34;
  const y0 = K.top + head;
  const y1 = K.bottom - (K.bare ? 0 : 20);
  const w = K.W - K.PADX * 2 - side;
  let weeks = (monday(last) - monday(first)) / 7 + 1;
  const most = Math.max(4, Math.floor(w / (K.bare ? 9 : 12)));
  if (weeks > most) { K.note(`Showing the last ${most} of ${weeks} weeks. A wider chart shows more`); weeks = most; }
  const cell = Math.min(w / weeks, (y1 - y0) / 7, 30);
  const start = monday(last) - (weeks - 1) * 7;
  const vals = [...got].filter(([d]) => d >= start).map(([, v]) => v).filter((v) => v != null);
  const hi = Math.max(...vals);
  const lo = Math.min(0, ...vals);
  const x0 = K.PADX + side + (K.bare ? (w - cell * weeks) / 2 : 0);
  const top = K.bare ? y0 + (y1 - y0 - cell * 7) / 2 : y0;
  const name = (opts) => { const f = new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', ...opts }); return (d) => f.format(new Date(d * 864e5)); };
  const wd = name({ weekday: 'short' });
  const mon = name({ month: 'short' });
  const long = name({ weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  for (const d of [0, 2, 4, 6]) if (cell >= 9) K.text(wd(start + d), x0 - 8, top + cell * (d + 0.5) + 4, { size: 11, anchor: 'end' });
  let lastX = -99;
  let lastM = '';
  const spots = [];
  for (let k = 0; k < weeks; k++) {
    const end = Math.min(last, start + k * 7 + 6); // the month a week ends in, as far as the numbers go
    const m = dayText(end).slice(0, 7);
    if (m !== lastM && x0 + k * cell - lastX > 30) { K.text(mon(end), x0 + k * cell, top - 7, { size: 11 }); lastX = x0 + k * cell; }
    lastM = m;
    for (let j = 0; j < 7; j++) {
      const d = start + k * 7 + j;
      if (d < first || d > last) continue;
      const v = got.get(d);
      const [x, y] = [x0 + k * cell, top + j * cell];
      el('rect', { x: x + 1, y: y + 1, width: cell - 2, height: cell - 2, rx: Math.min(4, cell / 5) }, v == null || v === 0 ? { fill: K.css('text'), 'fill-opacity': 0.06 } : { fill: K.shade(hi === lo ? 70 : 20 + (80 * (v - lo)) / (hi - lo)) });
      spots.push({ x: x + cell / 2, y: y + cell / 2, title: long(d), rows: [{ name: s.name, value: v == null ? 'Nothing' : K.fmt(v) }], box: [x, y, cell, cell], mark: (over) => el('rect', { x: x + 0.5, y: y + 0.5, width: cell - 1, height: cell - 1, rx: 4 }, { fill: 'none', stroke: K.css('text'), 'stroke-width': 1.5 }, over) });
    }
  }
  scale(K, lo, hi, K.bottom);
  return K.finish(spots);
}

// ---------- steps ----------

function funnel(K) {
  const { model, el } = K;
  const [s] = model.series;
  const pyramid = model.kind === 'pyramid';
  const n = K.fitRows(model.labels.length, K.bottom - K.top, 20);
  const show = labelFormat(model.labels);
  const names = model.labels.slice(0, n).map(show);
  const v = s.values.slice(0, n).map((q) => q || 0);
  const top = Math.max(...v);
  const room = K.bare ? 0 : Math.min(K.W * 0.3, Math.max(...names.map((q) => K.tw(q, 12.5))) + 12);
  const right = K.bare ? 0 : 62;
  const cx = K.PADX + room + (K.W - K.PADX * 2 - room - right) / 2;
  const w = K.W - K.PADX * 2 - room - right;
  const h = (K.bottom - K.top) / n;
  return K.finish(names.map((nm, i) => {
    const y = K.top + h * i;
    const a = Math.max(2, (v[i] / top) * w);
    const next = pyramid ? a : Math.max(2, ((i + 1 < n ? v[i + 1] : v[i] * 0.86) / top) * w);
    const p = pyramid ? 100 : 100 - (55 * i) / Math.max(1, n - 1);
    const b = pyramid ? a : (a + next) / 2;
    if (pyramid) el('rect', { x: cx - a / 2, y: y + 1, width: a, height: h - 2, rx: 4 }, { fill: K.shade(100) });
    else el('path', { d: `M${cx - a / 2} ${y + 1}H${cx + a / 2}L${cx + b / 2} ${y + h - 1}H${cx - b / 2}Z`, 'stroke-linejoin': 'round' }, { fill: K.shade(p) });
    K.text(K.fit(nm, room - 12, 12.5), K.PADX, y + h / 2 + 4, { size: 12.5, color: 'text', full: nm });
    const val = K.fmt(s.values[i]);
    const fits = K.tw(val, 12.5, 600) < Math.min(a, b) - 14;
    K.text(val, fits ? cx : cx + a / 2 + 8, y + h / 2 + 4, { size: 12.5, weight: 600, anchor: fits ? 'middle' : 'start', color: fits ? K.ink(p) : 'text' });
    const part = pyramid ? v[i] / v.reduce((q, z) => q + z, 0) : v[0] ? v[i] / v[0] : 0;
    if (fits || cx + a / 2 + 8 + K.tw(val, 12.5, 600) < K.W - K.PADX - 44) K.text(share(part), K.W - K.PADX, y + h / 2 + 4, { size: 12, anchor: 'end' });
    return { x: cx + a / 4, y: y + h / 2, title: nm, rows: [K.row(s, val), pyramid ? { name: 'Share of all', value: share(part) } : { name: 'Of the first', value: share(part) }, ...(!pyramid && i && v[i - 1] ? [{ name: 'Of the step before', value: share(v[i] / v[i - 1]) }] : [])], box: [K.PADX, y, K.W - K.PADX * 2, h] };
  }));
}

function sankey(K) {
  const { model, el } = K;
  const { series, labels } = model;
  const links = [];
  labels.forEach((_, i) => series.forEach((s, j) => { const v = s.values[i]; if (v > 0) links.push({ i, j, v }); }));
  const from = labels.map((l, i) => ({ name: l, v: links.filter((k) => k.i === i).reduce((a, k) => a + k.v, 0) }));
  const to = series.map((s, j) => ({ name: s.name, v: links.filter((k) => k.j === j).reduce((a, k) => a + k.v, 0), s }));
  const all = from.reduce((a, b) => a + b.v, 0);
  const h = K.bottom - K.top;
  const gap = K.bare ? 4 : 10;
  const k = (h - gap * (Math.max(from.length, to.length) - 1)) / all;
  for (const side of [from, to]) {
    let y = K.top + (h - (all * k + gap * (side.length - 1))) / 2;
    for (const q of side) { q.y = y; q.h = q.v * k; q.used = 0; y += q.h + gap; }
  }
  const label = (q) => `${q.name}`;
  const room = (side) => (K.bare ? 2 : Math.min(K.W * 0.26, Math.max(...side.map((q) => K.tw(label(q), 12)))) + 8);
  const nw = 9;
  const x0 = K.PADX + room(from);
  const x1 = K.W - K.PADX - room(to) - nw;
  const spots = [];
  for (const q of links) {
    const [a, b] = [from[q.i], to[q.j]];
    const w = q.v * k;
    const ya = a.y + a.used;
    const yb = b.y + b.used;
    a.used += w;
    b.used += w;
    const mid = (x0 + nw + x1) / 2;
    const d = `M${x0 + nw} ${ya.toFixed(1)}C${mid} ${ya.toFixed(1)} ${mid} ${yb.toFixed(1)} ${x1} ${yb.toFixed(1)}V${(yb + w).toFixed(1)}C${mid} ${(yb + w).toFixed(1)} ${mid} ${(ya + w).toFixed(1)} ${x0 + nw} ${(ya + w).toFixed(1)}Z`;
    el('path', { d }, { fill: K.styleOf(b.s).color, 'fill-opacity': 0.34 });
    // Where the ribbon is at x, to tell which one is under the pointer.
    const at = (x) => { const t = Math.max(0, Math.min(1, (x - x0 - nw) / (x1 - x0 - nw))); const e = t * t * (3 - 2 * t); return ya + (yb - ya) * e; };
    spots.push({
      x: (x0 + x1) / 2, y: at((x0 + x1) / 2) + w / 2, title: `${a.name} to ${b.name}`, rows: [K.row(b.s, K.fmt(q.v), share(q.v / a.v) + ' of ' + a.name)],
      test: (px, py) => px > x0 + nw && px < x1 && py >= at(px) - 2 && py <= at(px) + w + 2,
      mark: (over) => el('path', { d }, { fill: K.styleOf(b.s).color, 'fill-opacity': 0.5 }, over),
    });
  }
  const node = (q, x, left) => {
    el('rect', { x, y: q.y, width: nw, height: Math.max(1, q.h), rx: 3 }, { fill: q.s ? K.styleOf(q.s).color : K.css('text-2') });
    K.text(K.fit(q.name, room(left ? from : to) - 8, 12), left ? x - 7 : x + nw + 7, q.y + q.h / 2 + 4, { size: 12, anchor: left ? 'end' : 'start', color: 'text', full: q.name });
    spots.push({ x: x + nw / 2, y: q.y + q.h / 2, title: q.name, rows: [{ name: 'Total', value: K.fmt(+q.v.toPrecision(12)) }], box: [left ? K.PADX : x, q.y, left ? x + nw - K.PADX : K.W - K.PADX - x, Math.max(6, q.h)], mark: () => {} });
  };
  from.forEach((q) => node(q, x0, true));
  to.forEach((q) => node(q, x1, false));
  return K.finish(spots);
}

// ---------- single numbers ----------

/** Size at which the text is at most w wide. */
const sized = (K, s, max, w) => Math.max(14, Math.min(max, (w * 40) / Math.max(1, K.tw(s, 40, 600))));

function number(K) {
  const { model } = K;
  const t = K.fmt(model.value);
  const h = K.bottom - K.top;
  const size = sized(K, t, Math.min(88, h * 0.62), K.W - K.PADX * 2);
  const y = K.top + Math.min(h - 16, h / 2 + size * 0.36);
  if (K.bare) K.el('rect', { x: K.W * 0.2, y: K.H * 0.36, width: K.W * 0.6, height: K.H * 0.28, rx: 6 }, { fill: K.shade(100) });
  K.text(t, K.PADX, y, { size, weight: 600, color: 'text' });
  if (model.sub) K.text(model.sub, K.PADX, Math.min(K.bottom, y + 22), { size: 12.5 });
  return K.finish([{ x: K.PADX + 40, y, title: '', rows: [K.row(model.series[0], t), { name: model.from === 1 ? 'Row' : 'Rows', value: String(model.from) }], box: [0, K.top, K.W, h], mark: () => {} }]);
}

function numtrend(K) {
  const { model, el } = K;
  const [s] = model.series;
  const t = K.fmt(model.value);
  const h = K.bottom - K.top;
  const size = sized(K, t, Math.min(60, h * 0.36), K.W - K.PADX * 2);
  const show = labelFormat(model.labels, true);
  let y = K.top + size * 0.86;
  if (K.bare) { y = K.top + 16; el('rect', { x: K.PADX, y: K.top, width: K.W * 0.45, height: 14, rx: 4 }, { fill: K.css('text'), 'fill-opacity': 0.75 }); }
  K.text(t, K.PADX, y, { size, weight: 600, color: 'text' });
  if (model.before != null) {
    const d = +(model.value - model.before).toPrecision(12);
    const p = model.before ? ` (${pct0.format(Math.abs(d / model.before))})` : '';
    y += 21;
    // An arrow and a sign say which way: whether up is good is for the reader to know.
    K.text(`${d > 0 ? '\u25b2 +' : d < 0 ? '\u25bc ' : ''}${d ? K.fmt(d) + p : 'No change'} from ${show(model.beforeAt)}`, K.PADX, y, { size: 12.5 });
  } else { y += 21; K.text(show(model.at), K.PADX, y, { size: 12.5 }); }
  const y0 = y + 14;
  const y1 = K.bottom - 4;
  const v = s.values.map((n, i) => [i, n]).filter(([, n]) => n != null);
  if (y1 - y0 < 18 || v.length < 2) return K.finish([]);
  const lo = Math.min(...v.map((q) => q[1]));
  const hi = Math.max(...v.map((q) => q[1]));
  const x = (i) => K.PADX + 4 + ((K.W - K.PADX * 2 - 10) * i) / Math.max(1, model.labels.length - 1);
  const yy = (n) => y1 - ((n - lo) / (hi - lo || 1)) * (y1 - y0);
  const p = v.map(([i, n]) => [x(i), yy(n)]);
  el('path', { d: `${linePath(p)}L${p[p.length - 1][0].toFixed(1)} ${K.bottom}L${p[0][0].toFixed(1)} ${K.bottom}Z` }, { fill: K.styleOf(s).color, 'fill-opacity': 0.12 });
  el('path', { d: linePath(p) }, { fill: 'none', stroke: K.styleOf(s).color, 'stroke-width': 2, 'stroke-linejoin': 'round' });
  K.dot(s, ...p[p.length - 1], 4.5, K.svg);
  return K.finish(v.map(([i, n], j) => ({ x: p[j][0], y: p[j][1], title: show(model.labels[i]), rows: [K.row(s, K.fmt(n))], mark: (over) => K.dot(s, ...p[j], 5.5, over) })), { near: 60 });
}

function tiles(K) {
  const { model, el } = K;
  const [s] = model.series;
  const n = model.labels.length;
  const show = labelFormat(model.labels, true);
  const w = K.W - K.PADX * 2;
  const h = K.bottom - K.top;
  const gap = K.bare ? 5 : 10;
  const cols = Math.max(1, Math.min(n, Math.round(Math.sqrt((n * w) / (h * 1.9)))));
  const rows = Math.ceil(n / cols);
  const cw = (w - gap * (cols - 1)) / cols;
  const ch = (h - gap * (rows - 1)) / rows;
  const texts = s.values.map((v) => K.fmt(v));
  const size = Math.min(30, ch * 0.42, ...texts.map((t) => sized(K, t, 30, cw - 24)));
  return K.finish(model.labels.map((l, i) => {
    const x = K.PADX + (i % cols) * (cw + gap);
    const y = K.top + Math.floor(i / cols) * (ch + gap);
    el('rect', { x: x + 0.5, y: y + 0.5, width: cw - 1, height: ch - 1, rx: 9 }, { fill: K.css('text'), 'fill-opacity': 0.035, stroke: K.css('border') });
    if (K.bare) el('rect', { x: x + 7, y: y + ch / 2 - 4, width: cw * 0.5, height: 8, rx: 3 }, { fill: K.shade(100) });
    const mid = y + ch / 2;
    K.text(texts[i], x + 12, mid + (ch > 44 ? size * 0.05 : size * 0.35), { size, weight: 600, color: 'text' });
    if (ch > 44) K.text(K.fit(show(l), cw - 24, 12), x + 12, mid + size * 0.05 + 18, { size: 12, full: show(l) });
    return { x: x + cw / 2, y: mid, title: show(l), rows: [K.row(s, texts[i])], box: [x, y, cw, ch] };
  }));
}

function gauge(K) {
  const { model, el } = K;
  const [s] = model.series;
  const ring = model.kind === 'ring';
  const h = K.bottom - K.top;
  const part = Math.max(0, model.goal ? model.value / model.goal : 0);
  const R = ring ? Math.min(h / 2 - 2, K.W / 2 - K.PADX, 130) : Math.min((h - (K.bare ? 4 : 26)) / 1.1, K.W / 2 - K.PADX, 190);
  const cx = K.W / 2;
  const cy = ring ? K.top + h / 2 : K.top + (h - (K.bare ? 0 : 20)) / 2 + R / 2;
  const w = Math.max(8, Math.min(24, R * 0.2));
  const a0 = ring ? 0 : -Math.PI / 2;
  const span = ring ? TAU : Math.PI;
  el('path', { d: arcPath(cx, cy, R - w, R, a0, a0 + span) }, { fill: K.css('text'), 'fill-opacity': 0.08 });
  if (part > 0) el('path', { d: arcPath(cx, cy, R - w, R, a0, a0 + Math.max(0.02, Math.min(1, part) * span)) }, { fill: K.styleOf(s).color });
  const t = K.fmt(model.value);
  const inner = (R - w) * 2;
  const size = sized(K, t, ring ? R * 0.42 : R * 0.36, inner * 0.76);
  if (ring) {
    K.text(share(part), cx, cy + 4, { size: sized(K, share(part), R * 0.46, inner * 0.7), weight: 600, anchor: 'middle', color: 'text' });
    K.text(K.fit(`${t} of ${K.fmt(model.goal)}`, inner * 0.86, 12), cx, cy + Math.max(20, R * 0.24), { size: 12, anchor: 'middle' });
  } else {
    K.text(t, cx, cy - 6, { size, weight: 600, anchor: 'middle', color: 'text' });
    K.text(`${share(part)} of ${K.fmt(model.goal)}`, cx, cy + 16, { size: 12.5, anchor: 'middle' });
  }
  return K.finish([{ x: cx, y: cy - (ring ? 0 : R / 2), title: '', rows: [K.row(s, t), { name: 'Goal', value: K.fmt(model.goal) }, { name: 'Reached', value: share(part) }], test: (px, py) => Math.hypot(px - cx, py - cy) <= R + 4, mark: () => {} }]);
}

function progress(K) {
  const { model, el } = K;
  const [s] = model.series;
  const show = labelFormat(model.labels, true);
  const h = K.bottom - K.top;
  const n = K.fitRows(model.labels.length, h, 34);
  const rh = Math.min(h / n, K.bare ? 99 : 58);
  const w = K.W - K.PADX * 2;
  const bh = K.bare ? Math.min(7, rh * 0.5) : Math.max(6, Math.min(10, rh * 0.2));
  return K.finish(model.labels.slice(0, n).map((l, i) => {
    const y = K.top + rh * i;
    const v = s.values[i] || 0;
    const part = Math.max(0, model.goal ? v / model.goal : 0);
    const by = K.bare ? y + (rh - bh) / 2 : y + 21;
    const val = `${K.fmt(s.values[i])} · ${share(part)}`;
    K.text(K.fit(show(l), w - K.tw(val, 12) - 14, 12.5), K.PADX, y + 13, { size: 12.5, color: 'text', full: show(l) });
    K.text(val, K.W - K.PADX, y + 13, { size: 12, anchor: 'end' });
    el('rect', { x: K.PADX, y: by, width: w, height: bh, rx: bh / 2 }, { fill: K.css('text'), 'fill-opacity': 0.08 });
    if (part > 0) el('rect', { x: K.PADX, y: by, width: Math.max(bh, Math.min(1, part) * w), height: bh, rx: bh / 2 }, { fill: K.styleOf(s).fill });
    return { x: K.PADX + Math.min(1, part) * w, y: by, title: show(l), rows: [K.row(s, K.fmt(s.values[i])), { name: 'Goal', value: fmtValue(model.goal, model.unit) }], box: [K.PADX - 6, y, w + 12, rh] };
  }));
}

export const SHAPES = {
  pie, donut: pie, half: pie, rose, strip, waffle, treemap, packed, radar, radial, heat, calendar, funnel, pyramid: funnel, sankey, number, numtrend, tiles, gauge, ring: gauge, progress,
};
