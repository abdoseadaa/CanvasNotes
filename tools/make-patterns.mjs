// Draws the background patterns into src/patterns/*.svg.
//   node tools/make-patterns.mjs [id ...]
//
// Each file is one seamless tile of line art. The page uses it as a mask, so
// the color comes from the theme. Drawings are packed on a grid that wraps
// around the edges, largest first, by the outline of each drawing.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ART, PATTERNS } from './pattern-art.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'src', 'patterns');
const TILE = 560;
const CELL = 2;
const N = TILE / CELL;
const STROKE = 1.5;

async function lucide(name) {
  const file = path.join(root, 'node_modules', 'lucide', 'dist', 'esm', 'icons', `${name}.mjs`);
  if (!fs.existsSync(file)) return null;
  return (await import(pathToFileURL(file).href)).default;
}

// ---------- outlines ----------

/** Points along a path's outline. */
function flatten(d) {
  const pts = [];
  const t = [];
  for (const m of d.matchAll(/([a-zA-Z])([^a-zA-Z]*)/g)) t.push([m[1], m[2]]);
  let x = 0; let y = 0; let sx = 0; let sy = 0; let px = 0; let py = 0; let prev = '';
  const curve = (x1, y1, x2, y2, x3, y3) => {
    for (let i = 1; i <= 12; i++) {
      const u = i / 12; const v = 1 - u;
      pts.push([v * v * v * x + 3 * v * v * u * x1 + 3 * v * u * u * x2 + u * u * u * x3, v * v * v * y + 3 * v * v * u * y1 + 3 * v * u * u * y2 + u * u * u * y3]);
    }
    px = x2; py = y2; x = x3; y = y3;
  };
  const arc = (rx, ry, rot, large, sweep, ex, ey) => {
    if (!rx || !ry || (x === ex && y === ey)) { x = ex; y = ey; pts.push([x, y]); return; }
    const f = (rot * Math.PI) / 180; const cos = Math.cos(f); const sin = Math.sin(f);
    const dx = (x - ex) / 2; const dy = (y - ey) / 2;
    const a = cos * dx + sin * dy; const b = -sin * dx + cos * dy;
    const l = (a * a) / (rx * rx) + (b * b) / (ry * ry);
    if (l > 1) { rx *= Math.sqrt(l); ry *= Math.sqrt(l); }
    const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (rx * rx * ry * ry - rx * rx * b * b - ry * ry * a * a) / (rx * rx * b * b + ry * ry * a * a)));
    const cxp = (k * rx * b) / ry; const cyp = (-k * ry * a) / rx;
    const cx = cos * cxp - sin * cyp + (x + ex) / 2; const cy = sin * cxp + cos * cyp + (y + ey) / 2;
    const a1 = Math.atan2((b - cyp) / ry, (a - cxp) / rx);
    let da = Math.atan2((-b - cyp) / ry, (-a - cxp) / rx) - a1;
    if (sweep && da < 0) da += 2 * Math.PI; if (!sweep && da > 0) da -= 2 * Math.PI;
    for (let i = 1; i <= 14; i++) {
      const q = a1 + (da * i) / 14;
      pts.push([cx + rx * Math.cos(q) * cos - ry * Math.sin(q) * sin, cy + rx * Math.cos(q) * sin + ry * Math.sin(q) * cos]);
    }
    x = ex; y = ey;
  };
  for (const [cmd, raw] of t) {
    const C = cmd.toUpperCase(); const rel = cmd !== C;
    const n = [];
    if (C === 'A') {
      // Arc flags may be written without separators.
      const re = /\s*,?\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/iy; const flag = /\s*,?\s*([01])/y;
      let i = 0;
      while (i < raw.length) { const q = n.length % 7 === 3 || n.length % 7 === 4 ? flag : re; q.lastIndex = i; const m = q.exec(raw); if (!m) break; n.push(+m[1]); i = q.lastIndex; }
    } else for (const m of raw.matchAll(/[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi)) n.push(+m[0]);
    const ox = () => (rel ? x : 0); const oy = () => (rel ? y : 0);
    if (C === 'Z') { x = sx; y = sy; pts.push([x, y]); }
    if (C === 'M') for (let i = 0; i < n.length; i += 2) { x = ox() + n[i]; y = oy() + n[i + 1]; if (!i) { sx = x; sy = y; } pts.push([x, y]); }
    if (C === 'L') for (let i = 0; i < n.length; i += 2) { x = ox() + n[i]; y = oy() + n[i + 1]; pts.push([x, y]); }
    if (C === 'H') for (const v of n) { x = ox() + v; pts.push([x, y]); }
    if (C === 'V') for (const v of n) { y = oy() + v; pts.push([x, y]); }
    if (C === 'C') for (let i = 0; i < n.length; i += 6) { const a = ox(); const b = oy(); curve(a + n[i], b + n[i + 1], a + n[i + 2], b + n[i + 3], a + n[i + 4], b + n[i + 5]); }
    if (C === 'S') for (let i = 0; i < n.length; i += 4) { const a = ox(); const b = oy(); const s = /[csCS]/.test(prev) || i; curve(s ? 2 * x - px : x, s ? 2 * y - py : y, a + n[i], b + n[i + 1], a + n[i + 2], b + n[i + 3]); }
    if (C === 'Q') for (let i = 0; i < n.length; i += 4) { const a = ox(); const b = oy(); const q1 = a + n[i]; const q2 = b + n[i + 1]; const e1 = a + n[i + 2]; const e2 = b + n[i + 3]; curve(x + (2 * (q1 - x)) / 3, y + (2 * (q2 - y)) / 3, e1 + (2 * (q1 - e1)) / 3, e2 + (2 * (q2 - e2)) / 3, e1, e2); }
    if (C === 'A') for (let i = 0; i + 6 < n.length; i += 7) arc(n[i], n[i + 1], n[i + 2], n[i + 3], n[i + 4], ox() + n[i + 5], oy() + n[i + 6]);
    prev = cmd;
  }
  return pts;
}

