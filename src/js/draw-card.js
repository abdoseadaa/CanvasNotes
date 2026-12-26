// A drawing on a card, in Tidy and Space, and the same drawing over the whole
// window. The card is a window onto the drawing: hold the right button and drag
// to choose which part it shows.
//
// Also the `drawref` item, which shows a drawing from this board or another one.

import { h, iconBtn } from './dom.js';
import { icon } from './icons.js';
import { api, on, emit } from './api.js';
import { isViewOnly } from './shared-boards.js';
import { openMenu, toast } from './ui.js';
import { heightGrip } from './height-grip.js';
import { elsOf, isScene, isInk, toScene, camOf, inkBounds, cardHeight, drawingName, MIN_CARD } from './draw-core.js';
import { drawingSvgNode } from './draw-dom.js';
import { createDrawEditor } from './draw-editor.js';

// ---------- a still picture ----------

/** A drawing as a card shows it. The returned element has paint(). */
export function stillOf(get) {
  const box = h('div', { class: 'dw-still' });
  let w = 0;
  let hh = 0;
  box.paint = () => {
    const it = get();
    if (!it) { box.replaceChildren(); return; }
    const els = elsOf(it);
    const svg = drawingSvgNode(it, { els });
    svg.classList.add('dw-svg');
    if (!isInk(it) && w && hh) {
      const c = isScene(it) ? camOf(it, els, w, hh) : { cx: 320, cy: 140, z: 1 };
      svg.setAttribute('viewBox', `${c.cx - w / 2 / c.z} ${c.cy - hh / 2 / c.z} ${w / c.z} ${hh / c.z}`);
    } else if (!isScene(it)) svg.setAttribute('viewBox', `0 0 ${+it.vw || 640} ${+it.vh || 280}`);
    svg.removeAttribute('width');
    svg.removeAttribute('height');
    box.replaceChildren(svg);
  };
  const ro = new ResizeObserver(() => {
    if (!box.clientWidth || (box.clientWidth === w && box.clientHeight === hh)) return;
    w = box.clientWidth;
    hh = box.clientHeight;
    box.paint();
  });
  ro.observe(box);
  box.stop = () => ro.disconnect();
  return box;
}

// ---------- the card ----------

const kept = new Map(); // item id -> when its card went away while being drawn on (undo builds it again)

export function drawingWidget(it, c) {
  const still = stillOf(() => it);
  const ink = isInk(it);
  const box = h('div', { class: `drawing${ink ? ' ink' : ' card dw-frame-card'}` });
  let ed = null;
  const full = () => openDrawing(it.id);

  box.cnLayout = () => {
    box.style.height = ink ? '' : `${cardHeight(it)}px`;
    if (ink) box.style.aspectRatio = `${Math.max(1, it.w)} / ${Math.max(1, cardHeight(it))}`;
    if (ink && c.mode === 'tidy') box.style.maxWidth = `${Math.max(40, it.w)}px`;
  };
  box.cnLayout();

  const btn = (name, label, run) => iconBtn(name, label, (e) => { e.stopPropagation(); run(e); }, 'dw-cbtn');
  const tools = h('div', { class: 'dw-ctools' }, ink ? null : btn('pencil', 'Draw here', () => start()), btn('maximize-2', 'Full window', full));
  tools.addEventListener('pointerdown', (e) => e.stopPropagation());
  tools.addEventListener('dblclick', (e) => e.stopPropagation());
  const name = h('div', { class: 'dw-name', dir: 'auto' }, it.title || '');
  const hint = h('div', { class: 'dw-empty' }, h('div', { class: 'dw-empty-t' }, c.mode === 'tidy' ? 'Draw here' : 'Double-click to draw'));
  const repaint = () => { still.paint(); name.textContent = it.title || ''; name.hidden = !it.title; hint.hidden = ink || elsOf(it).length > 0; };
  repaint();
  box.append(still, hint, name, tools);

  /** Turns the card into an editor. e: the press that did it. */
  function start(e, resume = false) {
    if (ed || isViewOnly(api.openId())) return;
    ed = createDrawEditor({
      key: `card:${it.id}`, card: true, resume, item: () => it, change: () => { c.change(); emit('drawing:changed', { id: it.id, from: box }); }, onExpand: full, onEscape: stop,
      tool: elsOf(it).length ? 'select' : 'pen',
    });
    still.hidden = true;
    hint.hidden = true;
    box.classList.add('drawing-on');
    box.insertBefore(ed.el, name);
    window.addEventListener('pointerdown', outside, true);
    ed.focus();
    if (e) ed.press(e);
  }
  function stop() {
    if (!ed) return;
    const was = ed;
    ed = null;
    window.removeEventListener('pointerdown', outside, true);
    was.destroy();
    box.classList.remove('drawing-on');
    still.hidden = false;
    repaint();
  }
  const outside = (e) => { if (!ed.contains(e.target) && !tools.contains(e.target) && !(e.target.closest && e.target.closest('.menu, .popover, .toasts, .h-grip'))) stop(); };

  if (!ink) {
    still.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); });
    still.addEventListener('pointerdown', (e) => {
      // In Space a card is moved by dragging it, so drawing starts with a double-click there.
      if (e.button === 2 || (e.button === 0 && c.mode === 'tidy' && !e.shiftKey && !c.free)) { e.preventDefault(); e.stopPropagation(); start(e); }
    });
    if (c.mode === 'tidy') box.append(heightGrip(it, c, { min: MIN_CARD[1], max: 3000, onSize: box.cnLayout }));
  }
  still.addEventListener('dblclick', (e) => { e.stopPropagation(); e.preventDefault(); if (ink) full(); else start(); });
  box.cnSelTools = [h('button', { class: 'sel-btn dw-seltool', title: ink ? 'Edit the drawing' : 'Draw here', 'aria-label': ink ? 'Edit the drawing' : 'Draw here', onclick: () => (ink ? full() : start()) }, icon('pencil', 16)),
    h('button', { class: 'sel-btn dw-seltool', title: 'Full window', 'aria-label': 'Full window', onclick: full }, icon('maximize-2', 15)), h('div', { class: 'so-bar-sep' })];

  const off = on('drawing:changed', (d) => { if (d.id === it.id && d.from !== box) { box.cnLayout(); if (ed) ed.reload(); else repaint(); } });
  box.cnFocus = () => start();
  box.cnDestroy = () => {
    if (ed) { kept.set(it.id, performance.now()); const e = ed; ed = null; window.removeEventListener('pointerdown', outside, true); e.destroy(); }
    off();
    still.stop();
  };
  // Undo draws the page again: go on where we were.
  if (performance.now() - (kept.get(it.id) || -9999) < 400) queueMicrotask(() => { if (box.isConnected) start(null, true); });
  kept.delete(it.id);
  return box;
}

