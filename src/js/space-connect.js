// Connection dots in Space: hover a card and drag from a dot beside it to
// another card. The dots sit above the canvas in screen pixels, so they keep
// their size at any zoom, and only one card shows them at a time.
//
// The arrow itself is drawn by space-objects.js (connectFrom).

import { h, clamp } from './dom.js';

const OUT = 17; // from the card's edge to the middle of a dot
const HIT = 11; // half of a dot's hit area
const REACH = OUT + HIT + 4; // how far from the card the dots stay while you move to one
const SHORT = 84; // below this height the left dot would sit on the move handle

export function connectDots({ root, frames, view, tool, byId, connectFrom }) {
  const dots = ['top', 'right', 'bottom', 'left'].map((side) => h('div', { class: 'cx-dot', 'data-side': side, title: 'Drag to connect' }));
  const layer = h('div', { class: 'cx-dots', 'aria-hidden': 'true' }, dots);
  root.append(layer);
  let id = null; // the card showing its dots

  function show(next) {
    if (next === id) return;
    id = next;
    place();
  }

  /** The card's box on screen, relative to the canvas. */
  function boxOf(f) {
    return { x: view.x + f.offsetLeft * view.z, y: view.y + f.offsetTop * view.z, w: f.offsetWidth * view.z, h: f.offsetHeight * view.z };
  }

  function place() {
    const f = id && frames.get(id);
    const on = !!f && f.isConnected && tool() === 'select';
    layer.classList.toggle('show', on);
    if (!on) { id = null; return; }
    const b = boxOf(f);
    const W = root.clientWidth;
    const H = root.clientHeight;
    // The middle of each side, or of the part in view when the card is bigger than the window.
    const mx = clamp(b.x + b.w / 2, Math.min(b.x + b.w, 40), Math.max(b.x, W - 40));
    const my = clamp(b.y + b.h / 2, Math.min(b.y + b.h, 40), Math.max(b.y, H - 40));
    const at = { top: [mx, b.y - OUT], right: [b.x + b.w + OUT, my], bottom: [mx, b.y + b.h + OUT], left: [b.x - OUT, my] };
    // Leave out dots that would cover the selection toolbar or a selected arrow's end handles.
    const rr = root.getBoundingClientRect();
    const taken = [...root.querySelectorAll('.selbar.show, .sitem.t-arrow.selected .so-end')].map((el) => el.getBoundingClientRect());
    for (const d of dots) {
      const [x, y] = at[d.dataset.side];
      const covered = taken.some((t) => x + HIT > t.left - rr.left && x - HIT < t.right - rr.left && y + HIT > t.top - rr.top && y - HIT < t.bottom - rr.top);
      d.style.display = covered || (d.dataset.side === 'left' && b.h < SHORT) ? 'none' : '';
      d.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    }
  }

  function onMove(e) {
    if (e.buttons || e.pointerType === 'touch' || tool() !== 'select') { show(null); return; }
    const t = e.target;
    if (t.closest('.cx-dot')) return;
    if (t.closest('.toolbar, .penbar, .zoombar, .selbar, .minimap')) { show(null); return; }
    const f = t.closest('.sitem:not(.t-arrow)');
    if (f) { show(f.dataset.id); return; }
    // Between the card and its dots: keep them.
    const cur = id && frames.get(id);
    if (!cur) return;
    const r = root.getBoundingClientRect();
    const b = boxOf(cur);
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    if (x < b.x - REACH || x > b.x + b.w + REACH || y < b.y - REACH || y > b.y + b.h + REACH) show(null);
  }
  const hide = () => show(null);

  layer.addEventListener('pointerdown', (e) => {
    const it = id && byId(id);
    if (e.button !== 0 || !it || !e.target.closest('.cx-dot')) return;
    e.preventDefault();
    e.stopPropagation();
    show(null);
    connectFrom(e, it);
  });
  root.addEventListener('pointermove', onMove);
  root.addEventListener('pointerleave', hide);
  root.addEventListener('keydown', hide); // out of the way while typing

  return { place };
}
