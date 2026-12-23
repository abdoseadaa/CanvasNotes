'use strict';

// Makes a drawing a model wrote safe to keep and show: known shapes and
// attributes only, no scripts, no styles that load anything, nothing from
// outside the file. The result is rebuilt from what was read, so anything
// not understood here is left out. No imports: tools/test-pictures.mjs loads it.

const TAGS = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'defs', 'linearGradient', 'radialGradient',
  'stop', 'clipPath', 'mask', 'use', 'symbol', 'pattern', 'text', 'tspan', 'title', 'desc', 'filter', 'feGaussianBlur', 'feOffset', 'feMerge',
  'feMergeNode', 'feFlood', 'feComposite', 'feBlend', 'feColorMatrix', 'feDropShadow', 'feMorphology']);

const ATTRS = new Set(['id', 'd', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'fx', 'fy', 'fr', 'width', 'height', 'points', 'transform',
  'viewBox', 'preserveAspectRatio', 'fill', 'fill-opacity', 'fill-rule', 'clip-rule', 'clip-path', 'mask', 'filter', 'stroke', 'stroke-width',
  'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset', 'paint-order', 'opacity',
  'offset', 'stop-color', 'stop-opacity', 'gradientUnits', 'gradientTransform', 'spreadMethod', 'clipPathUnits', 'maskUnits', 'maskContentUnits',
  'patternUnits', 'patternContentUnits', 'patternTransform', 'filterUnits', 'primitiveUnits', 'href', 'font-family', 'font-size', 'font-weight', 'font-style',
  'text-anchor', 'dominant-baseline', 'letter-spacing', 'dx', 'dy', 'textLength', 'in', 'in2', 'result', 'stdDeviation', 'mode', 'operator', 'type',
  'values', 'k1', 'k2', 'k3', 'k4', 'radius', 'flood-color', 'flood-opacity', 'color', 'display', 'visibility', 'mix-blend-mode', 'style']);

const MAX_TAGS = 4000;
const MAX_USES = 200;
const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<![^>]*>|<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
const ATTR = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** Bare & becomes &amp;; only the entities XML itself knows are kept. */
const amp = (s) => s.replace(/&(?!(?:amp|lt|gt|quot|apos|#\d{1,7}|#x[\da-f]{1,6});)/gi, '&amp;');
const plain = (s) => amp(s).replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** url(...) may only point inside the drawing, and CSS may not import or escape anything. */
function safeValue(name, v) {
  if (/&#|\\|@|javascript:|expression/i.test(v)) return false;
  const left = v.replace(/url\(\s*(['"]?|&quot;|&apos;)#[\w.:-]+\1\s*\)/gi, '');
  if (/url\s*\(|image\s*\(|image-set|src\s*\(/i.test(left)) return false;
  return name !== 'href' || /^#[\w.:-]+$/.test(v);
}

/**
 * A clean copy of a drawing: { svg, w, h }, or null when there's nothing to draw.
 * size: { w, h } used when the drawing doesn't say.
 */
function safeSvg(source, size) {
  const text = String(source || '');
  const start = text.search(/<svg[\s>]/i);
  if (start < 0) return null;
  const stack = []; // { tag, id }
  let skip = 0; // depth inside something left out
  let out = '';
  let box = null;
  let tags = 0;
  let uses = 0;
  let shapes = 0;
  let last = start;
  TOKEN.lastIndex = start;
  for (let m = TOKEN.exec(text); m; m = TOKEN.exec(text)) {
    const between = text.slice(last, m.index);
    last = TOKEN.lastIndex;
    const top = stack[stack.length - 1];
    if (!skip && top && /^(text|tspan|title|desc)$/.test(top.tag)) out += plain(between);
    const [, end, name, attrs, selfEnd] = m;
    if (!name) continue; // comments, doctypes and the like
    const tag = name.replace(/^svg:/, '');
    if (skip) { if (end) skip--; else if (!selfEnd) skip++; continue; }
    if (end) {
      const at = stack.map((s) => s.tag).lastIndexOf(tag);
      if (at < 0) continue;
      while (stack.length > at) out += `</${stack.pop().tag}>`;
      if (!stack.length) break; // the end of the drawing
      continue;
    }
    if (++tags > MAX_TAGS) return null;
    const under = (t) => stack.some((s) => s.tag === t);
    // A copy of something that itself holds copies can grow without end.
    const nested = tag === 'use' && (++uses > MAX_USES || stack.slice(1).some((s) => s.id) || ['defs', 'symbol', 'pattern', 'mask', 'clipPath'].some(under));
    if (!TAGS.has(tag) || nested || (tag === 'svg' && stack.length)) { if (!selfEnd) skip = 1; continue; }
    const keep = {};
    for (const [, key, a, b] of attrs.matchAll(ATTR)) {
      const k = key === 'xlink:href' ? 'href' : key;
      const v = amp((a ?? b).trim());
      if (!ATTRS.has(k) || k in keep || !safeValue(k, v)) continue;
      if (under('pattern') && /url\(/i.test(v)) continue;
      if (under('mask') && k === 'mask') continue;
      keep[k] = v.replace(/"/g, '&quot;').replace(/</g, '&lt;');
    }
    if (tag === 'svg') {
      const nums = (keep.viewBox || '').split(/[\s,]+/).map(Number);
      const own = [0, 0, parseFloat(keep.width), parseFloat(keep.height)];
      box = [nums, own, [0, 0, size.w, size.h]].find((b) => b.length === 4 && b.every(Number.isFinite) && b[2] > 0 && b[3] > 0 && Math.max(b[2], b[3]) < 1e5);
      const k = Math.max(size.w, size.h) / Math.max(box[2], box[3]);
      size = { w: Math.max(1, Math.round(box[2] * k)), h: Math.max(1, Math.round(box[3] * k)) };
      out += `<svg xmlns="http://www.w3.org/2000/svg" width="${size.w}" height="${size.h}" viewBox="${box.join(' ')}"${keep.fill ? ` fill="${keep.fill}"` : ''}>`;
      if (selfEnd) return null;
    } else {
      if (/^(path|rect|circle|ellipse|line|polyline|polygon|text|use)$/.test(tag)) shapes++;
      out += `<${tag}${Object.entries(keep).map(([k, v]) => ` ${k}="${v}"`).join('')}${selfEnd ? '/' : ''}>`;
    }
    if (!selfEnd) stack.push({ tag, id: keep.id || '' });
  }
  if (!box || !shapes) return null;
  while (stack.length) out += `</${stack.pop().tag}>`;
  return { svg: out, w: size.w, h: size.h };
}

module.exports = { safeSvg };