// ---------- the whole window ----------

let open = null; // { close, id }

/** Opens a drawing of the open board over everything. */
export function openDrawing(id) {
  if (open) open.close();
  const find = () => { const b = api.board(); return (b && b.items.find((x) => x.id === id && x.type === 'drawing')) || null; };
  let it = find();
  if (!it) return;
  const mode = api.mode();
  toScene(it);
  // Ink on the canvas keeps its size there, however much is added.
  const b0 = it.bare ? inkBounds(it.els) : null;
  const scale = b0 ? it.w / b0.w : 1;
  let dirty = false;

  const title = h('input', { class: 'dw-title', value: it.title || '', placeholder: drawingName({ ...it, title: '' }, api.board().items), 'aria-label': 'Name of the drawing', spellcheck: 'false', dir: 'auto', maxlength: 120, readonly: isViewOnly(api.openId()) || null });
  title.addEventListener('input', () => { const v = title.value.trim(); if (v) it.title = v; else delete it.title; dirty = true; api.change(); });
  title.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); ed.focus(); } });
  const more = iconBtn('ellipsis', 'More', () => { const r = more.getBoundingClientRect(); openMenu({ x: r.left, y: r.bottom + 6 }, ed.fileMenu()); });
  const ed = createDrawEditor({
    key: `draw:${id}`,
    item: () => it,
    change: () => { if (find() === it) { dirty = true; api.change(); } },
    left: h('div', { class: 'dw-box dw-titlebox' }, icon('pencil', 15), title),
    right: h('div', { class: 'dw-box' }, more, h('button', { class: 'btn dw-collapse', title: 'Back to the page (Esc)', onclick: () => close() }, icon('minimize-2', 15), 'Collapse')),
    onEscape: () => close(),
  });
  const wrap = h('div', { class: 'dw-window', role: 'dialog', 'aria-label': 'Drawing' }, ed.el);
  document.body.append(wrap);
  document.body.classList.add('dw-open');
  ed.focus();

  const offs = [
    on('view:rendered', (v) => { const now = find(); if (!now || v.mode !== mode) { close(true); return; } if (now === it) return; it = now; title.value = it.title || ''; ed.reload(); }),
    on('board:opened', () => close(true)),
    on('board:locked', () => close(true)),
  ];
  function close(gone = false) {
    if (!open || open.wrap !== wrap) return;
    offs.forEach((off) => off());
    ed.destroy();
    open = null;
    wrap.remove();
    document.body.classList.remove('dw-open');
    if (gone || find() !== it) return;
    if (it.bare && dirty) {
      const b = inkBounds(it.els);
      if (!b) api.board().items.splice(api.board().items.indexOf(it), 1);
      else if (b0) { it.x = Math.round(it.x + (b.x - b0.x) * scale); it.y = Math.round(it.y + (b.y - b0.y) * scale); it.w = Math.round(b.w * scale * 10) / 10; }
      api.change();
      api.rerender();
    } else emit('drawing:changed', { id });
  }
  open = { close, wrap, id };
}
export const closeDrawing = () => { if (open) open.close(); };

