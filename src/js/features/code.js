// Code blocks: { text, lang, wrap, name } plus nums (line numbers) and full
// (a long block shown whole).
//
// The editor is a transparent textarea over a colored copy of its text. The
// copy sizes both, one element per line, so an edit only redraws the lines it
// touched; colors come later from a worker (code-highlight.js). Undo, Tab and
// Enter are in code-editing.js.

import { h, iconBtn, focusTA } from '../dom.js';
import { icon } from '../icons.js';
import { newItem, estimateH } from '../model.js';
import { toast } from '../ui.js';
import { api, registerInsert, registerLineShortcut } from '../api.js';
import { LANGS, PLAIN, langId, langLabel, langFromVSCode, searchLangs } from '../code-langs.js';
import { looksLikeCode, htmlIsCode } from '../code-signs.js';
import { highlight, cached, shownLang, drawLine, shiftTokens } from '../code-highlight.js';
import { codeHistory, indentUnit, indent, newLine, closeBracket } from '../code-editing.js';
import { itemsFromFenced } from '../code-text.js';

const LONG = 30; // lines shown before a block scrolls inside
const LINES_PER_FRAME = 400;

const nameOf = (id) => langLabel(id) || id;

// ---------- the colored copy ----------

/** One div per line. set(text) keeps it equal to the field; color(lines) applies the worker's answer. */
export function codeLayer() {
  const el = h('div', { class: 'cb-layer', 'aria-hidden': 'true' });
  let texts = [];
  let toks = []; // per line, or null
  let frame = 0;

  const make = (text, tk) => { const d = h('div', { class: 'cb-l' }); drawLine(d, text, tk); return d; };

  function set(text) {
    cancelAnimationFrame(frame);
    const next = text.split('\n');
    let a = 0;
    while (a < texts.length && a < next.length && texts[a] === next[a]) a++;
    let b = 0;
    while (b < texts.length - a && b < next.length - a && texts[texts.length - 1 - b] === next[next.length - 1 - b]) b++;
    const goneN = texts.length - a - b;
    const newN = next.length - a - b;
    if (goneN || newN) {
      const kept = goneN === newN && goneN < 200;
      const newToks = next.slice(a, a + newN).map((t, i) => (kept ? shiftTokens(toks[a + i], texts[a + i], t) : null));
      if (kept) {
        for (let i = 0; i < newN; i++) drawLine(el.children[a + i], next[a + i], newToks[i]);
      } else {
        const ref = el.children[a + goneN] || null;
        if (goneN === texts.length) el.replaceChildren(); // all of it: quicker than one by one
        else for (let i = 0; i < goneN; i++) el.children[a].remove();
        const frag = document.createDocumentFragment();
        for (let i = 0; i < newN; i++) frag.append(make(next[a + i], null));
        el.insertBefore(frag, ref && ref.isConnected ? ref : null);
      }
      toks = [...toks.slice(0, a), ...newToks, ...toks.slice(a + goneN)];
      texts = next;
    }
    return texts.length;
  }

  const same = (x, y) => (x ? x.length : 0) === (y ? y.length : 0) && (!x || x.every((v, i) => v === y[i]));

  function color(lines, at = 0) {
    cancelAnimationFrame(frame);
    let done = 0;
    let i = at;
    let line = el.children[at];
    for (; i < texts.length && done < LINES_PER_FRAME; i++, line = line.nextElementSibling) {
      const tk = lines ? lines[i] || null : null;
      if (same(tk, toks[i])) continue;
      toks[i] = tk;
      drawLine(line, texts[i], tk);
      done++;
    }
    if (i < texts.length) frame = requestAnimationFrame(() => color(lines, i));
  }

  return { el, set, color, stop: () => cancelAnimationFrame(frame) };
}

// ---------- the block ----------

