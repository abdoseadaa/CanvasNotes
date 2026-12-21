// Math blocks: { tex }, LaTeX rendered with KaTeX. Click one to edit it: the
// equation updates as you type, and a small palette inserts the common parts
// for people who don't know LaTeX.

import { h, autosize, focusTA } from '../dom.js';
import { newItem } from '../model.js';
import { toast } from '../ui.js';
import { registerInsert, registerLineShortcut } from '../api.js';
import { loadKatex, renderTex, MAX_TEX } from '../math-render.js';

// [what the button shows, what it inserts (default: the same), tooltip]. The
// caret goes into the first empty {} of what was inserted; Tab goes to the next.
const PALETTE = [
  ['Layouts', [
    ['\\frac{a}{b}', '\\frac{}{}', 'Fraction'],
    ['x^{n}', '^{}', 'Power'],
    ['x_{i}', '_{}', 'Index'],
    ['\\sqrt{x}', '\\sqrt{}', 'Square root'],
    ['\\sqrt[n]{x}', '\\sqrt[3]{}', 'Other root'],
    ['\\sum_{i}^{n}', '\\sum_{i=1}^{n} {}', 'Sum'],
    ['\\prod_{i}^{n}', '\\prod_{i=1}^{n} {}', 'Product'],
    ['\\int_{a}^{b}', '\\int_{a}^{b} {} \\, dx', 'Integral'],
    ['\\lim_{x \\to 0}', '\\lim_{x \\to 0} {}', 'Limit'],
    ['\\left(x\\right)', '\\left( {} \\right)', 'Brackets that grow'],
    ['\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}', '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}', 'Matrix'],
    ['\\begin{cases}a\\\\b\\end{cases}', '\\begin{cases} a & \\text{if } x > 0 \\\\ b & \\text{otherwise} \\end{cases}', 'Cases'],
    ['\\begin{aligned}a&=b\\\\&=c\\end{aligned}', '\\begin{aligned} a &= b \\\\ &= c \\end{aligned}', 'Aligned steps'],
    ['\\binom{n}{k}', '\\binom{}{}', 'Binomial'],
    ['\\vec{v}', '\\vec{}', 'Vector'],
    ['\\bar{x}', '\\bar{}', 'Mean or bar'],
    ['\\text{abc}', '\\text{}', 'Plain words'],
  ]],
  ['Symbols', ['\\pm', '\\times', '\\div', '\\cdot', '\\neq', '\\approx', '\\leq', '\\geq', '\\infty', '\\partial', '\\nabla', '\\degree',
    '\\in', '\\notin', '\\subset', '\\cup', '\\cap', '\\emptyset', '\\forall', '\\exists', '\\to', '\\Rightarrow', '\\Leftrightarrow',
    '\\equiv', '\\propto', '\\perp', '\\parallel', '\\angle', '\\therefore', '\\ldots', '\\mathbb{R}', '\\mathbb{N}', '\\mathbb{Z}'].map((s) => [s])],
  ['Greek', ['\\alpha', '\\beta', '\\gamma', '\\delta', '\\epsilon', '\\zeta', '\\eta', '\\theta', '\\iota', '\\kappa', '\\lambda', '\\mu', '\\nu',
    '\\xi', '\\pi', '\\rho', '\\sigma', '\\tau', '\\phi', '\\chi', '\\psi', '\\omega', '\\Gamma', '\\Delta', '\\Theta', '\\Lambda', '\\Pi',
    '\\Sigma', '\\Phi', '\\Psi', '\\Omega'].map((s) => [s])],
];
let lastTab = 0;

const offline = () => toast('Equations couldn\'t be loaded.');

