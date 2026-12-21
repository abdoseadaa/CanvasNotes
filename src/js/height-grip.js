// In Tidy a card is as wide as the page, so charts and embeds get a handle on
// their lower edge that sets `it.height`. (In Space the corner handle sets both.)

import { h } from './dom.js';

/** onSize() runs while dragging, after it.height changed. */
export function heightGrip(it, c, { min = 160, max = 1400, onSize }) {
  const el = h('div', { class: 'h-grip', title: 'Drag to change the height' });
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    el.setPointerCapture(e.pointerId);
    const y0 = e.clientY;
    const h0 = it.height || min;
    document.body.classList.add('h-gripping'); // keeps frames from taking the pointer
    const move = (ev) => { it.height = Math.max(min, Math.min(max, Math.round(h0 + ev.clientY - y0))); onSize(); };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('lostpointercapture', up);
      document.body.classList.remove('h-gripping');
      if (it.height !== h0) c.change();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('lostpointercapture', up);
  });
  return el;
}
