// How wide the text is in Tidy, and the ruler that sets it. The width is in
// board.extra.pageWidth for one board or settings().pageWidth for all: pixels,
// or 'full' for as wide as the window. The page, its cover icon, the daily note
// bar and the backlinks all follow --page-w (styles.css).

import { h, clamp } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, settings, registerCommand, registerSettings } from '../api.js';
import { openMenu, toast } from '../ui.js';
import { tidyTopHooks } from '../tidy.js';

export const DEFAULT_WIDTH = 636;
const MIN = 320;
const MAX = 4000;
const SIDE = 72; // px kept free on each side for the block buttons
const PRESETS = [['Normal', DEFAULT_WIDTH], ['Wide', 960], ['Full width', 'full']];

let btn = null;
let ruler = null; // { el, destroy }

const valid = (w) => (w === 'full' ? w : Number.isFinite(w) ? clamp(Math.round(w), MIN, MAX) : null);
const forAll = () => valid(settings().pageWidth) || DEFAULT_WIDTH;
const widthOf = (board) => valid(board.extra && board.extra.pageWidth) || forAll();

const apply = (scroller, w) => scroller.style.setProperty('--page-w', w === 'full' ? '100%' : `${w}px`);

function setBoard(board, w) {
  if (w == null || w === forAll()) { if (board.extra) delete board.extra.pageWidth; } else { board.extra = board.extra || {}; board.extra.pageWidth = w; }
  api.change();
}

function setAll(w) {
  if (w === DEFAULT_WIDTH) delete settings().pageWidth; else settings().pageWidth = w;
  api.saveLibrary();
}

// ---------- the ruler ----------

function showRuler() {
  if (ruler) { ruler.destroy(); ruler = null; }
  const view = document.getElementById('view');
  const scroller = view.querySelector(':scope > .tidy-scroll');
  const board = api.board();
  const show = !!scroller && !!board && !!settings().ruler;
  view.classList.toggle('has-ruler', show);
  if (btn) { btn.hidden = !scroller; btn.setAttribute('aria-pressed', String(show)); btn.classList.toggle('on', show); }
  if (!show) return;

  const col = scroller.querySelector(':scope > .tidy');
  const ticks = h('div', { class: 'prul-ticks', 'aria-hidden': 'true' });
  const area = h('div', { class: 'prul-area' });
  const size = h('div', { class: 'prul-size' });
  const more = h('button', { class: 'prul-more', title: 'Page width', 'aria-label': 'Page width', onclick: openWidths }, icon('ellipsis', 15));
  const grips = ['left', 'right'].map((side) => h('div', {
    class: `prul-grip ${side}`, role: 'slider', tabindex: 0, title: 'Drag to change the width. Double-click for the normal width.',
    'aria-label': `Page width, ${side} edge`, 'aria-valuemin': MIN,
  }));
  const lines = h('div', { class: 'prul-lines' }, h('i'), h('i'));
  const el = h('div', { class: 'prul' }, area, ticks, size, ...grips, more);
  view.append(el, lines);

  const room = () => Math.max(MIN, scroller.clientWidth - SIDE * 2);
  const now = () => Math.min(room(), col.clientWidth - SIDE * 2);
  let drawn = '';

  function draw() {
    const w = now();
    const full = scroller.clientWidth;
    const left = (full - w) / 2;
    const key = `${full}:${w}`;
    if (key === drawn) return;
    drawn = key;
    el.style.width = `${full}px`;
    for (const x of [area, lines]) { x.style.left = `${left}px`; x.style.width = `${w}px`; }
    grips[0].style.left = `${left}px`;
    grips[1].style.left = `${left + w}px`;
    size.textContent = `${Math.round(w)} px`;
    grips.forEach((g) => { g.setAttribute('aria-valuenow', Math.round(w)); g.setAttribute('aria-valuemax', room()); });
    // Counted from the left edge of the text, like on paper.
    const out = [];
    for (let n = Math.ceil((8 - left) / 10); left + n * 10 < full - 8; n++) {
      const x = left + n * 10;
      const big = n % 10 === 0;
      if (big && Math.abs(x - full / 2) > 44 && x > 44 && x < full - 20 && Math.abs(x - left) > 18 && Math.abs(x - left - w) > 18) out.push(h('span', { style: { left: `${x}px` } }, String(Math.abs(n * 10))));
      else out.push(h('i', { class: n % 5 === 0 ? 'mid' : '', style: { left: `${x}px` } }));
    }
    ticks.replaceChildren(...out.filter((x) => { const at = parseFloat(x.style.left); return x.tagName === 'SPAN' || Math.abs(at - full / 2) > 36; }));
  }

  /** Near the edge of the window it means full width, and it catches on the normal width. */
  const settle = (w) => (w >= room() - 10 ? 'full' : Math.abs(w - DEFAULT_WIDTH) < 7 ? DEFAULT_WIDTH : clamp(Math.round(w), MIN, MAX));
  const preview = (w) => { apply(scroller, w); draw(); };

  grips.forEach((g, i) => {
    g.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      g.focus({ preventScroll: true });
      const w0 = now();
      const off = e.clientX - g.getBoundingClientRect().left - g.offsetWidth / 2;
      const mid = scroller.getBoundingClientRect().left + scroller.clientWidth / 2;
      let w = null;
      const move = (ev) => {
        if (w == null && Math.abs(ev.clientX - e.clientX) < 3) return;
        // The text stays in the middle, so both sides move.
        w = settle(Math.max(MIN, (i ? ev.clientX - off - mid : mid - ev.clientX + off) * 2));
        view.classList.add('ruling');
        preview(w);
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        view.classList.remove('ruling');
        if (w != null && (w === 'full' || w !== w0)) setBoard(board, w);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    });
    g.addEventListener('dblclick', () => choose(DEFAULT_WIDTH));
    g.addEventListener('keydown', (e) => {
      const out = i ? 'ArrowRight' : 'ArrowLeft';
      const inn = i ? 'ArrowLeft' : 'ArrowRight';
      const step = e.shiftKey ? 100 : 20;
      if (e.key === out || e.key === 'ArrowUp') { e.preventDefault(); choose(settle(now() + step)); }
      if (e.key === inn || e.key === 'ArrowDown') { e.preventDefault(); choose(clamp(now() - step, MIN, MAX)); }
    });
  });

  function choose(w) { setBoard(board, w); preview(w); }

  function openWidths() {
    const r = more.getBoundingClientRect();
    const w = widthOf(board);
    openMenu({ x: r.left, y: r.bottom + 4, flipY: r.top }, [
      { heading: 'Page width' },
      ...PRESETS.map(([label, v]) => ({ label, icon: v === 'full' ? 'move-horizontal' : v === DEFAULT_WIDTH ? 'align-justify' : 'rows-3', active: w === v, onClick: () => choose(v) })),
      'sep',
      { label: 'Use this width on all boards', icon: 'copy-check', onClick: () => { setAll(w); setBoard(board, null); toast('Boards use this width now, except ones with their own.'); } },
      { label: 'Hide the ruler', icon: 'eye-off', onClick: toggle },
    ]);
  }

  const ro = new ResizeObserver(draw);
  ro.observe(scroller);
  ro.observe(col);
  draw();
  ruler = { el, destroy() { ro.disconnect(); el.remove(); lines.remove(); } };
}