export function mathWidget(it, c) {
  it.tex = String(it.tex || '').replace(/\r\n?/g, '\n');
  const out = h('div', { class: 'mb-out' });
  const msg = h('div', { class: 'mb-msg', role: 'status' });
  const view = h('div', { class: 'mb-view', role: 'button', tabindex: '0', title: 'Edit equation' }, out, msg);
  const box = h('div', { class: `mb${c.mode === 'space' ? ' card' : ''}` }, view);
  let ta = null; // the LaTeX field, while editing
  let fresh = !it.tex.trim();

  function paint() {
    const tex = it.tex.trim();
    if (!tex) {
      out.replaceChildren(h('span', { class: 'mb-empty' }, ta ? 'Your equation shows here' : 'Add an equation'));
      msg.textContent = '';
      box.classList.remove('bad');
      return;
    }
    const next = h('div');
    const err = renderTex(next, tex);
    box.classList.toggle('bad', !!err);
    msg.textContent = err;
    // While typing, the last good version stays (dimmed) until this one works.
    if (!err) out.replaceChildren(...next.childNodes);
    else if (!ta || !out.querySelector('.katex')) out.replaceChildren(h('code', { class: 'mb-raw' }, tex));
  }

  // ---------- editing ----------

  function open(where = 'end') {
    if (ta) { focusTA(ta, where); return; }
    ta = h('textarea', { class: 'mb-ta', rows: '1', spellcheck: 'false', autocapitalize: 'off', maxlength: String(MAX_TEX), placeholder: 'LaTeX, like \\frac{a}{b}', 'aria-label': 'LaTeX' });
    ta.value = it.tex;
    ta.addEventListener('input', () => {
      it.tex = ta.value;
      autosize(ta);
      paint();
      c.change();
    });
    ta.addEventListener('keydown', onKey);
    const edit = h('div', { class: 'mb-edit nodrag' }, ta, palette(insert),
      h('div', { class: 'mb-hint' }, 'Enter to finish, Shift+Enter for a new line, Tab for the next gap'));
    edit.addEventListener('focusout', () => setTimeout(() => {
      // Still here when the whole window lost focus.
      if (ta && !edit.contains(document.activeElement)) close();
    }));
    box.append(edit);
    box.classList.add('editing');
    paint();
    autosize(ta);
    focusTA(ta, where);
    if (c.mode === 'tidy') box.scrollIntoView({ block: 'nearest' });
  }

  function close() {
    if (!ta) return;
    ta = null;
    box.querySelector('.mb-edit').remove();
    box.classList.remove('editing');
    if (it.tex.trim()) fresh = false;
    paint();
  }

  function onKey(e) {
    if (e.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const go = fresh && it.tex.trim() && c.leave;
      close();
      if (go) c.leave(1); else view.focus({ preventScroll: true });
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      view.focus({ preventScroll: true });
    } else if (e.key === 'Tab' && !e.shiftKey) {
      const at = ta.value.indexOf('{}', ta.selectionEnd);
      const wrapAt = at < 0 ? ta.value.indexOf('{}') : at;
      if (wrapAt < 0) return;
      e.preventDefault();
      ta.setSelectionRange(wrapAt + 1, wrapAt + 1);
    } else if (e.key === 'Backspace' && !ta.value && c.leave && !e.repeat) {
      e.preventDefault();
      c.leave(-1);
      c.remove();
    }
  }

  /** Inserts a palette entry; selected text goes into its first gap. */
  function insert(tex) {
    if (!ta) return;
    const s = ta.selectionStart;
    const picked = ta.value.slice(s, ta.selectionEnd);
    let text = tex;
    let caret = text.indexOf('{}');
    if (caret >= 0) {
      text = text.slice(0, caret + 1) + picked + text.slice(caret + 1);
      caret += 1 + picked.length;
      const next = text.indexOf('{}', caret);
      if (picked && next >= 0) caret = next + 1;
    } else {
      if (/[a-z]$/i.test(text)) text += ' ';
      caret = text.length;
    }
    ta.focus({ preventScroll: true });
    document.execCommand('insertText', false, text);
    ta.setSelectionRange(s + caret, s + caret);
  }

  // A click edits; a drag moves the card or selects blocks. On the canvas the
  // first click only selects.
  let down = null;
  view.addEventListener('pointerdown', (e) => {
    const card = view.closest('.sitem');
    down = e.button === 0 && !e.shiftKey && !e.ctrlKey && !e.metaKey && (!card || card.classList.contains('selected')) ? { x: e.clientX, y: e.clientY } : null;
    if (ta) e.preventDefault(); // keep the caret in the field
  });
  view.addEventListener('click', (e) => {
    const d = down;
    down = null;
    if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) open();
  });
  view.addEventListener('dblclick', () => open());
  view.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !ta) { e.preventDefault(); open(); }
  });

  box.dataset.pending = '';
  if (it.tex.trim()) out.append(h('code', { class: 'mb-raw' }, it.tex.trim()));
  const ready = loadKatex().then(paint, offline).finally(() => { delete box.dataset.pending; });
  box.cnFocus = (where) => { ready.then(() => { if (box.isConnected) open(where === 'start' ? 'start' : 'end'); }); };
  return box;
}

function palette(insert) {
  const grid = h('div', { class: 'mb-grid' });
  const tabs = PALETTE.map(([label], i) => h('button', { class: 'mb-tab', type: 'button', onclick: () => show(i) }, label));
  function show(i) {
    lastTab = i;
    tabs.forEach((t, k) => { t.classList.toggle('on', k === i); t.setAttribute('aria-pressed', String(k === i)); });
    grid.replaceChildren(...PALETTE[i][1].map(([tex, ins, title]) => {
      const label = title || tex.replace(/^\\(mathbb\{(\w)\})?/, '$2');
      const b = h('button', { class: 'mb-sym', type: 'button', title: label, 'aria-label': label, onclick: () => insert(ins || tex) });
      if (renderTex(b, tex, { displayMode: false })) b.textContent = tex;
      return b;
    }));
  }
  show(lastTab);
  const el = h('div', { class: 'mb-pal' }, h('div', { class: 'mb-tabs' }, tabs), grid);
  el.addEventListener('pointerdown', (e) => e.preventDefault()); // the field keeps its caret and selection
  el.addEventListener('mousedown', (e) => e.preventDefault());
  return el;
}

// ---------- PDF ----------

export function mathForPrint(it) {
  const tex = String(it.tex || '').trim();
  if (!tex) return null;
  const el = h('div', { class: 'xp-math', 'data-pending': '' });
  const raw = () => el.replaceChildren(h('code', {}, tex));
  loadKatex().then(() => { if (renderTex(el, tex)) raw(); }, raw).finally(() => { delete el.dataset.pending; });
  return el;
}

/** Shrinks equations wider than the page so nothing is cut off. */
export function fitMath(root) {
  root.querySelectorAll('.xp-math').forEach((el) => {
    const inner = el.querySelector('.katex-html');
    if (!inner) return;
    const w = Math.max(inner.scrollWidth, ...[...inner.children].map((x) => x.getBoundingClientRect().right - inner.getBoundingClientRect().left));
    if (w > el.clientWidth) el.style.fontSize = `${Math.max(0.35, (el.clientWidth / w) * 0.98)}em`;
  });
}

// ---------- setup ----------

export function setup() {
  registerInsert({
    id: 'math', label: 'Math equation', icon: 'sigma', kw: 'latex katex formula equation $$', slash: true, toolbar: true, focus: true,
    run: () => [newItem('math')],
  });
  registerLineShortcut((text, how) => (how === 'input' && text === '$$' ? [newItem('math')] : null));
}