// ---------- a drawing from somewhere else ----------

/** { board, item, n, gone } of the drawing a card points at. */
async function sourceOf(it) {
  const b = api.board();
  if (b && b.id === it.board) { const item = b.items.find((x) => x.id === it.item && x.type === 'drawing'); return item ? { item, own: true, name: drawingName(item, b.items) } : null; }
  const r = await window.cn.invoke('x:draw:get', it.board, it.item).catch(() => null);
  return r && r.item ? { item: r.item, board: r.board, name: drawingName(r.item) === 'Drawing' ? `Drawing ${r.n}` : drawingName(r.item) } : null;
}

/** The first drawing mentioned in stored rich text: { board, item }, or null. */
export function mentionedDrawing(html) {
  if (!html || !html.includes('data-item')) return null;
  const a = new DOMParser().parseFromString(html, 'text/html').querySelector('a[data-board][data-item]');
  return a ? { board: a.dataset.board, item: a.dataset.item } : null;
}

/** A small picture of a mentioned drawing, for cards in Kanban. A click opens the drawing (the card's own link handling). */
export function drawingPicture(ref) {
  const el = h('a', { class: 'dw-pic', 'data-board': ref.board, 'data-item': ref.item, title: 'Open the drawing', hidden: true });
  sourceOf(ref).then((s) => { if (s && elsOf(s.item).length) { el.append(drawingSvgNode(s.item, { pad: 14 })); el.hidden = false; } });
  return el;
}

export function goToDrawing(boardId, id) {
  const b = api.board();
  if (b && b.id === boardId) {
    if (!b.items.some((x) => x.id === id)) { toast('That drawing was deleted.'); return; }
    api.setMode('draw');
    requestAnimationFrame(() => emit('draw:show', id));
    return;
  }
  if (!(api.library().boards || []).some((x) => x.id === boardId)) { toast('That board was deleted.'); return; }
  api.openBoard(boardId, { draw: id });
}

export function drawrefWidget(it, c) {
  let src = it.snap ? { item: it.snap, name: drawingName(it.snap) } : null;
  const box = h('div', { class: 'card drawref' });
  const still = stillOf(() => src && src.item);
  const title = h('span', { class: 'dw-ref-t', dir: 'auto' });
  const from = h('span', { class: 'dw-ref-from', dir: 'auto' });
  const go = () => { if (src) goToDrawing(it.board, it.item); };
  const edit = iconBtn('maximize-2', 'Full window', () => { if (src && src.own) openDrawing(it.item); });
  const head = h('div', { class: 'dw-ref-head' }, icon('pencil', 14), title, from, edit, iconBtn('external-link', 'Open the drawing', go));
  const msg = h('div', { class: 'dw-empty' });
  box.append(head, still, msg);
  box.cnLayout = () => { box.style.height = `${Math.max(MIN_CARD[1], Math.min(3000, +it.height || 320))}px`; };
  box.cnLayout();
  let turn = 0;
  const put = () => {
    title.textContent = src ? src.name : 'Drawing';
    from.textContent = src && src.board ? `from ${src.board}` : '';
    edit.hidden = !(src && src.own);
    msg.textContent = src ? '' : 'This drawing was deleted, or its board is locked.';
    msg.hidden = !!src;
    still.paint();
  };
  async function load() {
    const mine = ++turn;
    const s = await sourceOf(it);
    if (mine !== turn) return;
    src = s;
    box.removeAttribute('data-pending');
    put();
  }
  put();
  msg.hidden = true;
  still.addEventListener('dblclick', (e) => { e.stopPropagation(); if (src && src.own) openDrawing(it.item); else go(); });
  if (c.mode === 'tidy') box.append(heightGrip(it, c, { min: MIN_CARD[1], max: 3000, onSize: box.cnLayout }));
  if (it.snap) return box;
  box.setAttribute('data-pending', '');
  load();
  const offs = [on('drawing:changed', (d) => { if (d.id === it.item) load(); }), on('drawings:elsewhere', (ids) => { if (ids.includes(it.board)) load(); })];
  box.cnDestroy = () => { turn++; offs.forEach((off) => off()); still.stop(); };
  return box;
}
