// Rich text for text blocks, sticky notes and checklist rows.
//
// Content is modelled as a flat list of segments:
//   { t: 'text', text, m: { href, color, mark, code, b, i, u, s } }
//   { t: 'br' }                         a line break
//   { t: 'board', id, title, item }     a link to another board, or to a drawing (item) on any board (an atomic chip)
// Everything goes through segments: parsing stored HTML, parsing pasted HTML,
// reading the live editor and every formatting command. Rendering segments
// always gives the same small, canonical HTML, which is also what is stored in
// `it.html`. `it.text` (plain text) is always kept in sync with it.
//
// Items without html render from their text, and html that no longer matches
// the text (because something else changed `it.text`) is ignored, so old
// boards and other features that only know about plain text keep working.

import { h } from './dom.js';
import { icon } from './icons.js';
import { api, emit, viewIcon } from './api.js';
import { parseVideo } from './model.js';
import { replaceTags } from './html-text.js';
import { toast } from './ui.js';
import { drawingName } from './draw-core.js';

export const TEXT_COLORS = ['gray', 'red', 'orange', 'green', 'blue', 'purple'];
const MARKS = ['href', 'color', 'mark', 'code', 'b', 'i', 'u', 's'];
const DROP = new Set(['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'template', 'noscript', 'head',
  'title', 'meta', 'link', 'img', 'input', 'button', 'select', 'textarea', 'video', 'audio', 'canvas', 'picture',
  'source', 'form', 'frame', 'frameset', 'applet', 'base', 'option']);
const BLOCK = new Set(['p', 'div', 'li', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'tr',
  'table', 'tbody', 'thead', 'section', 'article', 'header', 'footer', 'dl', 'dt', 'dd', 'hr', 'figure',
  'figcaption', 'address', 'aside', 'nav', 'main', 'details', 'summary']);
const validId = (id) => typeof id === 'string' && /^[\w-]{1,64}$/.test(id);

// ---------- links ----------

/** A safe http(s) link, or null. Bare domains get https:// in front. */
export function safeHref(v) {
  let s = String(v || '').trim();
  if (!s || s.length > 2000) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) {
    if (/^(www\.)?[\w-]+(\.[\w-]+)+([/?#:].*)?$/i.test(s) && !/\s/.test(s)) s = `https://${s}`;
    else return null;
  }
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch { return null; }
}

// ---------- parsing ----------

/**
 * Reads a DOM tree into segments. mode:
 *   'paste'  HTML from the clipboard: whitespace collapses, blocks become lines
 *   'store'  our own stored HTML, or the live editor: newlines are line breaks
 */
function parseTree(root, mode) {
  const out = [];
  const walk = (node, marks, pre) => {
    for (let n = node.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3) {
        let t = n.data.replace(/\u200B|\uFEFF/g, '').replace(/\u00A0/g, ' ');
        if (mode === 'paste' && !pre) t = t.replace(/[\t\n\r ]+/g, ' ');
        else t = t.replace(/\r\n?/g, '\n');
        const lines = t.split('\n');
        lines.forEach((ln, i) => {
          if (i) out.push({ t: 'br' });
          if (ln) out.push({ t: 'text', text: ln, m: { ...marks } });
        });
        continue;
      }
      if (n.nodeType !== 1) continue;
      const tag = n.localName;
      if (DROP.has(tag)) continue;
      if (tag === 'br') { out.push({ t: 'br' }); continue; }
      if (tag === 'a' && n.hasAttribute('data-board')) {
        const id = n.getAttribute('data-board');
        const title = (n.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200);
        const item = n.getAttribute('data-item'); // a drawing on that board
        if (validId(id)) out.push({ t: 'board', id, title: title || 'Untitled', ...(item && validId(item) ? { item } : {}) });
        continue;
      }
      const m = { ...marks };
      if (tag === 'b' || tag === 'strong') m.b = 1;
      else if (tag === 'i' || tag === 'em') m.i = 1;
      else if (tag === 'u' || tag === 'ins') m.u = 1;
      else if (tag === 's' || tag === 'strike' || tag === 'del') m.s = 1;
      else if (tag === 'code' || tag === 'kbd' || tag === 'samp') m.code = 1;
      else if (tag === 'mark') m.mark = 1;
      else if (tag === 'a') { const href = safeHref(n.getAttribute('href')); if (href) m.href = href; }
      const col = n.getAttribute('data-color');
      if (col && TEXT_COLORS.includes(col)) m.color = col;
      if (mode === 'paste' && n.style) {
        const st = n.style;
        const fw = st.fontWeight;
        if (fw === 'bold' || fw === 'bolder' || +fw >= 600) m.b = 1;
        else if (fw === 'normal' || fw === 'lighter' || (+fw && +fw < 600)) delete m.b;
        if (st.fontStyle === 'italic' || st.fontStyle === 'oblique') m.i = 1;
        else if (st.fontStyle === 'normal') delete m.i;
        const td = `${st.textDecorationLine || ''} ${st.textDecoration || ''}`;
        if (/underline/.test(td)) m.u = 1;
        if (/line-through/.test(td)) m.s = 1;
      }
      const block = mode === 'paste' && BLOCK.has(tag);
      if (block) out.push({ t: 'blk' });
      walk(n, m, pre || tag === 'pre');
      if (block) out.push({ t: 'blk' });
    }
  };
  walk(root, {}, false);
  // Block edges become single line breaks.
  const res = [];
  for (const s of out) {
    if (s.t !== 'blk') { res.push(s); continue; }
    const last = res[res.length - 1];
    if (last && last.t !== 'br' && last.t !== 'blk') res.push({ t: 'blk' });
  }
  return tidy(res.map((s) => (s.t === 'blk' ? { t: 'br' } : s)), mode === 'paste');
}

/** Merges neighbours with the same marks and drops empties. */
function tidy(segs, trimBreaks = false) {
  const out = [];
  for (const s of segs) {
    if (s.t === 'text') {
      if (!s.text) continue;
      const last = out[out.length - 1];
      if (last && last.t === 'text' && markKey(last.m) === markKey(s.m)) { last.text += s.text; continue; }
      out.push({ t: 'text', text: s.text, m: { ...s.m } });
    } else out.push({ ...s });
  }
  if (trimBreaks) {
    while (out.length && out[0].t === 'br') out.shift();
    while (out.length && out[out.length - 1].t === 'br') out.pop();
  }
  return out;
}

const markKey = (m) => MARKS.map((k) => (m && m[k] ? `${k}=${m[k]}` : '')).join('|');

function parseHTML(html, mode = 'store') {
  // The parsed document is inert and only read by the allowlist walk above.
  // Dropping on* handlers first just keeps the CSP from logging violations.
  const src = replaceTags(String(html || ''), (tag) => tag.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, ''));
  const doc = new DOMParser().parseFromString(`<body>${src}</body>`, 'text/html');
  return parseTree(doc.body, mode);
}