export function codeWidget(it, c) {
  it.text = String(it.text || '').replace(/\r\n?/g, '\n');
  const layer = codeLayer();
  const ta = h('textarea', {
    class: 'cb-ta', spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', wrap: 'soft', 'aria-label': 'Code',
    'data-gramm': 'false',
  });
  ta.value = it.text;
  const nums = h('div', { class: 'cb-nums', 'aria-hidden': 'true' });
  const inner = h('div', { class: 'cb-in' }, layer.el, ta, nums);
  const scroll = h('div', { class: 'cb-scroll' }, inner);

  const langText = h('span');
  const langBtn = h('button', { class: 'cb-lang', title: 'Language', 'aria-haspopup': 'listbox', onclick: () => pickLang() }, langText, icon('chevron-down', 12));
  const name = h('input', { class: 'cb-name', placeholder: 'File name', value: it.name || '', spellcheck: 'false', maxlength: '120', 'aria-label': 'File name' });
  const wrapBtn = iconBtn('wrap-text', 'Wrap long lines', () => { it.wrap = !it.wrap; look(); c.change(); });
  const numsBtn = iconBtn('list-ordered', 'Line numbers', () => { it.nums = !it.nums; look(); c.change(); });
  const copyBtn = iconBtn('copy', 'Copy code', copy, 'cb-copy');
  const more = h('button', { class: 'cb-more', onclick: () => { it.full = !it.full; look(); c.change(); } });
  const box = h('div', { class: 'card cb' },
    h('div', { class: 'cb-head' }, langBtn, name, h('div', { class: 'cb-btns' }, wrapBtn, numsBtn, copyBtn)), scroll, more);

  let count = 0;

  function look() {
    box.classList.toggle('wrap', !!it.wrap);
    if (it.wrap) { inner.style.minWidth = ''; room = 0; }
    box.classList.toggle('nums', !!it.nums);
    for (const [b, on] of [[wrapBtn, it.wrap], [numsBtn, it.nums]]) { b.classList.toggle('on', !!on); b.setAttribute('aria-pressed', String(!!on)); }
    drawCount();
  }

  function drawCount() {
    // Without wrapping every line is one row, so the numbers can be one text.
    // With it, each line draws its own (see code.css).
    nums.textContent = it.nums && !it.wrap ? Array.from({ length: count }, (_, i) => i + 1).join('\n') : '';
    box.style.setProperty('--cb-digits', String(String(count).length));
    const long = count > LONG;
    box.classList.toggle('long', long && !it.full);
    more.hidden = !long;
    more.textContent = it.full ? 'Show less' : `Show all ${count.toLocaleString()} lines`;
  }

  function drawLang() {
    const id = shownLang(it);
    langText.textContent = it.lang === PLAIN ? 'Plain text' : id ? nameOf(id) : 'Auto';
    langBtn.classList.toggle('auto', !it.lang);
    langBtn.title = it.lang ? 'Language' : id ? 'Language (detected)' : 'Language';
    ta.placeholder = c.mode === 'tidy' ? 'Type or paste code' : 'Code';
  }

  // ---------- colors ----------

  let timer = 0;
  let run = 0;
  async function colorNow() {
    clearTimeout(timer);
    const mine = ++run;
    const res = await highlight(it);
    if (mine !== run || res.text !== it.text) return;
    layer.color(res.lines);
    drawLang();
    delete box.dataset.pending;
    roomToGrow();
  }
  // In long code, a longest line that grows would lay out every line again on
  // each key, so keep some width to spare.
  let room = 0;
  function roomToGrow() {
    if (count < 1000 || it.wrap || !box.isConnected) return;
    const w = layer.el.offsetWidth;
    if (w > room - 60) { room = w + 300; inner.style.minWidth = `max(100%, ${room}px)`; }
  }
  function colorSoon() {
    run++; // an answer still on its way is out of date
    clearTimeout(timer);
    timer = setTimeout(colorNow, count > 1000 ? 400 : 120);
  }

  function sync() {
    const n = layer.set(ta.value);
    if (n !== count) { count = n; drawCount(); }
  }

  const hist = codeHistory(ta, (scripted) => {
    it.text = ta.value;
    sync();
    colorSoon();
    if (scripted) reveal();
    c.change();
  });

  ta.addEventListener('paste', (e) => {
    const text = e.clipboardData && e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
    if (!text) return;
    e.preventDefault();
    const s = ta.selectionStart;
    hist.edit(s, ta.selectionEnd, text, s + text.length);
  });
  // The field is exactly as big as its text and never scrolls itself.
  ta.addEventListener('scroll', () => { ta.scrollTop = 0; ta.scrollLeft = 0; });

  ta.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    const mod = e.ctrlKey || e.metaKey;
    const empty = ta.selectionStart === ta.selectionEnd;
    const k = e.key.toLowerCase();
    const unit = () => indentUnit(ta.value, shownLang(it));
    if (mod && !e.altKey && (k === 'z' || k === 'y')) {
      e.preventDefault();
      e.stopPropagation();
      if (k === 'y' || e.shiftKey) hist.redo(); else hist.undo();
    } else if (e.key === 'Tab' && !mod && !e.altKey) {
      e.preventDefault();
      indent(ta, hist.edit, unit(), e.shiftKey);
    } else if (e.key === 'Enter' && mod) {
      if (c.leave) { e.preventDefault(); c.leave(1); }
    } else if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      newLine(ta, hist.edit, unit());
    } else if (/^[}\])]$/.test(e.key) && !mod && closeBracket(ta, hist.edit, unit(), e.key)) {
      e.preventDefault();
    } else if (e.key === 'ArrowDown' && c.leave && !e.shiftKey && !mod && empty && ta.selectionEnd === ta.value.length) {
      e.preventDefault();
      c.leave(1);
    } else if (e.key === 'ArrowUp' && c.leave && !e.shiftKey && !mod && empty && ta.selectionStart === 0) {
      e.preventDefault();
      c.leave(-1);
    } else if (e.key === 'Backspace' && !ta.value && c.leave && !e.repeat) {
      e.preventDefault();
      c.leave(0);
    } else if (e.key === 'Escape' && c.mode === 'tidy') {
      ta.blur();
    }
  });

  /** Keeps the caret's line in sight after a scripted edit, which the browser doesn't do. */
  function reveal() {
    const lh = parseFloat(getComputedStyle(layer.el).lineHeight) || 20;
    const row = ta.value.slice(0, ta.selectionStart).split('\n').length - 1;
    const line = layer.el.children[row];
    if (!line) return;
    if (box.classList.contains('long')) {
      const bottom = line.offsetTop + line.offsetHeight + lh;
      if (bottom > scroll.scrollTop + scroll.clientHeight) scroll.scrollTop = bottom - scroll.clientHeight;
      else if (line.offsetTop < scroll.scrollTop) scroll.scrollTop = line.offsetTop;
    }
    if (!it.wrap && ta.value[ta.selectionStart - 1] === '\n') scroll.scrollLeft = 0;
    // (On the canvas this scroll turns into a pan, see space.js.)
    const port = box.closest('.tidy-scroll, .space');
    if (!port) return;
    const r = line.getBoundingClientRect();
    const pr = port.getBoundingClientRect();
    if (r.bottom > pr.bottom - 16) port.scrollTop += r.bottom - pr.bottom + 16;
    else if (r.top < pr.top + 8) port.scrollTop -= pr.top + 8 - r.top;
  }

  // On the canvas the wheel pans, except over a long block you're working in.
  scroll.addEventListener('wheel', (e) => {
    if (c.mode !== 'space' || e.ctrlKey || e.metaKey || document.activeElement !== ta) return;
    const side = e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY);
    if (side ? scroll.scrollWidth > scroll.clientWidth : scroll.scrollHeight > scroll.clientHeight) e.stopPropagation();
  }, { passive: true });

  // ---------- header ----------

  name.addEventListener('input', () => { it.name = name.value.trim(); c.change(); if (!it.lang) colorSoon(); });
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); focusTA(ta, 'start'); } });

  async function copy() {
    try { await navigator.clipboard.writeText(ta.value); } catch { toast('Couldn\'t copy.'); return; }
    copyBtn.replaceChildren(icon('check', 16));
    copyBtn.title = 'Copied';
    setTimeout(() => { copyBtn.replaceChildren(icon('copy', 16)); copyBtn.title = 'Copy code'; }, 1400);
  }

  async function pickLang() {
    const id = await openLangs(langBtn, it);
    if (id === null || !box.isConnected) return;
    if (id !== it.lang) { it.lang = id; c.change(); drawLang(); colorNow(); }
    focusTA(ta, ta.selectionStart);
  }

  sync();
  look();
  drawLang();
  const hit = cached(it);
  if (hit) { layer.color(hit.lines); drawLang(); } else if (it.text.trim()) { box.dataset.pending = ''; colorNow(); }

  box.cnFocus = (where) => focusTA(ta, where);
  box.cnDestroy = () => { clearTimeout(timer); run++; layer.stop(); };
  return box;
}

