import { icon } from './icons.js';

/** Small element builder: h('div', { class: 'x', onclick: fn }, child, 'text'). */
export function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
      else if (k === 'text') e.textContent = v;
      else if (k === 'value') e.value = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return e;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
export function svgEl(tag, attrs = {}) {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

/** Grow a textarea to fit its text without making the page jump. */
export function autosize(ta) {
  if (!ta || !ta.isConnected || ta.tagName !== 'TEXTAREA') return; // rich-text fields grow on their own
  const sc = ta.closest('.tidy-scroll');
  const top = sc ? sc.scrollTop : 0;
  ta.style.height = 'auto';
  ta.style.height = `${ta.scrollHeight}px`;
  if (sc && sc.scrollTop !== top) sc.scrollTop = top;
}

export function autosizeIn(root) {
  root.querySelectorAll('textarea').forEach(autosize);
}

/** Focus a textarea and put the caret at 'start', 'end' or a character offset. */
export function focusTA(ta, where = 'end') {
  if (!ta) return;
  ta.focus({ preventScroll: true });
  const n = where === 'start' ? 0 : typeof where === 'number' ? Math.min(where, ta.value.length) : ta.value.length;
  ta.setSelectionRange(n, n);
  const r = ta.getBoundingClientRect();
  if (r.bottom > window.innerHeight || r.top < 0) ta.scrollIntoView({ block: 'nearest' });
}

export function iconBtn(name, label, onclick, cls = '') {
  return h('button', { class: `ibtn ${cls}`.trim(), 'aria-label': label, title: label, onclick }, icon(name, 16));
}

export function fmtTime(s) {
  if (!Number.isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60);
  const ss = Math.floor(s % 60);
  return `${m}:${String(ss).padStart(2, '0')}`;
}

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const round1 = (v) => Math.round(v * 10) / 10;