function pointsOf([tag, a]) {
  const n = (k) => Number(a[k] || 0);
  if (tag === 'path') return flatten(a.d);
  if (tag === 'line') return [[n('x1'), n('y1')], [n('x2'), n('y2')]];
  if (tag === 'rect') return [[n('x'), n('y')], [n('x') + n('width'), n('y')], [n('x') + n('width'), n('y') + n('height')], [n('x'), n('y') + n('height')]];
  if (tag === 'polyline' || tag === 'polygon') return a.points.trim().split(/\s+|,/).map(Number).reduce((o, v, i, l) => (i % 2 ? [...o, [l[i - 1], v]] : o), []);
  const rx = n('r') || n('rx'); const ry = n('r') || n('ry');
  return Array.from({ length: 20 }, (_x, i) => [n('cx') + rx * Math.cos((i * Math.PI) / 10), n('cy') + ry * Math.sin((i * Math.PI) / 10)]);
}

function hull(pts) {
  const s = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => { const h = []; for (const q of list) { while (h.length > 1 && cross(h[h.length - 2], h[h.length - 1], q) <= 0) h.pop(); h.push(q); } h.pop(); return h; };
  return [...half(s), ...half(s.reverse())];
}

// ---------- packing ----------

function random(seed) {
  let a = seed * 7919;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Grid cells within `gap` of a hull. */
function cellsOf(h, gap) {
  const xs = h.map((q) => q[0]); const ys = h.map((q) => q[1]);
  const res = [];
  for (let y = Math.floor((Math.min(...ys) - gap) / CELL); y <= Math.ceil((Math.max(...ys) + gap) / CELL); y++) {
    for (let x = Math.floor((Math.min(...xs) - gap) / CELL); x <= Math.ceil((Math.max(...xs) + gap) / CELL); x++) {
      const X = x * CELL; const Y = y * CELL;
      let inside = true; let d = Infinity;
      for (let i = 0; i < h.length; i++) {
        const [ax, ay] = h[i]; const [bx, by] = h[(i + 1) % h.length];
        if ((bx - ax) * (Y - ay) - (by - ay) * (X - ax) < 0) inside = false;
        const l = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
        const u = Math.max(0, Math.min(1, ((X - ax) * (bx - ax) + (Y - ay) * (by - ay)) / l));
        d = Math.min(d, Math.hypot(ax + u * (bx - ax) - X, ay + u * (by - ay) - Y));
      }
      if (inside || d <= gap) res.push([x, y]);
    }
  }
  return res;
}

const num = (v) => String(Math.round(v * 100) / 100);
const mod = (v, m) => ((v % m) + m) % m;

const FILL = {
  dot: { r: 2, svg: '<circle r="1.6" fill="#000" stroke="none"/>' },
  ring: { r: 4, svg: '<circle r="3.2"/>' },
  plus: { r: 5, svg: '<path d="M-4 0h8M0-4v8"/>' },
  dash: { r: 4, svg: '<path d="M-3.5 0h7"/>' },
  star: { r: 6, svg: '<path d="M0-5.5L1.4-1.4 5.5 0 1.4 1.4 0 5.5-1.4 1.4-5.5 0-1.4-1.4z"/>' },
  heart: { r: 5, svg: '<path d="M0 4.2C-7-.5-4-5 0-1.8 4-5 7-.5 0 4.2z"/>' },
  petal: { r: 5, svg: '<path d="M-5 0C-2-4.5 2-4.5 5 0 2 4.5-2 4.5-5 0zM-5 0h7"/>' },
  tri: { r: 5, svg: '<path d="M0-4.5L4.4 3.2h-8.8z"/>' },
  square: { r: 5, svg: '<rect x="-3.4" y="-3.4" width="6.8" height="6.8" rx="1"/>' },
  wave: { r: 7, svg: '<path d="M-7 0c2.3-3 4.7-3 7 0s4.7 3 7 0"/>' },
  note: { r: 5, svg: '<circle cx="-1.5" cy="3.4" r="2"/><path d="M.5 3.4v-8l4 1.6"/>' },
};

async function draw(pat) {
  const rnd = random(pat.seed);
  const taken = new Uint8Array(N * N);
  const parts = [];
  const free = (cells, ox, oy) => cells.every(([x, y]) => !taken[mod(y + oy, N) * N + mod(x + ox, N)]);
  const take = (cells, ox, oy) => cells.forEach(([x, y]) => { taken[mod(y + oy, N) * N + mod(x + ox, N)] = 1; });
  /** The same drawing again on the other side of every edge it crosses. */
  const put = (x, y, reach, inner, tail) => {
    for (const dx of [-TILE, 0, TILE]) for (const dy of [-TILE, 0, TILE]) {
      const X = x + dx; const Y = y + dy;
      if (X + reach > 0 && X - reach < TILE && Y + reach > 0 && Y - reach < TILE) parts.push(`<g transform="translate(${num(X)} ${num(Y)})${tail}">${inner}</g>`);
    }
  };
  const last = [];

  async function place(name, size, gap, tries) {
    const nodes = ART[name] || await lucide(name);
    if (!nodes) { console.warn(`${pat.id}: no drawing called ${name}`); return true; }
    const box = ART[name] ? 100 : 24;
    const s = size / box;
    const tilt = (rnd() - 0.5) * (ART[name] ? 36 : 56);
    const f = (tilt * Math.PI) / 180;
    const h = hull(nodes.flatMap(pointsOf).map(([x, y]) => {
      const X = (x - box / 2) * s; const Y = (y - box / 2) * s;
      return [X * Math.cos(f) - Y * Math.sin(f), X * Math.sin(f) + Y * Math.cos(f)];
    }));
    const own = cellsOf(h, 1); const near = cellsOf(h, gap);
    for (let i = 0; i < tries; i++) {
      const ox = Math.floor(rnd() * N); const oy = Math.floor(rnd() * N);
      const X = ox * CELL; const Y = oy * CELL;
      const wrap = (d) => Math.min(Math.abs(d), TILE - Math.abs(d));
      // Two of the same kind never sit side by side.
      if (last.some((l) => l.name === name && Math.hypot(wrap(l.X - X), wrap(l.Y - Y)) < TILE * (i < tries * 0.7 ? 0.34 : 0.22))) continue;
      if (!free(near, ox, oy)) continue;
      take(own, ox, oy);
      last.push({ name, X, Y });
      const inner = nodes.map(([tag, a]) => `<${tag} ${Object.entries(a).filter(([k, v]) => k !== 'key' && !(k === 'rx' && !v)).map(([k, v]) => `${k}="${v}"`).join(' ')}/>`).join('');
      put(X, Y, size * 0.8, inner, ` rotate(${num(tilt)}) scale(${num(s)}) translate(${-box / 2} ${-box / 2})" stroke-width="${num(STROKE / s)}`);
      return true;
    }
    return false;
  }

  const bigs = pat.big.length < 4 ? [...pat.big, ...pat.big].slice(0, 5) : [...pat.big, pat.big[0]].slice(0, 6);
  for (const name of bigs) await place(name, 104 + rnd() * 22, 7, 5000);
  for (const name of [...pat.mid, ...pat.mid, ...pat.mid]) await place(name, 38 + rnd() * 14, 6, 2500);
  for (let i = 0; i < 60; i++) await place(pat.small[i % pat.small.length], 18 + rnd() * 7, 5, 500);
  for (let i = 0; i < 220; i++) {
    const m = FILL[pat.fill[i % pat.fill.length]];
    const cells = cellsOf(Array.from({ length: 8 }, (_x, k) => [m.r * Math.cos((k * Math.PI) / 4), m.r * Math.sin((k * Math.PI) / 4)]), 5);
    for (let k = 0; k < 120; k++) {
      const ox = Math.floor(rnd() * N); const oy = Math.floor(rnd() * N);
      if (!free(cells, ox, oy)) continue;
      take(cells, ox, oy);
      put(ox * CELL, oy * CELL, m.r + 2, m.svg, ` rotate(${num(rnd() * 90 - 45)})`);
      break;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${TILE}" height="${TILE}" viewBox="0 0 ${TILE} ${TILE}" fill="none" stroke="#000" stroke-width="${STROKE}" stroke-linecap="round" stroke-linejoin="round">${parts.join('')}</svg>\n`;
}

fs.mkdirSync(out, { recursive: true });
const only = process.argv.slice(2);
for (const pat of PATTERNS.filter((q) => !only.length || only.includes(q.id))) {
  const svg = await draw(pat);
  fs.writeFileSync(path.join(out, `${pat.id}.svg`), svg);
  console.log(`${pat.id.padEnd(12)} ${Math.round(svg.length / 1024)} KB  ${(svg.match(/<g /g) || []).length} drawings`);
}
