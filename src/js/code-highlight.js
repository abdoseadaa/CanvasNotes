// Colored code for the code block and the PDF export: talks to the worker and
// draws lines. Colors only ever change color, never weight or slant, so the
// colored layer always lines up with the text field on top of it.

import { h } from './dom.js';
import { PLAIN, langFromFile } from './code-langs.js';

const MAX_CHARS = 400000;
const MAX_LINES = 12000;
const MAX_LINE = 5000; // a longer line (minified code) stays plain
const TIMEOUT = 6000;

export const tooBig = (text) => text.length > MAX_CHARS || text.split('\n').length > MAX_LINES;

let worker = null;
let seq = 0;
const waiting = new Map(); // request id -> { resolve, timer }

function stop() {
  if (worker) worker.terminate();
  worker = null;
  for (const w of waiting.values()) { clearTimeout(w.timer); w.resolve(null); }
  waiting.clear();
}

function start() {
  worker = new Worker(new URL('./code-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const w = waiting.get(e.data.id);
    if (!w) return;
    waiting.delete(e.data.id);
    clearTimeout(w.timer);
    w.resolve(e.data);
  };
  worker.onerror = (e) => { console.error('code worker', e.message); stop(); };
}

function ask(req) {
  if (!worker) start();
  return new Promise((resolve) => {
    const id = ++seq;
    // Code that takes this long would only get in the way of other blocks.
    waiting.set(id, { resolve, timer: setTimeout(stop, TIMEOUT) });
    worker.postMessage({ id, ...req });
  });
}

// Last result per item, so redrawing a board doesn't flash and exports know the language.
const known = new Map(); // item id -> { text, want, lang, lines }

function remember(id, res) {
  known.delete(id);
  known.set(id, res);
  if (known.size > 150) known.delete(known.keys().next().value);
}

const wanted = (it) => it.lang || langFromFile(it.name);

/** The result for the item as it is now, if there is one. */
export function cached(it) {
  const k = known.get(it.id);
  return k && k.text === (it.text || '') && k.want === wanted(it) ? k : null;
}

/** The language shown and exported: the chosen one, or what was detected ('' if unknown). */
export function shownLang(it) {
  const want = wanted(it);
  if (want) return want === PLAIN ? '' : want;
  const k = known.get(it.id);
  return k && !k.want && String(it.text || '').trim() ? k.lang : '';
}

/** Resolves with { lang, lines }; lines is null when the code stays plain. */
export async function highlight(it) {
  const hit = cached(it);
  if (hit) return hit;
  const text = it.text || '';
  const want = wanted(it);
  let res = { lang: want === PLAIN ? '' : want, lines: null };
  if (want !== PLAIN && text.trim() && !tooBig(text)) {
    const prev = known.get(it.id);
    const r = await ask({ text, lang: want, prev: prev && !prev.want ? prev.lang : '' });
    if (r) res = { lang: r.lang, lines: r.lines };
  }
  const out = { text, want, ...res };
  remember(it.id, out);
  return out;
}

/** Puts one line of code in an element: text plus colored spans. */
export function drawLine(el, text, toks) {
  if (!toks || !toks.length || text.length > MAX_LINE) { el.textContent = text; return; }
  const out = [];
  let at = 0;
  for (let i = 0; i < toks.length && at < text.length; i += 2) {
    const s = text.slice(at, at + toks[i]);
    at += toks[i];
    out.push(toks[i + 1] ? h('span', { class: `c-${toks[i + 1]}` }, s) : s);
  }
  if (at < text.length) out.push(text.slice(at));
  el.replaceChildren(...out);
}

/** Tokens of a line after an edit in it: what was typed takes the color around it until the worker answers. */
export function shiftTokens(toks, before, after) {
  if (!toks || !toks.length) return null;
  let p = 0;
  while (p < before.length && p < after.length && before[p] === after[p]) p++;
  let gone = 0;
  while (gone < before.length - p && gone < after.length - p && before[before.length - 1 - gone] === after[after.length - 1 - gone]) gone++;
  const cutTo = before.length - gone;
  const add = after.length - gone - p;
  const out = [];
  const push = (n, c) => { if (n > 0) { if (out.length && out[out.length - 1] === c) out[out.length - 2] += n; else out.push(n, c); } };
  let at = 0;
  let added = false;
  for (let i = 0; i < toks.length; i += 2) {
    const end = at + toks[i];
    const c = toks[i + 1];
    push(Math.min(end, p) - at, c);
    if (!added && end >= p) { push(add, c); added = true; }
    push(end - Math.max(at, cutTo), c);
    at = end;
  }
  if (!added) push(add, '');
  return out;
}
