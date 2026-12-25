// Drawings on the page: elements as SVG nodes, and a whole drawing as a still
// picture for cards, thumbnails, exports and versions. The math is in draw-core.js.

import { svgEl } from './dom.js';
import { mediaUrl } from './model.js';
import { partsOf, elsOf, inkBounds, setMeasure, fontOf } from './draw-core.js';

// ---------- measuring text ----------

let g2 = null;
setMeasure((s, el) => {
  if (!g2) g2 = document.createElement('canvas').getContext('2d');
  const fo = fontOf(el);
  g2.font = `${fo.weight} ${(el.fs || 20) * fo.k}px ${fo.css}`;
  const m = g2.measureText(s);
  return { w: m.width, up: m.fontBoundingBoxAscent, down: m.fontBoundingBoxDescent };
});

// ---------- one element ----------

let holes = 0;

/** Where an element's group goes. */
export function placeNode(g, el) {
  g.setAttribute('transform', `translate(${el.x} ${el.y})${el.r ? ` rotate(${(el.r * 180) / Math.PI} ${el.w / 2} ${el.h / 2})` : ''}`);
}

/**
 * An element as a <g>. opts: live (theme colors), noText, href(file) for
 * pictures that must not point into the app.
 */
export function elNode(el, opts = {}) {
  const live = opts.live !== false;
  const g = svgEl('g', { 'data-el': el.id });
  if (el.op != null && el.op < 100) g.setAttribute('opacity', Math.max(0, el.op) / 100);
  placeNode(g, el);
  const paint = (n, k, v) => { if (live && String(v).startsWith('var(')) n.style[k] = v; else n.setAttribute(k, v); };
  let into = g;
  for (const p of partsOf(el, { live, noText: opts.noText })) {
    if (p.hole) {
      // The line stops where its label is.
      const id = `dwh${++holes}`;
      const big = { x: -4000, y: -4000, width: Math.max(1, el.w) + 8000, height: Math.max(1, el.h) + 8000 };
      const m = svgEl('mask', { id, maskUnits: 'userSpaceOnUse', ...big });
      m.append(svgEl('rect', { ...big, fill: '#fff' }), svgEl('rect', { x: p.hole.x, y: p.hole.y, width: p.hole.w, height: p.hole.h, rx: 4, fill: '#000' }));
      into = svgEl('g', { mask: `url(#${id})` });
      g.append(m, into);
    } else if (p.d) {
      const n = svgEl('path', { d: p.d });
      paint(n, 'fill', p.fill || 'none');
      if (p.stroke) {
        paint(n, 'stroke', p.stroke);
        for (const [k, v] of [['stroke-width', p.sw], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round']]) n.setAttribute(k, v);
      }
      if (p.dash) n.setAttribute('stroke-dasharray', p.dash);
      if (p.op) n.setAttribute('stroke-opacity', p.op);
      into.append(n);
    } else if (p.image) {
      const n = svgEl('image', { href: opts.href ? opts.href(p.image) || '' : mediaUrl(p.image), width: p.w, height: p.h, preserveAspectRatio: 'none' });
      g.append(n);
    } else if (p.text) {
      const fo = fontOf(p.el);
      const t = svgEl('text', { 'font-family': fo.css, 'font-size': Math.round((p.el.fs || 20) * fo.k * 100) / 100, 'font-weight': fo.weight, 'text-anchor': p.anchor });
      paint(t, 'fill', p.fill);
      t.setAttribute('xml:space', 'preserve');
      t.style.whiteSpace = 'pre';
      for (const l of p.text) {
        const s = svgEl('tspan', { x: Math.round(l.x * 100) / 100, y: Math.round(l.y * 100) / 100 });
        if (l.rtl) {
          s.setAttribute('direction', 'rtl');
          s.setAttribute('unicode-bidi', 'embed');
          if (p.anchor !== 'middle') s.setAttribute('text-anchor', p.anchor === 'end' ? 'start' : 'end');
        }
        s.textContent = l.s;
        t.append(s);
      }
      g.append(t);
    }
  }
  return g;
}

// ---------- a whole drawing ----------

/**
 * A drawing as an <svg> around everything in it. opts: live, href, pad, els
 * (only these), background (a color).
 */
export function drawingSvgNode(it, opts = {}) {
  const els = opts.els || elsOf(it);
  const b = (els.length && inkBounds(els, opts.pad ?? 8)) || { x: 0, y: 0, w: 640, h: 280 };
  const r = (v) => Math.round(v * 10) / 10;
  const svg = svgEl('svg', { xmlns: 'http://www.w3.org/2000/svg', viewBox: `${r(b.x)} ${r(b.y)} ${r(b.w)} ${r(b.h)}`, width: Math.ceil(b.w), height: Math.ceil(b.h) });
  if (opts.background) svg.append(svgEl('rect', { x: b.x, y: b.y, width: b.w, height: b.h, fill: opts.background }));
  svg.append(...els.map((el) => elNode(el, opts)));
  return svg;
}

const asDataUrl = async (file) => {
  const blob = await (await fetch(mediaUrl(file))).blob();
  return new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = bad; r.readAsDataURL(blob); });
};

/** A standalone SVG file, with its pictures inside. */
export async function drawingFile(it, opts = {}) {
  const els = opts.els || elsOf(it);
  const pics = new Map();
  for (const file of new Set(els.filter((el) => el.t === 'image' && el.file).map((el) => el.file))) pics.set(file, await asDataUrl(file).catch(() => ''));
  return new XMLSerializer().serializeToString(drawingSvgNode(it, { ...opts, els, live: false, href: (f) => pics.get(f) }));
}

/** A PNG of a drawing, twice its size unless that is too large. */
export async function drawingPng(it, opts = {}) {
  const url = URL.createObjectURL(new Blob([await drawingFile(it, { background: '#ffffff', pad: 20, ...opts })], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    await new Promise((ok, bad) => { img.onload = ok; img.onerror = bad; img.src = url; });
    const k = Math.min(2, 8000 / img.width, 8000 / img.height);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.width * k));
    c.height = Math.max(1, Math.round(img.height * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((ok, bad) => c.toBlob((b) => (b ? ok(b) : bad(new Error('No picture'))), 'image/png'));
  } finally { URL.revokeObjectURL(url); }
}