function textSegs(text) {
  const out = [];
  String(text || '').replace(/\r\n?/g, '\n').split('\n').forEach((ln, i) => {
    if (i) out.push({ t: 'br' });
    if (ln) out.push({ t: 'text', text: ln, m: {} });
  });
  return out;
}

// ---------- segments ----------

const segLen = (s) => (s.t === 'text' ? s.text.length : s.t === 'br' ? 1 : s.title.length);
const segText = (s) => (s.t === 'text' ? s.text : s.t === 'br' ? '\n' : s.title);
export const segsText = (segs) => segs.map(segText).join('');
const segsLen = (segs) => segs.reduce((n, s) => n + segLen(s), 0);

/** Splits segments so a boundary falls at `off`; returns the index of the first segment after it. */
function cut(segs, off) {
  let pos = 0;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const len = segLen(s);
    if (off <= pos) return i;
    if (off < pos + len) {
      if (s.t !== 'text') return i + 1; // can't split a chip
      const k = off - pos;
      segs.splice(i, 1, { ...s, text: s.text.slice(0, k), m: { ...s.m } }, { ...s, text: s.text.slice(k), m: { ...s.m } });
      return i + 1;
    }
    pos += len;
  }
  return segs.length;
}

const clone = (segs) => segs.map((s) => (s.t === 'text' ? { ...s, m: { ...s.m } } : { ...s }));

/** Copies segs and cuts them at a and b; c[i..j) is the range [a, b). */
function span(segs, a, b = Infinity) {
  const c = clone(segs);
  const i = cut(c, a);
  const j = b === Infinity ? c.length : Math.max(i, cut(c, b));
  return { c, i, j };
}

function slice(segs, a, b = Infinity) {
  const { c, i, j } = span(segs, a, b);
  return c.slice(i, j);
}

function splice(segs, a, b, insert = []) {
  const { c, i, j } = span(segs, a, b);
  c.splice(i, j - i, ...clone(insert));
  return tidy(c);
}

/** Sets (value) or clears (null) a mark on [a, b). */
function setMark(segs, a, b, key, value) {
  const { c, i, j } = span(segs, a, b);
  for (let k = i; k < j; k++) {
    if (c[k].t !== 'text') continue;
    if (value == null) delete c[k].m[key]; else c[k].m[key] = value;
  }
  return tidy(c);
}

function textSegsIn(segs, a, b) {
  const { c, i, j } = span(segs, a, b);
  return c.slice(i, j).filter((s) => s.t === 'text');
}

function hasAll(segs, a, b, key, value) {
  const ts = textSegsIn(segs, a, b);
  return ts.length > 0 && ts.every((s) => (value == null || value === 1 ? !!s.m[key] : s.m[key] === value));
}

/** Marks of the text just before `off` (or just after it at the start of a line). */
function marksAt(segs, off) {
  let pos = 0;
  let prev = null;
  for (const s of segs) {
    const len = segLen(s);
    if (off > pos && off <= pos + len) return s.t === 'text' ? { ...s.m } : {};
    if (off === 0 && pos === 0 && s.t === 'text') return { ...s.m };
    pos += len;
    prev = s;
  }
  return prev && prev.t === 'text' && off >= pos ? { ...prev.m } : {};
}

/** The [start, end) of the run of text around `off` that has mark `key` = value. */
function markExtent(segs, off, key) {
  let pos = 0;
  const runs = segs.map((s) => { const r = { s, a: pos, b: pos + segLen(s) }; pos = r.b; return r; });
  let k = runs.findIndex((r) => r.s.t === 'text' && r.s.m[key] && off >= r.a && off <= r.b);
  if (k < 0) return null;
  const v = runs[k].s.m[key];
  let i = k;
  let j = k;
  while (i > 0 && runs[i - 1].s.t === 'text' && runs[i - 1].s.m[key] === v) i--;
  while (j < runs.length - 1 && runs[j + 1].s.t === 'text' && runs[j + 1].s.m[key] === v) j++;
  return { a: runs[i].a, b: runs[j].b, value: v };
}

// ---------- rendering ----------

function boardMeta(id) {
  const lib = api.library();
  return lib && Array.isArray(lib.boards) ? lib.boards.find((b) => b.id === id) : null;
}

function markEl(k, v, live) {
  switch (k) {
    case 'href': return h('a', { href: v, title: live ? `${v}\nCtrl+click to open` : null, rel: live ? 'noreferrer' : null });
    case 'color': return h('span', { 'data-color': v });
    case 'mark': return h('mark');
    case 'code': return h('code');
    default: return h(k);
  }
}

/** A mention of a drawing. */
function drawingChip(s, meta) {
  const cur = api.board();
  const here = cur && cur.id === s.id ? cur.items.find((x) => x.id === s.item && x.type === 'drawing') : null;
  const broken = (!meta && !!api.library()) || (cur && cur.id === s.id && !here);
  const title = here ? drawingName(here, cur.items) : s.title;
  return h('a', { class: `rt-board rt-drawing${broken ? ' broken' : ''}`, 'data-board': s.id, 'data-item': s.item, contenteditable: 'false', title: broken ? 'This drawing was deleted' : `Open "${title}"` },
    icon('pencil', 13), h('span', {}, title));
}

function chipEl(s, live) {
  if (!live) return h('a', { 'data-board': s.id, 'data-item': s.item || null }, s.title);
  const meta = boardMeta(s.id);
  if (s.item) return drawingChip(s, meta);
  // Pages without the library (the export page) can't tell, so keep the stored title.
  const broken = !meta && !!api.library();
  const title = meta ? (meta.title || 'Untitled') : s.title;
  return h('a', {
    class: `rt-board${broken ? ' broken' : ''}`,
    'data-board': s.id,
    contenteditable: 'false',
    title: broken ? 'This board was deleted' : `Open "${title}"`,
  }, icon(broken ? 'file-x' : viewIcon(meta && meta.mode), 13), h('span', {}, title));
}

