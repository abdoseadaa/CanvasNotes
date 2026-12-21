// Minimap for the Space view: every card as a small rectangle plus the part
// of the board you are looking at. Click or drag on it to move the view.

import { h, svgEl } from './dom.js';
import { unionRect } from './space-snap.js';

/**
 * opts.onNavigate(wx, wy): center the view on a world point.
 * update(rects, viewport): rects are { x, y, w, h, cls? } in world units.
 */
export function createMinimap({ onNavigate }) {
  const svg = svgEl('svg', { class: 'mm-svg', preserveAspectRatio: 'xMidYMid meet', 'aria-hidden': 'true' });
  const cards = svgEl('g', { class: 'mm-cards' });
  const vpEl = svgEl('rect', { class: 'mm-view', rx: 2 });
  svg.append(cards, vpEl);
  const el = h('div', { class: 'minimap', title: 'Minimap: click or drag to move around' }, svg);

  let box = null; // current viewBox { x, y, w, h }
  let vp = null;
  let dragging = false;
  let last = null;

  function update(rects, viewport) {
    last = { rects, viewport };
    vp = viewport;
    if (!dragging) {
      const all = unionRect([...rects, viewport]);
      const pad = Math.max(all.w, all.h) * 0.06 + 20;
      box = { x: all.x - pad, y: all.y - pad, w: all.w + pad * 2, h: all.h + pad * 2 };
      svg.setAttribute('viewBox', `${box.x} ${box.y} ${box.w} ${box.h}`);
      const minW = box.w / 160;
      cards.replaceChildren(...rects.map((r) => svgEl('rect', {
        x: r.x, y: r.y, width: Math.max(minW, r.w), height: Math.max(minW, r.h), rx: Math.min(r.w, r.h, box.w / 60) / 2,
        class: `mm-card${r.cls ? ` ${r.cls}` : ''}`,
      })));
    }
    vpEl.setAttribute('x', viewport.x);
    vpEl.setAttribute('y', viewport.y);
    vpEl.setAttribute('width', viewport.w);
    vpEl.setAttribute('height', viewport.h);
  }

  function toWorld(ev) {
    const m = svg.getScreenCTM();
    if (!m) return null;
    const p = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  }

  svg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !box || !vp) return;
    e.preventDefault();
    e.stopPropagation();
    svg.setPointerCapture(e.pointerId);
    dragging = true;
    el.classList.add('dragging');
    const p0 = toWorld(e);
    if (!p0) return;
    const inside = p0.x >= vp.x && p0.x <= vp.x + vp.w && p0.y >= vp.y && p0.y <= vp.y + vp.h;
    // Grabbing the view box keeps the grab point under the pointer; elsewhere it jumps there.
    const off = inside ? { x: p0.x - (vp.x + vp.w / 2), y: p0.y - (vp.y + vp.h / 2) } : { x: 0, y: 0 };
    const go = (ev) => { const p = toWorld(ev); if (p) onNavigate(p.x - off.x, p.y - off.y); };
    go(e);
    const move = (ev) => go(ev);
    const up = () => {
      svg.removeEventListener('pointermove', move);
      svg.removeEventListener('pointerup', up);
      svg.removeEventListener('pointercancel', up);
      dragging = false;
      el.classList.remove('dragging');
      if (last) update(last.rects, last.viewport);
    };
    svg.addEventListener('pointermove', move);
    svg.addEventListener('pointerup', up);
    svg.addEventListener('pointercancel', up);
  });

  return { el, update };
}