// ---------- language picker ----------

let closeLangs = null;

/** Resolves with a language id, '' for automatic, or null when closed. */
function openLangs(btn, it) {
  if (closeLangs) { closeLangs(null); return Promise.resolve(null); }
  return new Promise((resolve) => {
    const input = h('input', { class: 'pop-input', placeholder: 'Find a language', spellcheck: 'false', 'aria-label': 'Find a language' });
    const list = h('div', { class: 'cb-list', role: 'listbox', 'aria-label': 'Languages' });
    const pop = h('div', { class: 'popover cb-langs', role: 'dialog', 'aria-label': 'Language' }, input, list);
    let items = [];
    let idx = 0;

    function mark() {
      [...list.children].forEach((el, i) => { el.classList.toggle('on', i === idx); if (i === idx) el.scrollIntoView({ block: 'nearest' }); });
    }
    function draw() {
      const q = input.value.trim();
      const auto = { id: '', label: 'Detect automatically' };
      items = q ? searchLangs(q) : [auto, ...LANGS];
      if (q && auto.label.toLowerCase().includes(q.toLowerCase())) items = [...items, auto];
      idx = q ? 0 : Math.max(0, items.findIndex((l) => l.id === (it.lang || '')));
      list.replaceChildren(...(items.length ? items.map((l, i) => h('button', {
        class: 'menu-item', role: 'option', tabindex: '-1', 'aria-selected': String(l.id === (it.lang || '')),
        onclick: () => done(l.id),
        onmousemove: () => { if (idx !== i) { idx = i; [...list.children].forEach((el, k) => el.classList.toggle('on', k === i)); } },
      }, h('span', {}, l.label), l.id === (it.lang || '') ? icon('check', 14) : null)) : [h('div', { class: 'menu-empty' }, 'No matches')]));
      mark();
    }
    const done = (v) => {
      if (!closeLangs) return;
      closeLangs = null;
      document.removeEventListener('pointerdown', off, true);
      window.removeEventListener('resize', gone);
      pop.remove();
      resolve(v);
    };
    const gone = () => done(null);
    const off = (e) => { if (!pop.contains(e.target) && !btn.contains(e.target)) done(null); };
    closeLangs = done;

    input.addEventListener('input', draw);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        idx = (idx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % Math.max(1, items.length);
        mark();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (items[idx]) done(items[idx].id);
      } else if (e.key === 'Escape' || e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        done(null);
        btn.focus({ preventScroll: true });
      }
    });

    document.body.append(pop);
    draw();
    const r = btn.getBoundingClientRect();
    const ph = pop.offsetHeight;
    pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8))}px`;
    pop.style.top = `${r.bottom + 4 + ph > innerHeight - 8 ? Math.max(8, r.top - ph - 4) : r.bottom + 4}px`;
    setTimeout(() => document.addEventListener('pointerdown', off, true));
    window.addEventListener('resize', gone);
    input.focus({ preventScroll: true });
  });
}

// ---------- PDF ----------

/** The block for the print layout: everything, wrapped, in light colors. */
export function codeForPrint(it) {
  const text = String(it.text || '').replace(/\s+$/, '');
  if (!text) return null;
  const src = { ...it, text };
  const pre = h('pre', { class: 'xp-pre' });
  const lines = text.split('\n').map((t) => { const d = h('div', { class: 'cb-l' }); drawLine(d, t, null); pre.append(d); return d; });
  const cap = h('figcaption', { class: 'xp-cap' }, it.name || '');
  const el = h('figure', { class: `xp-code${it.nums ? ' nums' : ''}`, 'data-pending': '' }, it.name ? cap : null, pre);
  el.style.setProperty('--cb-digits', String(String(lines.length).length));
  highlight(src).then((res) => {
    if (res.lines) lines.forEach((d, i) => drawLine(d, d.textContent, res.lines[i]));
  }).finally(() => { delete el.dataset.pending; });
  return el;
}

// ---------- setup ----------

const inField = (el) => !!el && (/^(TEXTAREA|INPUT|SELECT)$/.test(el.tagName) || el.isContentEditable);

/** The language VS Code put on the clipboard with the text, or ''. */
function vsCodeMode(dt) {
  try { return String(JSON.parse(dt.getData('vscode-editor-data')).mode || ''); } catch { return ''; }
}

/** Pasted code as a block, or null when it reads as ordinary writing. */
function codeFrom(dt) {
  const text = dt.getData('text/plain').replace(/\r\n?/g, '\n');
  if (!text.trim() || text.length > 1e6) return null;
  const mode = vsCodeMode(dt);
  if (/^(markdown|plaintext|log)$/.test(mode)) return null;
  const many = text.trim().includes('\n');
  if (!(many && (mode || htmlIsCode(dt.getData('text/html')))) && !looksLikeCode(text)) return null;
  // Lines copied from deep inside a file lose the indent they share.
  const lines = text.replace(/^\s*\n|\s+$/g, '').split('\n');
  const pad = lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)[0]).reduce((a, b) => { let n = 0; while (n < a.length && a[n] === b[n]) n++; return a.slice(0, n); });
  return newItem('code', { text: lines.map((l) => l.slice(pad.length)).join('\n'), lang: langFromVSCode(mode) });
}

function keepAsText(board, it) {
  if (api.board() !== board) return;
  const i = board.items.indexOf(it);
  if (i < 0) return;
  const { x, y, w, z } = it;
  board.items[i] = Object.assign(newItem('text', { text: it.text }), Number.isFinite(x) ? { x, y, w, z } : {});
  api.change();
  api.rerender();
}

/** Code pasted on a line in Tidy or on the canvas becomes a code block; fenced Markdown becomes code, math and text blocks. */
function onPaste(e) {
  const dt = e.clipboardData;
  if (e.defaultPrevented || !dt || !api.board() || [...dt.types].some((t) => t.startsWith('application/x-canvasnotes'))) return;
  const mode = api.mode();
  if ((mode !== 'tidy' && mode !== 'space') || dt.files.length) return;
  const ae = document.activeElement;
  if (document.body.classList.contains('dw-open') || (ae && ae.closest && ae.closest('.popover, .modal, .palette, .ai-page, .dw, #board-title'))) return;
  let empty = true;
  if (mode === 'tidy') {
    if (!ae || !ae.closest || !ae.closest('.tidy .b-text')) return;
    empty = !ae.textContent.trim();
  } else if (inField(ae)) return;
  let items = empty ? itemsFromFenced(dt.getData('text/plain')) : null;
  if (!items) {
    const code = codeFrom(dt);
    // On a line with text, a word or a short piece of code belongs in the line.
    if (!code || (!empty && !code.text.includes('\n'))) return;
    items = [code];
    const board = api.board();
    toast('Added as a code block', 6000, { label: 'Keep as text', onClick: () => keepAsText(board, code) });
  }
  e.preventDefault();
  e.stopPropagation();
  api.insertItems(items);
  if (mode === 'space' && items.length > 1) {
    // The canvas fans new cards out; blocks of one text read better as a column.
    let y = items[0].y;
    for (const it of items) { it.x = items[0].x; it.y = y; it.auto = true; y += estimateH(it) + 16; }
    api.change();
    api.rerender();
  }
}

export function setup() {
  registerInsert({
    id: 'code', label: 'Code', icon: 'code', kw: 'code snippet program source ``` syntax', slash: true, toolbar: true, focus: true,
    run: () => [newItem('code')],
  });
  // ``` with an optional language, then Space or Enter.
  registerLineShortcut((text, how) => {
    const m = (how === 'enter' ? /^```([\w+#.-]{0,20})$/ : /^```([\w+#.-]{0,20})\s$/).exec(text);
    return m && [newItem('code', { lang: langId(m[1]) || m[1].toLowerCase() })];
  });
  window.addEventListener('paste', onPaste, true);
}
