// Free cards in Tidy: a sticker, picture or other card lifted out of its row
// and put anywhere on the page, over or beside the text.
//
// The place is it.free = { x, y, z }: x from the middle of the page to the
// card's left edge, y from the top of the row it belongs to. Its own row stays
// in the page with no height, just before that row, so a card moves along with
// the text it was put beside and board.items keeps an order that makes sense in
// the other views and in exports. The width is it.w, as in Space.

import { h, autosizeIn } from './dom.js';

const EDGE = 8; // px kept between a card and the sides of the view
const FIXED = ['text', 'divider', 'frame', 'arrow', 'soundpin']; // these stay in rows
const DIRECT = ['sticker', 'image']; // dragging these lifts them; others have it in their menu
const KEEP = 'button, input, select, video[controls], audio, iframe, a[href], .stk-size, .h-grip, .tbl, .pad svg, .wave, .menu';

export const canFree = (it) => !FIXED.includes(it.type);
export const isFree = (it) => !!it && !!it.free && canFree(it) && Number.isFinite(it.free.x) && Number.isFinite(it.free.y);

/**
 * opts: { board, ctx, scroller, col, tail, rows (id -> row), rerow(it) => row, menu(it, at) }
 */
export function setupFree({ board, ctx, scroller, col, tail, rows, rerow, menu }) {
  const flowRows = () => [...col.querySelectorAll(':scope > .blk:not(.blk-free)')];
  const bodyOf = (row) => row.querySelector(':scope > .blk-body');
  const topZ = () => board.items.reduce((n, i) => Math.max(n, isFree(i) ? i.free.z || 0 : 0), 0) + 1;

  function place(it, row) {
    row.style.setProperty('--fx', `${Math.round(it.free.x)}px`);
    row.style.setProperty('--fy', `${Math.round(it.free.y)}px`);
    row.style.setProperty('--fw', `${Math.round(it.w)}px`);
    row.style.setProperty('--fz', String(Math.min(9999, 1 + (it.free.z || 0))));
  }

  /** Puts the card's left top corner at a point of the window, inside the page. */
  function putAt(it, row, left, top) {
    const r = row.getBoundingClientRect();
    const s = scroller.getBoundingClientRect();
    const body = bodyOf(row);
    const minX = s.left + EDGE;
    const maxX = s.left + scroller.clientWidth - body.offsetWidth - EDGE;
    const minY = s.top - scroller.scrollTop + EDGE;
    const maxY = col.getBoundingClientRect().bottom - body.offsetHeight - EDGE;
    it.free.x = Math.max(minX, Math.min(maxX, left)) - r.left - r.width / 2;
    it.free.y = Math.max(minY, Math.min(Math.max(minY, maxY), top)) - r.top;
    place(it, row);
  }

  /** Moves the card's row next to the text it is beside now. */
  function anchor(it, row) {
    const { left, top } = bodyOf(row).getBoundingClientRect();
    let near = null;
    for (const r of flowRows()) { if (near && r.getBoundingClientRect().top > top + 8) break; near = r; }
    let next = row.nextElementSibling;
    while (next && next.classList.contains('blk-free')) next = next.nextElementSibling;
    if (next !== (near || tail)) { // moving a row reloads what it shows, so only when it has to
      board.items.splice(board.items.indexOf(it), 1);
      const at = near ? board.items.findIndex((i) => i.id === near.dataset.id) : board.items.length;
      board.items.splice(at, 0, it);
      (near || tail).before(row);
    }
    putAt(it, row, left, top);
  }

  function lift(it, row) {
    it.free = { x: 0, y: 0, z: topZ() };
    row.classList.add('blk-free');
    dress(it, row);
    place(it, row);
  }

  /** The corner that sets the size. Stickers have their own. */
  function dress(it, row) {
    if (it.type === 'sticker' || row.querySelector('.free-size')) return;
    const grip = h('div', { class: 'stk-size free-size', title: 'Drag to resize' });
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const x0 = e.clientX;
      const y0 = e.clientY;
      const w0 = it.w;
      const h0 = it.height;
      const inner = bodyOf(row).firstElementChild;
      const left = bodyOf(row).getBoundingClientRect().left;
      const max = scroller.getBoundingClientRect().left + scroller.clientWidth - left - EDGE;
      const move = (ev) => {
        it.w = Math.round(Math.max(100, Math.min(max, w0 + ev.clientX - x0)));
        if (it.type === 'shape') { it.height = Math.round(Math.max(24, h0 + ev.clientY - y0)); if (inner.cnLayout) inner.cnLayout(); }
        place(it, row);
        autosizeIn(row);
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        document.body.classList.remove('grabbing');
        if (it.w !== w0 || it.height !== h0) ctx.change();
      };
      document.body.classList.add('grabbing'); // keeps frames from taking the pointer
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
    bodyOf(row).append(grip);
  }

  function startDrag(e, it, row, onClick) {
    if (e.button !== 0) return;
    const body = bodyOf(row);
    const card = isFree(it) ? body : body.firstElementChild;
    const from = card.getBoundingClientRect();
    const dx = e.clientX - from.left;
    const dy = e.clientY - from.top;
    let on = false;
    let last = e;
    let raf = 0;
    const follow = () => {
      raf = 0;
      if (!on) return;
      const s = scroller.getBoundingClientRect();
      const by = last.clientY < s.top + 40 ? -12 : last.clientY > s.bottom - 40 ? 12 : 0;
      const was = scroller.scrollTop;
      if (by) scroller.scrollTop += by;
      putAt(it, row, last.clientX - dx, last.clientY - dy);
      if (by && scroller.scrollTop !== was) raf = requestAnimationFrame(follow);
    };
    const move = (ev) => {
      last = ev;
      if (!on) {
        if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 5) return;
        on = true;
        const ae = document.activeElement;
        if (ae && row.contains(ae)) ae.blur();
        if (!isFree(it)) {
          if (it.type !== 'sticker') it.w = Math.round(from.width);
          lift(it, row);
        } else it.free.z = topZ();
        row.classList.add('free-moving');
        document.body.classList.add('grabbing');
      }
      const sel = window.getSelection();
      if (sel && sel.rangeCount) sel.removeAllRanges();
      if (!raf) raf = requestAnimationFrame(follow);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (!on) { if (onClick) onClick(); return; }
      if (raf) cancelAnimationFrame(raf);
      follow();
      on = false;
      cancelAnimationFrame(raf);
      row.classList.remove('free-moving');
      document.body.classList.remove('grabbing');
      // The click that ends a drag isn't a click on the card.
      const eat = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
      window.addEventListener('click', eat, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', eat, true));
      anchor(it, row);
      ctx.change();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  return {
    startDrag,
    /** The card changed its own size. */
    moved(it) { const row = rows.get(it.id); if (row) place(it, row); },
    /** Wires up a new row. */
    attach(it, row) {
      if (!canFree(it)) return;
      const free = isFree(it);
      if (free) { row.classList.add('blk-free'); dress(it, row); place(it, row); }
      const body = bodyOf(row);
      if (free || DIRECT.includes(it.type)) {
        row.classList.add('free-drag'); // tidy-select.js leaves these alone
        body.addEventListener('dragstart', (e) => e.preventDefault());
        body.addEventListener('pointerdown', (e) => {
          const t = e.target;
          if (t.closest(KEEP) || (t.closest('textarea, [contenteditable="true"]') && t.contains(document.activeElement))) return;
          if (!isFree(it) && t.closest('textarea')) return;
          startDrag(e, it, row, null);
        });
        body.addEventListener('contextmenu', (e) => {
          if (e.target.closest('textarea, input, [contenteditable="true"]')) return;
          e.preventDefault();
          menu(it, { x: e.clientX, y: e.clientY });
        });
      }
    },
    /** Lifts a card from the menu: into the margin beside the text when there's room. */
    release(it) {
      const old = rows.get(it.id);
      const from = bodyOf(old).firstElementChild.getBoundingClientRect();
      if (it.type === 'image') it.w = Math.round(from.width);
      it.w = Math.min(it.w || 300, scroller.clientWidth - EDGE * 2);
      it.free = { x: 0, y: 0, z: topZ() };
      const row = rerow(it);
      const page = row.getBoundingClientRect();
      const room = scroller.getBoundingClientRect().left + scroller.clientWidth - page.right;
      const left = room > it.w + 32 ? page.right + 24 : page.right - it.w;
      let top = from.top;
      putAt(it, row, left, top);
      // Below the free cards already there.
      const others = [...col.querySelectorAll(':scope > .blk-free')].filter((r) => r !== row).map((r) => bodyOf(r).getBoundingClientRect()).sort((a, b) => a.top - b.top);
      const me = bodyOf(row).getBoundingClientRect();
      for (const o of others) if (o.left < me.right && o.right > me.left && o.top < top + me.height && o.bottom > top) top = o.bottom + 12;
      if (top !== from.top) putAt(it, row, left, top);
      anchor(it, row);
      ctx.change();
    },
    putBack(it) {
      delete it.free;
      rerow(it).scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      ctx.change();
    },
    /** Puts a card that already has a row at a point of the window. */
    dropAt(it, at) {
      const row = rows.get(it.id);
      lift(it, row);
      const b = bodyOf(row);
      putAt(it, row, at.x - b.offsetWidth / 2, at.y - b.offsetHeight / 2);
      anchor(it, row);
      ctx.change();
    },
  };
}