function toggle() {
  settings().ruler = !settings().ruler;
  api.saveLibrary();
  showRuler();
}

export function setup() {
  // Set before the page is drawn, so it doesn't jump.
  tidyTopHooks.unshift(({ board, scroller }) => { apply(scroller, widthOf(board)); return null; });
  on('view:rendered', showRuler);
  on('board:locked', showRuler);

  const tools = document.querySelector('#topbar-tools');
  if (tools) {
    btn = h('button', { class: 'ibtn', id: 'ruler-btn', title: 'Show or hide the page width ruler', 'aria-label': 'Page width ruler', 'aria-pressed': 'false', hidden: true, onclick: toggle }, icon('ruler', 16));
    btn.addEventListener('mousedown', (e) => e.preventDefault()); // the caret stays where it is
    tools.append(btn);
  }
  registerCommand({ id: 'view.ruler', label: 'Show or hide the page width ruler', icon: 'ruler', run: () => { if (api.mode() !== 'tidy') api.setMode('tidy'); toggle(); } });
  registerSettings({
    tab: 'editing', id: 'pagewidth', title: 'Tidy', order: 5, kw: 'ruler page content column margins',
    find: () => [{ label: 'Page width', hint: 'How wide the text is in Tidy', kw: 'ruler full wide narrow margins' }],
    render: () => {
      const w = forAll();
      const list = PRESETS.some(([, v]) => v === w) ? PRESETS : [...PRESETS, [`${w} px`, w]];
      const sel = h('select', { class: 'ai-select', 'aria-label': 'Page width' }, list.map(([label, v]) => h('option', { value: String(v), selected: v === w || null }, label)));
      sel.addEventListener('change', () => { setAll(sel.value === 'full' ? 'full' : Number(sel.value)); api.rerender(); });
      return h('div', { class: 'set-row' }, h('span', { class: 'set-text' }, h('span', { class: 'set-label' }, 'Page width'),
        h('span', { class: 'set-hint' }, 'For every board. The ruler button at the top of a board sets its own.')), sel);
    },
  });
}