function build(segs, live) {
  const frag = document.createDocumentFragment();
  const stack = [];
  const top = () => (stack.length ? stack[stack.length - 1].el : frag);
  for (const s of segs) {
    const want = s.t === 'text' ? MARKS.filter((k) => s.m[k]).map((k) => [k, s.m[k]]) : [];
    let i = 0;
    while (i < stack.length && i < want.length && stack[i].k === want[i][0] && stack[i].v === want[i][1]) i++;
    stack.length = i;
    for (; i < want.length; i++) {
      const el = markEl(want[i][0], want[i][1], live);
      top().append(el);
      stack.push({ k: want[i][0], v: want[i][1], el });
    }
    if (s.t === 'text') top().append(document.createTextNode(s.text));
    else if (s.t === 'br') top().append(document.createElement('br'));
    else if (s.t === 'board') top().append(chipEl(s, live));
  }
  return frag;
}

function serialize(segs) {
  const d = document.createElement('div');
  d.append(build(segs, false));
  return d.innerHTML;
}

/** Stored form: html is null when there is no formatting at all. */
export function toStored(segs) {
  const plain = segs.every((s) => s.t === 'br' || (s.t === 'text' && !MARKS.some((k) => s.m[k])));
  return { text: segsText(segs), html: plain ? null : serialize(segs) };
}

/** Segments for an item's content, falling back to text if html is stale. */
export function contentSegs(html, text) {
  if (html) {
    const segs = parseHTML(html, 'store');
    if (text == null || segsText(segs) === String(text)) return segs;
  }
  return textSegs(text);
}

/** Writes { text, html } onto an item or checklist row. */
export function setRich(obj, v) {
  obj.text = v.text;
  if (v.html) obj.html = v.html; else delete obj.html;
}

/** Sanitizes any HTML to our allowlist. */
export function sanitizeHTML(html) { return serialize(parseHTML(html, 'paste')); }

export function htmlToText(html) { return segsText(parseHTML(html, 'store')); }

/** Content of a followed by b, e.g. when merging two lines. */
/** Segments without line breaks or spaces at either end. */
function trimEnds(segs) {
  const s = tidy(segs);
  for (;;) {
    const f = s[0];
    if (f && f.t === 'br') { s.shift(); continue; }
    if (f && f.t === 'text') { const t = f.text.replace(/^\s+/, ''); if (!t) { s.shift(); continue; } f.text = t; }
    break;
  }
  for (;;) {
    const l = s[s.length - 1];
    if (l && l.t === 'br') { s.pop(); continue; }
    if (l && l.t === 'text') { const t = l.text.trimEnd(); if (!t) { s.pop(); continue; } l.text = t; }
    break;
  }
  return s;
}

export function joinContent(a, b) {
  return toStored(tidy([...contentSegs(a.html, a.text), ...contentSegs(b.html, b.text)]));
}

// ---------- live DOM positions ----------

function units(root) {
  const out = [];
  const walk = (node) => {
    for (let n = node.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3) out.push({ node: n, kind: 'text', len: n.data.length });
      else if (n.nodeType === 1) {
        if (n.localName === 'br') out.push({ node: n, kind: 'br', len: 1 });
        else if (n.localName === 'a' && n.hasAttribute('data-board')) out.push({ node: n, kind: 'chip', len: (n.textContent || '').replace(/\s+/g, ' ').trim().length || 8 });
        else walk(n);
      }
    }
  };
  walk(root);
  // The last line break only gives an empty last line its height.
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i].kind === 'text' && !out[i].len) continue;
    if (out[i].kind === 'br') out[i].len = 0;
    break;
  }
  return out;
}

function pointToOffset(root, node, offset, us = units(root)) {
  const r = document.createRange();
  r.setStart(root, 0);
  r.setEnd(node, offset);
  let total = 0;
  for (const u of us) {
    if (u.node === node && u.kind === 'text') { total += Math.min(offset, u.len); break; }
    const endPt = u.kind === 'text' ? u.len : u.node.childNodes.length;
    let inside;
    try { inside = r.comparePoint(u.node, endPt) === 0; } catch { inside = false; }
    if (!inside) {
      // A point right after a chip or br sits in its parent.
      if (u.kind !== 'text' && u.node.parentNode === node && [...node.childNodes].indexOf(u.node) < offset) inside = true;
    }
    if (inside) total += u.len; else break;
  }
  return total;
}

function offsetToPoint(root, off, us = units(root)) {
  let rest = Math.max(0, off);
  let last = null;
  for (const u of us) {
    if (u.kind === 'br' && u.len === 0) break;
    if (u.kind === 'text') {
      if (rest <= u.len) return [u.node, rest];
      rest -= u.len;
    } else {
      if (rest === 0) return [u.node.parentNode, [...u.node.parentNode.childNodes].indexOf(u.node)];
      rest -= u.len;
      if (rest < 0) rest = 0;
    }
    last = u;
  }
  if (!last) return [root, 0];
  const p = last.node.parentNode;
  if (last.kind === 'text') return [last.node, last.len];
  return [p, [...p.childNodes].indexOf(last.node) + 1];
}

function getSel(root) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  if (!root.contains(r.startContainer) || !root.contains(r.endContainer)) return null;
  const us = units(root);
  const start = pointToOffset(root, r.startContainer, r.startOffset, us);
  const end = r.collapsed ? start : pointToOffset(root, r.endContainer, r.endOffset, us);
  return { start: Math.min(start, end), end: Math.max(start, end) };
}

function setSel(root, start, end = start) {
  const us = units(root);
  const a = offsetToPoint(root, start, us);
  const b = end === start ? a : offsetToPoint(root, end, us);
  const r = document.createRange();
  r.setStart(a[0], a[1]);
  r.setEnd(b[0], b[1]);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
}

const CANON = new Set(['b', 'i', 'u', 's', 'code', 'mark', 'br']);
function isCanonical(root) {
  for (const el of root.querySelectorAll('*')) {
    const chip = el.closest('a[data-board]');
    if (chip && chip !== el) continue;
    const tag = el.localName;
    if (el.hasAttribute('style')) return false;
    if (CANON.has(tag)) continue;
    if (tag === 'a' && (el.hasAttribute('href') || el.hasAttribute('data-board'))) continue;
    if (tag === 'span' && el.hasAttribute('data-color')) continue;
    return false;
  }
  for (const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); w.nextNode();) {
    if (/[\u200B\uFEFF\u00A0\n\r]/.test(w.currentNode.data)) return false;
  }
  return true;
}

// ---------- tags ----------

const TAG_RE = /(^|[\s(])#([\p{L}\p{N}_-]{1,40})/gu;
const tagHL = typeof Highlight === 'function' && window.CSS && CSS.highlights ? new Highlight() : null;
if (tagHL) CSS.highlights.set('cn-tag', tagHL);
const painted = new Set(); // editors that have tag ranges

// ---------- the editor ----------

let active = null; // editor that has focus

/**
 * Creates a rich-text editor.
 * opts: { html, text, placeholder, className, onChange({ html, text }) }
 * Returns { root, focus(where), caret(), getText(), length(), setContent(html, text),
 *           splitAt(a, b), slice(from), startBoardLink() }.
 */
export function createEditor(opts = {}) {
  const root = h('div', {
    class: `rt ${opts.className || ''}`.trim(),
    contenteditable: 'true',
    spellcheck: 'true',
    role: 'textbox',
    'aria-multiline': 'true',
    'data-placeholder': opts.placeholder || '',
  });
  let undoStack = [];
  let redoStack = [];
  let grouping = false;
  let gTimer = null;
  let pending = null; // { at, m } marks for the next typed text
  let picker = null; // board picker
  let tags = []; // [{ range, tag }]
  let cur = null;

  const ed = { root };
  root.cnEditor = ed;

  const readSegs = () => tidy(parseTree(root, 'store').filter((s, i, a) => !(i === a.length - 1 && s.t === 'br')));

  function render(segs) {
    root.replaceChildren(build(segs, true));
    if (!segs.length || segs[segs.length - 1].t === 'br') root.append(document.createElement('br'));
    afterRender();
  }

  function afterRender() {
    root.classList.toggle('is-empty', !segsText(readSegs()) && !root.querySelector('a[data-board]'));
    paintTags();
  }

  const snap = () => ({ html: serialize(readSegs()), sel: document.activeElement === root ? getSel(root) : null });

  function commit() {
    afterRender();
    if (opts.onChange) opts.onChange(toStored(readSegs()));
  }

  function pushUndo(state) {
    undoStack.push(state);
    if (undoStack.length > 100) undoStack.shift();
    redoStack = [];
  }
  function endGroup() { grouping = false; clearTimeout(gTimer); }

  /** Applies new segments as one undoable step and puts the caret at [a, b]. */
  function apply(segs, a, b = a) {
    endGroup();
    pushUndo(cur || snap());
    render(segs);
    if (a != null) setSel(root, a, b);
    cur = snap();
    commit();
    refreshBar();
  }

  function restore(state) {
    render(parseHTML(state.html, 'store'));
    if (state.sel) setSel(root, state.sel.start, state.sel.end);
    else setSel(root, segsLen(readSegs()));
  }

  function undo() {
    endGroup();
    const s = undoStack.pop();
    if (!s) return;
    redoStack.push(snap());
    restore(s);
    cur = snap();
    commit();
  }
  function redo() {
    endGroup();
    const s = redoStack.pop();
    if (!s) return;
    undoStack.push(snap());
    restore(s);
    cur = snap();
    commit();
  }

  // ---------- formatting ----------

  function toggle(key, value = 1) {
    const sel = getSel(root);
    if (!sel) return;
    const segs = readSegs();
    if (sel.start === sel.end) {
      const base = pending && pending.at === sel.start ? pending.m : marksAt(segs, sel.start);
      const m = { ...base };
      if (m[key] && (value === 1 || m[key] === value)) delete m[key]; else m[key] = value;
      pending = { at: sel.start, m };
      refreshBar();
      return;
    }
    const all = hasAll(segs, sel.start, sel.end, key, value);
    apply(setMark(segs, sel.start, sel.end, key, all ? null : value), sel.start, sel.end);
  }

  function setColor(c) {
    const sel = getSel(root);
    if (!sel) return;
    const segs = readSegs();
    if (sel.start === sel.end) {
      const m = { ...(pending && pending.at === sel.start ? pending.m : marksAt(segs, sel.start)) };
      if (c) m.color = c; else delete m.color;
      pending = { at: sel.start, m };
      return;
    }
    apply(setMark(segs, sel.start, sel.end, 'color', c || null), sel.start, sel.end);
  }

  function clearFormat() {
    const sel = getSel(root);
    if (!sel || sel.start === sel.end) return;
    let segs = readSegs();
    for (const k of MARKS) if (k !== 'href') segs = setMark(segs, sel.start, sel.end, k, null);
    apply(segs, sel.start, sel.end);
  }

  function insert(newSegs, sel = getSel(root) || { start: segsLen(readSegs()), end: segsLen(readSegs()) }) {
    const segs = readSegs();
    const at = sel.start + segsLen(newSegs);
    apply(splice(segs, sel.start, sel.end, newSegs), at);
    return at;
  }

  function lineBreak() {
    const sel = getSel(root);
    if (!sel) return;
    insert([{ t: 'br' }], sel);
  }

  // ---------- links ----------

  function editLink() {
    const sel = getSel(root);
    if (!sel) return;
    const segs = readSegs();
    const ext = markExtent(segs, sel.start, 'href');
    const inLink = ext && (sel.start === sel.end || (sel.start >= ext.a && sel.end <= ext.b));
    const range = window.getSelection().getRangeAt(0);
    let rect = range.getBoundingClientRect();
    if (!rect.width && !rect.height) rect = root.getBoundingClientRect();
    root.cnKeep = true;
    linkPopover(rect, inLink ? ext.value : '', !!inLink, (res) => {
      root.cnKeep = false;
      root.focus({ preventScroll: true });
      setSel(root, sel.start, sel.end);
      if (res == null) return;
      const now = readSegs();
      if (res === false) { apply(setMark(now, ext.a, ext.b, 'href', null), sel.start, sel.end); return; }
      if (inLink) { apply(setMark(now, ext.a, ext.b, 'href', res), ext.b); return; }
      if (sel.start === sel.end) {
        const m = { ...marksAt(now, sel.start), href: res };
        const text = res.replace(/^https?:\/\//, '').replace(/\/$/, '');
        insert([{ t: 'text', text, m }], sel);
        pending = { at: sel.start + text.length, m: { ...m, href: undefined } };
        delete pending.m.href;
        return;
      }
      apply(setMark(now, sel.start, sel.end, 'href', res), sel.end);
    });
  }

  // ---------- inline Markdown ----------

  function inlineMarkdown(data) {
    const sel = getSel(root);
    if (!sel || sel.start !== sel.end) return false;
    const segs = readSegs();
    if (marksAt(segs, sel.start - 1).code && data !== '`') return false;
    const text = segsText(segs);
    const c = sel.start;
    const line = text.slice(0, c).split('\n').pop();
    let m;
    let key;
    let open;
    if (data === '*' && (m = line.match(/(^|[^*])\*\*([^*\n]*[^*\s\n])\*\*$/)) && !/^\s/.test(m[2])) { key = 'b'; open = 2; }
    else if (data === '*' && (m = line.match(/(^|[^*\w])\*([^*\s\n](?:[^*\n]*[^*\s\n])?)\*$/))) { key = 'i'; open = 1; }
    else if (data === '`' && (m = line.match(/(^|[^`])`([^`\n]+)`$/))) { key = 'code'; open = 1; }
    else return false;
    const innerLen = m[2].length;
    const s0 = c - innerLen - open * 2;
    if (marksAt(segs, s0 + open + 1).code && key !== 'code') return false;
    let out = splice(segs, c - open, c);
    out = splice(out, s0, s0 + open);
    out = setMark(out, s0, s0 + innerLen, key, 1);
    const at = s0 + innerLen;
    apply(out, at);
    const after = marksAt(out, at);
    delete after[key];
    pending = { at, m: after };
    return true;
  }

  // ---------- board links ----------

  function openPicker(at) {
    closePicker();
    const r = window.getSelection().rangeCount ? window.getSelection().getRangeAt(0).getBoundingClientRect() : null;
    const rect = r && (r.width || r.height) ? r : root.getBoundingClientRect();
    picker = boardMenu(rect, (b) => pickBoard(b), () => { picker = null; }, root);
    picker.at = at;
    picker.update('');
  }
  function closePicker() { if (picker) { const p = picker; picker = null; p.close(); } }

  function updatePicker() {
    if (!picker) return;
    const sel = getSel(root);
    const text = segsText(readSegs());
    if (!sel || sel.start !== sel.end || sel.start <= picker.at || text[picker.at] !== '@') { closePicker(); return; }
    const q = text.slice(picker.at + 1, sel.start);
    if (q.includes('\n') || q.length > 60 || /\s\s/.test(q)) { closePicker(); return; }
    if (!picker.update(q) && /\s$/.test(q) && !atHooks.some((fn) => fn.keepOpen && fn.keepOpen(q))) closePicker();
  }

  function pickBoard(b) {
    const p = picker;
    closePicker();
    if (!p || !b) return;
    const sel = getSel(root) || { start: p.at + 1, end: p.at + 1 };
    if (b.run) { insert([], { start: p.at, end: Math.max(sel.end, p.at + 1) }); b.run(); return; }
    insert([{ t: 'board', id: b.id, title: b.title || 'Untitled', ...(b.item ? { item: b.item } : {}) }, { t: 'text', text: ' ', m: {} }],
      { start: p.at, end: Math.max(sel.end, p.at + 1) });
  }

  // ---------- tags ----------

  function paintTags() {
    if (tagHL) for (const t of tags) tagHL.delete(t.range);
    tags = [];
    if (!root.isConnected) {
      // Views build editors before adding them to the page.
      const retry = (n) => {
        if (root.isConnected) { if (!tags.length) paintTags(); } else if (n) setTimeout(() => retry(n - 1), 200);
      };
      queueMicrotask(() => retry(3));
      return;
    }
    painted.add(ed);
    const us = units(root);
    let text = '';
    const starts = [];
    for (const u of us) { starts.push(text.length); text += u.kind === 'text' ? u.node.data : u.kind === 'br' ? '\n' : '\uFFFC'.repeat(u.len); }
    TAG_RE.lastIndex = 0;
    let m;
    while ((m = TAG_RE.exec(text))) {
      const a = m.index + m[1].length;
      const b = m.index + m[0].length;
      const [sn, so] = offsetToPoint(root, a, us);
      const [en, eo] = offsetToPoint(root, b, us);
      if (sn.nodeType !== 3 || en.nodeType !== 3) continue;
      const pa = en.parentElement;
      if (pa && pa.closest('code, a')) continue;
      const range = document.createRange();
      try { range.setStart(sn, so); range.setEnd(en, eo); } catch { continue; }
      tags.push({ range, tag: m[2].toLowerCase() });
      if (tagHL) tagHL.add(range);
    }
    for (const other of painted) if (!other.root.isConnected) { other.clearTags(); painted.delete(other); }
  }
  ed.clearTags = () => { if (tagHL) for (const t of tags) tagHL.delete(t.range); tags = []; };

  function tagAt(x, y) {
    for (const t of tags) {
      for (const rc of t.range.getClientRects()) {
        if (x >= rc.left && x <= rc.right && y >= rc.top && y <= rc.bottom) return t.tag;
      }
    }
    return null;
  }

  // ---------- events ----------

  root.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (picker && picker.handleKey(e)) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    const mod = e.ctrlKey || e.metaKey;
    if (!mod || e.altKey) return;
    const k = e.key.toLowerCase();
    let act = null;
    if (k === 'b' && !e.shiftKey) act = () => toggle('b');
    else if (k === 'i' && !e.shiftKey) act = () => toggle('i');
    else if (k === 'u' && !e.shiftKey) act = () => toggle('u');
    else if (k === 's' && e.shiftKey) act = () => toggle('s');
    else if (k === 'e' && !e.shiftKey) act = () => toggle('code');
    else if (k === 'h' && e.shiftKey) act = () => toggle('mark');
    else if (k === 'k' && !e.shiftKey) act = editLink;
    else if (k === '\\') act = clearFormat;
    else if (k === 'z') act = e.shiftKey ? redo : undo;
    else if (k === 'y') act = redo;
    if (act) { e.preventDefault(); e.stopPropagation(); act(); }
  });

  root.addEventListener('beforeinput', (e) => {
    const t = e.inputType;
    if (t === 'historyUndo') { e.preventDefault(); undo(); return; }
    if (t === 'historyRedo') { e.preventDefault(); redo(); return; }
    if (t === 'insertParagraph' || t === 'insertLineBreak') { e.preventDefault(); lineBreak(); return; }
    if (t.startsWith('format')) {
      e.preventDefault();
      const map = { formatBold: 'b', formatItalic: 'i', formatUnderline: 'u', formatStrikeThrough: 's' };
      if (map[t]) toggle(map[t]);
      return;
    }
    if (t === 'insertText' && pending && e.data) {
      const sel = getSel(root);
      const p = pending;
      pending = null;
      if (sel && sel.start === p.at) {
        e.preventDefault();
        insert([{ t: 'text', text: e.data, m: p.m }], sel);
        // Let the views see it as typing (slash menu, Markdown shortcuts).
        synthetic = true;
        root.dispatchEvent(new InputEvent('input', { inputType: t, data: e.data, bubbles: true }));
        synthetic = false;
        afterTyping(t, e.data);
        return;
      }
    }
    if (!grouping) { pushUndo(cur || snap()); grouping = true; }
    clearTimeout(gTimer);
    gTimer = setTimeout(endGroup, 700);
  });

  function afterTyping(type, data) {
    if (type === 'insertText' && (data === '*' || data === '`') && inlineMarkdown(data)) return;
    if (type === 'insertText' && data === '@') {
      const sel = getSel(root);
      const text = segsText(readSegs());
      if (sel && (sel.start === 1 || /[\s(]/.test(text[sel.start - 2] || ''))) openPicker(sel.start - 1);
      return;
    }
    updatePicker();
  }

  let synthetic = false;
  root.addEventListener('input', (e) => {
    if (synthetic) return;
    if (!isCanonical(root)) {
      const sel = getSel(root);
      render(readSegs());
      if (sel) setSel(root, sel.start, sel.end);
    }
    cur = snap();
    commit();
    afterTyping(e.inputType, e.data);
  });

  root.addEventListener('paste', (e) => {
    const dt = e.clipboardData;
    if (!dt) return;
    if ([...dt.files].some((f) => /^(image|audio|video)\//.test(f.type))) return; // the app adds media
    const text = dt.getData('text/plain');
    const html = dt.getData('text/html');
    const v = text && parseVideo(text.trim());
    if (v && v.kind !== 'link' && !segsText(readSegs()).trim() && root.closest('.b-text')) return; // becomes a video
    e.preventDefault();
    const sel = getSel(root);
    if (!sel) return;
    const segs = readSegs();
    const url = safeHref(text.trim());
    if (url && /^https?:\/\//i.test(text.trim()) && !/\s/.test(text.trim())) {
      if (sel.start !== sel.end) { apply(setMark(segs, sel.start, sel.end, 'href', url), sel.end); return; }
      insert([{ t: 'text', text: text.trim(), m: { ...marksAt(segs, sel.start), href: url } }], sel);
      return;
    }
    let add = html ? parseHTML(html, 'paste') : [];
    if (!add.length && text) add = textSegs(text).map((s) => (s.t === 'text' ? { ...s, m: marksAt(segs, sel.start) } : s));
    if (add.length) insert(add, sel);
  });

  // Links, board chips and tags.
  let down = null;
  root.addEventListener('mousedown', (e) => {
    down = null;
    if (e.button !== 0) return;
    const focused = document.activeElement === root;
    const chip = e.target.closest && e.target.closest('a[data-board]');
    const link = !chip && e.target.closest && e.target.closest('a[href]');
    const tag = !chip && !link ? tagAt(e.clientX, e.clientY) : null;
    if (chip || ((link || tag) && (!focused || e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      down = { x: e.clientX, y: e.clientY, chip, link, tag };
    }
  });
  root.addEventListener('click', (e) => {
    const d = down;
    down = null;
    if (e.target.closest && e.target.closest('a')) e.preventDefault();
    if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return;
    if (d.chip) {
      const id = d.chip.getAttribute('data-board');
      if (d.chip.hasAttribute('data-item')) emit('drawing:clicked', { board: id, item: d.chip.getAttribute('data-item') });
      else if (boardMeta(id)) api.openBoard(id);
      else toast('That board was deleted.');
    } else if (d.link) {
      const href = safeHref(d.link.getAttribute('href'));
      if (href) window.cn.openExternal(href);
    } else if (d.tag) {
      emit('tag:clicked', d.tag);
    }
  });
  root.addEventListener('mousemove', (e) => {
    const hot = tags.length && (document.activeElement !== root || e.ctrlKey || e.metaKey) && tagAt(e.clientX, e.clientY);
    root.classList.toggle('rt-hot', !!hot);
    root.classList.toggle('rt-ctrl', e.ctrlKey || e.metaKey);
  });

  root.addEventListener('keyup', (e) => { if (picker && /^Arrow(Left|Right)$|^Home$|^End$/.test(e.key)) updatePicker(); });
  root.addEventListener('mouseup', () => { if (picker) updatePicker(); });

  root.addEventListener('focus', () => { active = ed; cur = snap(); });
  root.addEventListener('blur', () => {
    pending = null;
    endGroup();
    setTimeout(() => {
      if (document.activeElement !== root) { closePicker(); if (active === ed) active = null; refreshBar(); }
    }, 100);
  });

  // ---------- public ----------

  Object.assign(ed, {
    toggle, setColor, editLink, clearFormat,
    marks() {
      const sel = getSel(root);
      if (!sel) return {};
      const segs = readSegs();
      if (sel.start === sel.end) return pending && pending.at === sel.start ? pending.m : marksAt(segs, sel.start);
      const out = {};
      for (const k of MARKS) {
        const ts = textSegsIn(segs, sel.start, sel.end);
        if (ts.length && ts.every((s) => s.m[k])) out[k] = ts[0].m[k];
      }
      return out;
    },
    getText: () => segsText(readSegs()),
    length: () => segsLen(readSegs()),
    caret: () => getSel(root),
    /**
     * The selection and the text around it, each as { html, text } with
     * spaces and line breaks trimmed at the ends; `all` is the whole content.
     */
    selectionParts() {
      const sel = getSel(root);
      if (!sel || sel.start === sel.end) return null;
      const segs = readSegs();
      const part = (x) => toStored(trimEnds(x));
      return {
        before: part(slice(segs, 0, sel.start)),
        mid: part(slice(segs, sel.start, sel.end)),
        after: part(slice(segs, sel.end)),
        all: toStored(segs),
      };
    },
    /** Puts the caret at 'start', 'end' or a character offset. */
    focus(where = 'end') {
      root.focus({ preventScroll: true });
      const n = segsLen(readSegs());
      const at = where === 'start' ? 0 : typeof where === 'number' ? Math.min(Math.max(0, where), n) : n;
      setSel(root, at);
      const r = root.getBoundingClientRect();
      if (r.bottom > window.innerHeight || r.top < 0) root.scrollIntoView({ block: 'nearest' });
    },
    /** Replaces the content without recording undo or calling onChange. */
    setContent(html, text) {
      render(contentSegs(html, text));
      undoStack = [];
      redoStack = [];
      cur = null;
    },
    /** Content from `from` to the end, as { html, text }. */
    slice: (from) => toStored(tidy(slice(readSegs(), from))),
    /**
     * Cuts the content at [a, b): keeps what comes before in the editor and
     * returns { before, after } as { html, text }. Formatting carries over.
     */
    splitAt(a, b = a) {
      const segs = readSegs();
      const before = tidy(slice(segs, 0, a));
      const after = tidy(slice(segs, b));
      render(before);
      undoStack = [];
      redoStack = [];
      cur = null;
      return { before: toStored(before), after: toStored(after) };
    },
    /** Types an '@' at the caret and opens the board picker. */
    startBoardLink() {
      if (document.activeElement !== root) ed.focus('end');
      const sel = getSel(root);
      if (!sel) return;
      insert([{ t: 'text', text: '@', m: {} }], sel);
      openPicker(sel.start);
    },
  });

  render(contentSegs(opts.html, opts.text));
  return ed;
}

// ---------- board picker ----------

/** Features can add an entry to the '@' menu: fn(query, editorRoot) => { title, icon, run, group } or null.
 * fn.keepOpen(query) => true while a longer entry is still being typed. */
export const atHooks = [];
/** Lists of things to mention besides boards: fn(query) => [{ id, item, title, icon, group, sub }]. query is lower-cased and may be empty. */
export const atLists = [];

function boardMenu(rect, onPick, onClose, root) {
  const m = h('div', { class: 'menu slash rt-picker', role: 'listbox', 'aria-label': 'Link to board' });
  let list = [];
  let idx = 0;
  let open = true;

  function boards(q) {
    const lib = api.library();
    const cur = api.board();
    const all = (lib && lib.boards ? lib.boards : []).filter((b) => !cur || b.id !== cur.id);
    const query = q.trim().toLowerCase();
    const others = atLists.flatMap((fn) => fn(query));
    if (!query) return [...all.slice(0, others.length ? 5 : 8), ...others.slice(0, 5)];
    const hits = all.filter((b) => (b.title || 'Untitled').toLowerCase().includes(query));
    hits.sort((a, b) => ((b.title || '').toLowerCase().startsWith(query) ? 1 : 0) - ((a.title || '').toLowerCase().startsWith(query) ? 1 : 0));
    const extra = atHooks.map((fn) => fn(query, root)).filter(Boolean);
    // A board whose name starts like this comes before the extras.
    const named = hits.length && (hits[0].title || '').toLowerCase().startsWith(query);
    const own = (named ? [...hits.slice(0, 7), ...extra] : [...extra, ...hits]).slice(0, others.length ? 5 : 8);
    return [...own, ...others.slice(0, 9 - own.length)];
  }
  function draw() {
    m.replaceChildren(h('div', { class: 'menu-label' }, (list[0] && list[0].group) || 'Link to board'), ...(list.length
      ? list.flatMap((b, i) => [i && b.item && !list[i - 1].item ? h('div', { class: 'menu-label' }, b.group) : null, h('button', {
        class: `menu-item${i === idx ? ' on' : ''}`,
        role: 'option',
        onpointerdown: (e) => { e.preventDefault(); onPick(b); },
        onmousemove: () => { if (idx !== i) { idx = i; mark(); } },
      }, icon(b.icon && (b.run || b.item) ? b.icon : viewIcon(b.mode), 16), h('span', {}, b.title || 'Untitled'), b.sub ? h('span', { class: 'menu-keys' }, b.sub) : null)].filter(Boolean))
      : [h('div', { class: 'menu-empty' }, 'No boards found')]));
  }
  function mark() {
    m.querySelectorAll('.menu-item').forEach((ch, i) => ch.classList.toggle('on', i === idx));
  }
  function place() {
    const mh = m.offsetHeight;
    let y = rect.bottom + 6;
    if (y + mh > innerHeight - 8) y = Math.max(8, rect.top - mh - 6);
    m.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - m.offsetWidth - 8))}px`;
    m.style.top = `${y}px`;
  }
  document.body.append(m);
  const api2 = {
    update(q) { list = boards(q); idx = 0; draw(); place(); return list.length > 0; },
    handleKey(e) {
      if (e.key === 'ArrowDown') { idx = (idx + 1) % Math.max(1, list.length); mark(); return true; }
      if (e.key === 'ArrowUp') { idx = (idx - 1 + list.length) % Math.max(1, list.length); mark(); return true; }
      if (e.key === 'Enter' || e.key === 'Tab') { if (list[idx]) { onPick(list[idx]); return true; } api2.close(); return e.key === 'Tab'; }
      if (e.key === 'Escape') { api2.close(); return true; }
      return false;
    },
    close() { if (!open) return; open = false; m.remove(); onClose && onClose(); },
  };
  return api2;
}

// ---------- link popover ----------

/** done(href) to set, done(false) to remove, done(null) to cancel. */
function linkPopover(rect, current, existing, done) {
  document.querySelectorAll('.rt-linkpop').forEach((p) => p.remove());
  const input = h('input', { class: 'pop-input', type: 'url', placeholder: 'Paste or type a link', spellcheck: 'false', value: current });
  const err = h('div', { class: 'pop-err', role: 'alert' });
  const btn = h('button', { class: 'btn primary' }, existing ? 'Update' : 'Add link');
  const extra = existing ? h('div', { class: 'rt-linkpop-row' },
    h('button', { class: 'rt-textbtn', onclick: () => { window.cn.openExternal(current); finish(null); } }, icon('external-link', 14), 'Open'),
    h('button', { class: 'rt-textbtn danger', onclick: () => finish(false) }, icon('unlink', 14), 'Remove link')) : null;
  const pop = h('div', { class: 'popover rt-linkpop', role: 'dialog', 'aria-label': 'Link' },
    h('div', { class: 'pop-row' }, input, btn), err, extra);
  document.body.append(pop);
  const pr = pop.getBoundingClientRect();
  let y = rect.bottom + 8;
  if (y + pr.height > innerHeight - 8) y = Math.max(8, rect.top - pr.height - 8);
  pop.style.left = `${Math.round(Math.max(8, Math.min(rect.left, innerWidth - pr.width - 8)))}px`;
  pop.style.top = `${Math.round(y)}px`;
  let closed = false;
  function finish(v) {
    if (closed) return;
    closed = true;
    document.removeEventListener('pointerdown', off, true);
    pop.remove();
    done(v);
  }
  const submit = () => {
    const href = safeHref(input.value);
    if (!href) { err.textContent = 'Use a web address, like https://example.com'; input.focus(); return; }
    finish(href);
  };
  btn.addEventListener('click', submit);
  input.addEventListener('input', () => { err.textContent = ''; });
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); submit(); }
    if (e.key === 'Escape') { e.preventDefault(); finish(null); }
  });
  const off = (e) => { if (!pop.contains(e.target)) finish(null); };
  setTimeout(() => document.addEventListener('pointerdown', off, true));
  input.focus();
  input.select();
}

// ---------- floating toolbar ----------

let bar = null;
const barBtns = {};
let colorRow = null;
const barExtras = []; // [{ spec, el }]

/**
 * Adds a button at the start of the formatting bar.
 * spec: { icon, label, text, visible(ed), run(ed, buttonEl) }
 */
export function addBarButton(spec) {
  const el = h('button', {
    class: 'rt-btn rt-btn-extra', title: spec.label, 'aria-label': spec.label,
    onpointerdown: (e) => e.preventDefault(),
    onclick: () => { if (active) spec.run(active, el); },
  }, icon(spec.icon, 15), spec.text ? h('span', {}, spec.text) : null);
  barExtras.push({ spec, el });
  if (bar) bar.querySelector('.rt-bar-main').prepend(el);
}

function makeBar() {
  const b = (key, ic, label, run) => {
    const el = h('button', {
      class: 'rt-btn', title: label, 'aria-label': label,
      onpointerdown: (e) => e.preventDefault(),
      onclick: () => { if (active) run(active); refreshBar(); },
    }, icon(ic, 15));
    barBtns[key] = el;
    return el;
  };
  colorRow = h('div', { class: 'rt-colors' },
    h('button', {
      class: 'rt-swatch none', title: 'Default color', 'aria-label': 'Default color',
      onpointerdown: (e) => e.preventDefault(),
      onclick: () => { if (active) active.setColor(null); colorRow.classList.remove('open'); refreshBar(); },
    }),
    TEXT_COLORS.map((c) => h('button', {
      class: 'rt-swatch', 'data-color': c, title: c[0].toUpperCase() + c.slice(1), 'aria-label': `${c} text`,
      onpointerdown: (e) => e.preventDefault(),
      onclick: () => { if (active) active.setColor(c); colorRow.classList.remove('open'); refreshBar(); },
    }, 'A')));
  bar = h('div', { class: 'rt-bar', role: 'toolbar', 'aria-label': 'Formatting' },
    h('div', { class: 'rt-bar-main' },
      b('b', 'bold', 'Bold (Ctrl+B)', (e) => e.toggle('b')),
      b('i', 'italic', 'Italic (Ctrl+I)', (e) => e.toggle('i')),
      b('u', 'underline', 'Underline (Ctrl+U)', (e) => e.toggle('u')),
      b('s', 'strikethrough', 'Strikethrough (Ctrl+Shift+S)', (e) => e.toggle('s')),
      b('code', 'code', 'Code (Ctrl+E)', (e) => e.toggle('code')),
      h('div', { class: 'rt-sep' }),
      b('mark', 'highlighter', 'Highlight (Ctrl+Shift+H)', (e) => e.toggle('mark')),
      b('color', 'baseline', 'Text color', () => { colorRow.classList.toggle('open'); }),
      b('href', 'link', 'Link (Ctrl+K)', (e) => e.editLink()),
      b('clear', 'remove-formatting', 'Clear formatting (Ctrl+\\)', (e) => e.clearFormat())),
    colorRow);
  if (barExtras.length) bar.querySelector('.rt-bar-main').prepend(...barExtras.map((x) => x.el), h('div', { class: 'rt-sep rt-sep-extra' }));
  document.body.append(bar);
}

function refreshBar() {
  const sel = window.getSelection();
  const ed = active;
  const show = ed && document.activeElement === ed.root && sel && sel.rangeCount && !sel.isCollapsed
    && ed.root.contains(sel.anchorNode) && ed.root.contains(sel.focusNode);
  if (!show) {
    if (bar) { bar.classList.remove('show'); colorRow.classList.remove('open'); }
    return;
  }
  if (!bar) makeBar();
  const m = ed.marks();
  for (const k of ['b', 'i', 'u', 's', 'code', 'mark', 'href', 'color']) barBtns[k].classList.toggle('on', !!m[k]);
  barBtns.color.style.color = m.color ? `var(--rt-${m.color})` : '';
  let extras = 0;
  for (const x of barExtras) {
    const on = !x.spec.visible || !!x.spec.visible(ed);
    x.el.hidden = !on;
    if (on) extras++;
  }
  const sep = bar.querySelector('.rt-sep-extra');
  if (sep) sep.hidden = !extras;
  bar.classList.add('show');
  const r = sel.getRangeAt(0).getBoundingClientRect();
  const bw = bar.offsetWidth;
  const bh = bar.offsetHeight;
  let y = r.top - bh - 8;
  if (y < 8) y = r.bottom + 8;
  bar.style.left = `${Math.round(Math.max(8, Math.min(r.left + r.width / 2 - bw / 2, innerWidth - bw - 8)))}px`;
  bar.style.top = `${Math.round(y)}px`;
}

let barTimer = 0;
const refreshSoon = () => { clearTimeout(barTimer); barTimer = setTimeout(refreshBar, 0); };
document.addEventListener('selectionchange', refreshSoon);
window.addEventListener('scroll', refreshSoon, true);
window.addEventListener('resize', refreshSoon);
