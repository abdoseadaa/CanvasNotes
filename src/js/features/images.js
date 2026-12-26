// Image cards and image tools: a full-screen viewer with zoom and pan, crop,
// rotate and captions.
//
// Edits never touch the file. An image item stores:
//   iw, ih    natural size in pixels
//   crop      { x, y, w, h } in natural pixels (optional)
//   rotate    0 | 90 | 180 | 270, clockwise (optional)
//   caption   text under the image (optional)
//   dpr       pixels per CSS pixel for screen snips, so Tidy shows them at screen size

import { h, autosize, focusTA, iconBtn, clamp } from '../dom.js';
import { icon } from '../icons.js';
import { imageGeom, mediaUrl } from '../model.js';
import { api, fileMissing } from '../api.js';

// Cards on screen, by item id, so edits made in the viewer redraw them.
const live = new Map();

function refreshCards(it) {
  const set = live.get(it.id);
  if (!set) return;
  for (const fn of [...set]) fn();
}

function track(id, fn, el) {
  if (!live.has(id)) live.set(id, new Set());
  const set = live.get(id);
  const wrapped = () => {
    if (!el.isConnected) { set.delete(wrapped); if (!set.size) live.delete(id); return; }
    fn();
  };
  set.add(wrapped);
  return () => { set.delete(wrapped); if (!set.size) live.delete(id); };
}

export const isEdited = (it) => !!(it.crop || (it.rotate && it.rotate % 360));

/**
 * The picture with crop and rotation applied through CSS. Its width is 100% of
 * its parent and its height follows from the aspect ratio.
 * opts.full: ignore the crop (the crop tool shows the whole image).
 */
export function imageView(it, opts = {}) {
  const g = imageGeom(opts.full ? { ...it, crop: null } : it);
  const wrap = h('div', { class: 'imgv' });
  const img = h('img', { class: 'imgv-img', src: mediaUrl(it.file), alt: it.caption || '', draggable: 'false' });
  if (!g.iw || !g.ih || (!g.cropped && !g.rot)) {
    wrap.classList.add('plain');
    if (g.iw && g.ih) wrap.style.aspectRatio = `${g.iw} / ${g.ih}`;
    wrap.append(img);
    return wrap;
  }
  wrap.style.aspectRatio = `${g.ew} / ${g.eh}`;
  const inner = h('div', { class: 'imgv-in' });
  // The inner box is the crop, unrotated; rotating it about its center fills the frame.
  inner.style.width = `${(g.c.w / g.ew) * 100}%`;
  inner.style.height = `${(g.c.h / g.eh) * 100}%`;
  inner.style.transform = `translate(-50%, -50%) rotate(${g.rot}deg)`;
  Object.assign(img.style, {
    width: `${(g.iw / g.c.w) * 100}%`,
    height: `${(g.ih / g.c.h) * 100}%`,
    left: `${(-g.c.x / g.c.w) * 100}%`,
    top: `${(-g.c.y / g.c.h) * 100}%`,
  });
  inner.append(img);
  wrap.append(inner);
  return wrap;
}

function rotateItem(it) {
  const r = (imageGeom(it).rot + 90) % 360;
  if (r) it.rotate = r; else delete it.rotate;
}

function resetItem(it) {
  delete it.crop;
  delete it.rotate;
}

// ---------- card ----------

export function imageWidget(it, c) {
  const box = h('div', { class: `imgbox m-${c.mode}` });
  const tools = h('div', { class: 'img-tools' });
  let view = null;
  let cap = null;

  const missing = () => h('div', { class: 'img-missing' }, icon('image-off', 20), h('span', {}, fileMissing('Image')));

  function paint() {
    const v = imageView(it);
    const img = v.querySelector('img');
    img.addEventListener('error', () => {
      if (!v.isConnected) return;
      v.replaceWith(missing());
      tools.remove();
    });
    img.addEventListener('load', () => {
      // Old items may not know their size yet.
      if ((!it.iw || !it.ih) && img.naturalWidth) { it.iw = img.naturalWidth; it.ih = img.naturalHeight; }
    });
    v.addEventListener('dblclick', (e) => { e.preventDefault(); openLightbox(it); });
    if (view) view.replaceWith(v); else box.prepend(v);
    view = v;
    if (c.mode === 'tidy') {
      const g = imageGeom(it);
      box.style.maxWidth = `${Math.max(120, Math.round((g.ew || it.w) / (it.dpr || 1)))}px`;
    }
    drawTools();
    if (it.caption && !cap) addCaption(false);
    if (cap && document.activeElement !== cap.ta && cap.ta.value !== (it.caption || '')) { cap.ta.value = it.caption || ''; autosize(cap.ta); }
  }

  function drawTools() {
    const edited = isEdited(it);
    // replaceChildren() would show a null as the text "null".
    tools.replaceChildren(...[
      iconBtn('maximize-2', 'View full screen', () => openLightbox(it)),
      iconBtn('crop', 'Crop', () => openLightbox(it, { crop: true })),
      iconBtn('rotate-cw', 'Rotate', () => { rotateItem(it); paint(); c.change(); }),
      iconBtn('captions', it.caption ? 'Edit caption' : 'Add a caption', () => addCaption(true)),
      edited ? iconBtn('undo-2', 'Reset crop and rotation', () => { resetItem(it); paint(); c.change(); }) : null,
    ].filter(Boolean));
  }

  function addCaption(focus) {
    if (!cap) {
      const ta = h('textarea', { class: 'tx img-cap', rows: 1, placeholder: 'Add a caption', spellcheck: 'true', 'aria-label': 'Caption' });
      ta.value = it.caption || '';
      ta.addEventListener('input', () => { it.caption = ta.value; autosize(ta); c.change(); });
      ta.addEventListener('keydown', (e) => {
        if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); ta.blur(); }
      });
      ta.addEventListener('blur', () => {
        if (ta.value.trim()) return;
        // An empty caption goes away again.
        const had = !!it.caption;
        delete it.caption;
        ta.remove();
        cap = null;
        drawTools();
        if (had) c.change();
      });
      box.append(ta);
      cap = { ta };
      if (it.caption == null) it.caption = '';
      requestAnimationFrame(() => autosize(ta));
    }
    if (focus) focusTA(cap.ta, 'end');
  }

  box.append(tools);
  paint();
  const untrack = track(it.id, paint, box);
  box.cnDestroy = untrack;
  return box;
}

// ---------- full-screen viewer ----------

// Rotated-image coordinates (0..1) from natural-image coordinates, and back.
function natToRot(nx, ny, rot) {
  if (rot === 90) return [1 - ny, nx];
  if (rot === 180) return [1 - nx, 1 - ny];
  if (rot === 270) return [ny, 1 - nx];
  return [nx, ny];
}
function rotToNat(u, v, rot) {
  if (rot === 90) return [v, 1 - u];
  if (rot === 180) return [1 - u, 1 - v];
  if (rot === 270) return [1 - v, u];
  return [u, v];
}
function boxOf(a, b) {
  const x = Math.min(a[0], b[0]);
  const y = Math.min(a[1], b[1]);
  return { x, y, w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) };
}

let openViewer = null;

/** Opens the viewer on an image item. opts.crop starts the crop tool. */
export function openLightbox(start, opts = {}) {
  if (openViewer) openViewer.close();
  const board = api.board();
  if (!board || !start) return;
  const images = () => (opts.only ? [] : board.items).filter((i) => i.type === 'image' && i.file);
  const prevFocus = document.activeElement;

  let cur = start;
  let z = 1; // 1 = fit to screen
  let px = 0;
  let py = 0;
  let base = { w: 0, h: 0, nat: 1 };
  let cropping = false;
  let cr = null; // crop rectangle in rotated-image coordinates (0..1)

  const pic = h('div', { class: 'lb-pic' });
  const stage = h('div', { class: 'lb-stage' }, pic);
  const count = h('span', { class: 'lb-count' });
  const zoomLbl = h('button', { class: 'lb-zl', title: 'Fit to screen (0)', onclick: () => fit() });
  const resetBtn = lbBtn('undo-2', 'Reset crop and rotation', () => { resetItem(cur); edited(); show(cur); });
  const bar = h('div', { class: 'lb-bar' },
    count,
    h('div', { class: 'lb-gap' }),
    lbBtn('zoom-out', 'Zoom out (-)', () => zoomBy(1 / 1.25)),
    zoomLbl,
    lbBtn('zoom-in', 'Zoom in (+)', () => zoomBy(1.25)),
    h('span', { class: 'lb-sep' }),
    // opts.only: a picture that isn't an item of its own (in a database) can only be looked at.
    opts.only ? null : [lbBtn('rotate-cw', 'Rotate (R)', () => { rotateItem(cur); edited(); show(cur); }),
      lbBtn('crop', 'Crop (C)', () => startCrop()),
      resetBtn,
      h('span', { class: 'lb-sep' })],
    lbBtn('x', 'Close (Esc)', () => close()));
  const prev = h('button', { class: 'lb-nav lb-prev', 'aria-label': 'Previous image', title: 'Previous (Left arrow)', onclick: () => step(-1) }, icon('chevron-left', 28));
  const next = h('button', { class: 'lb-nav lb-next', 'aria-label': 'Next image', title: 'Next (Right arrow)', onclick: () => step(1) }, icon('chevron-right', 28));
  const capEl = h('div', { class: 'lb-cap' });

  const cropShade = h('div', { class: 'lb-crop-shade' });
  const cropRect = h('div', { class: 'lb-crop-rect' },
    h('i', { class: 'g1' }), h('i', { class: 'g2' }), h('i', { class: 'g3' }), h('i', { class: 'g4' }),
    ...['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map((d) => h('span', { class: `lb-hd h-${d}`, 'data-h': d })));
  const cropLayer = h('div', { class: 'lb-crop' }, h('div', { class: 'lb-crop-clip' }, cropShade), cropRect);
  const cropBar = h('div', { class: 'lb-cropbar' },
    h('span', { class: 'lb-crop-hint' }, 'Drag the corners or edges'),
    h('button', { class: 'lb-tbtn', onclick: () => { cr = { x: 0, y: 0, w: 1, h: 1 }; drawCrop(); } }, 'Reset'),
    h('button', { class: 'lb-tbtn', onclick: () => endCrop(false) }, 'Cancel'),
    h('button', { class: 'lb-tbtn primary', onclick: () => endCrop(true) }, 'Apply'));

  const root = h('div', { class: 'lb', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Image viewer', tabindex: '-1' },
    stage, bar, prev, next, capEl, cropBar);
  document.body.append(root);
  root.focus({ preventScroll: true });

  function lbBtn(name, label, fn) {
    return h('button', { class: 'lb-btn', 'aria-label': label, title: label, onclick: fn }, icon(name, 18));
  }

  function edited() {
    refreshCards(cur);
    api.change();
  }

  function show(it) {
    cur = it;
    z = 1; px = 0; py = 0;
    pic.replaceChildren(imageView(it, { full: cropping }));
    if (cropping) pic.append(cropLayer);
    const list = images();
    const i = list.indexOf(it);
    count.textContent = list.length > 1 && i >= 0 ? `${i + 1} of ${list.length}` : '';
    const many = list.length > 1;
    prev.hidden = !many || cropping;
    next.hidden = !many || cropping;
    capEl.textContent = it.caption || '';
    capEl.hidden = !it.caption || cropping;
    resetBtn.hidden = !isEdited(it);
    layout();
  }

  function layout() {
    const g = imageGeom(cropping ? { ...cur, crop: null } : cur);
    const ew = g.ew || 800;
    const eh = g.eh || 600;
    const sw = Math.max(100, stage.clientWidth - (cropping ? 80 : 140));
    const sh = Math.max(100, stage.clientHeight - (cropping ? 150 : 140));
    const dpr = cur.dpr || 1;
    const s = Math.min(sw / ew, sh / eh, 1 / dpr);
    base = { w: ew * s, h: eh * s, nat: ew / dpr };
    pic.style.width = `${base.w}px`;
    pic.style.height = `${base.h}px`;
    apply();
    if (cropping) drawCrop();
  }

  function apply() {
    pic.style.transform = `translate(calc(-50% + ${px}px), calc(-50% + ${py}px)) scale(${z})`;
    zoomLbl.textContent = `${Math.round(((z * base.w) / base.nat) * 100)}%`;
    stage.classList.toggle('zoomed', z > 1.001);
  }

  function zoomAt(cx, cy, factor) {
    if (cropping) return;
    const r = stage.getBoundingClientRect();
    const ox = cx - (r.left + r.width / 2);
    const oy = cy - (r.top + r.height / 2);
    const nz = clamp(z * factor, 0.25, Math.max(8, (base.nat / base.w) * 4));
    px = ox - ((ox - px) / z) * nz;
    py = oy - ((oy - py) / z) * nz;
    z = nz;
    if (z <= 1) { px = 0; py = 0; }
    apply();
  }
  function zoomBy(f) {
    const r = stage.getBoundingClientRect();
    zoomAt(r.left + r.width / 2, r.top + r.height / 2, f);
  }
  function fit() { z = 1; px = 0; py = 0; apply(); }

  function step(d) {
    if (cropping) return;
    const list = images();
    if (list.length < 2) return;
    const i = list.indexOf(cur);
    show(list[(i + d + list.length) % list.length]);
  }

  // ---- panning ----

  stage.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || cropping) return;
    e.preventDefault();
    const sx = e.clientX;
    const sy = e.clientY;
    const p0 = [px, py];
    let moved = false;
    stage.setPointerCapture(e.pointerId);
    stage.classList.add('panning');
    const move = (ev) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return;
      moved = true;
      px = p0[0] + ev.clientX - sx;
      py = p0[1] + ev.clientY - sy;
      apply();
    };
    const up = (ev) => {
      stage.removeEventListener('pointermove', move);
      stage.removeEventListener('pointerup', up);
      stage.removeEventListener('pointercancel', up);
      stage.classList.remove('panning');
      // A click on the dark background closes the viewer.
      if (!moved && ev.type === 'pointerup' && !pic.contains(document.elementFromPoint(ev.clientX, ev.clientY))) close();
    };
    stage.addEventListener('pointermove', move);
    stage.addEventListener('pointerup', up);
    stage.addEventListener('pointercancel', up);
  });
  stage.addEventListener('dblclick', (e) => {
    if (cropping) return;
    if (z > 1.001 || Math.abs(base.w - base.nat) < 1) fit();
    else zoomAt(e.clientX, e.clientY, base.nat / base.w / z);
  });
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : 1;
    zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * unit * 0.0018));
  }, { passive: false });

  // ---- crop ----

  function startCrop() {
    if (opts.only) return;
    if (cropping) return;
    const g = imageGeom(cur);
    if (!g.iw || !g.ih) return;
    cropping = true;
    root.classList.add('cropping');
    if (g.cropped) {
      const a = natToRot(g.c.x / g.iw, g.c.y / g.ih, g.rot);
      const b = natToRot((g.c.x + g.c.w) / g.iw, (g.c.y + g.c.h) / g.ih, g.rot);
      cr = boxOf(a, b);
    } else {
      cr = { x: 0, y: 0, w: 1, h: 1 };
    }
    show(cur);
  }

  function endCrop(save) {
    if (!cropping) return;
    if (save && cr) {
      const g = imageGeom(cur);
      const a = rotToNat(cr.x, cr.y, g.rot);
      const b = rotToNat(cr.x + cr.w, cr.y + cr.h, g.rot);
      const n = boxOf(a, b);
      const x = clamp(Math.round(n.x * g.iw), 0, g.iw - 1);
      const y = clamp(Math.round(n.y * g.ih), 0, g.ih - 1);
      const w = clamp(Math.round(n.w * g.iw), 1, g.iw - x);
      const hh = clamp(Math.round(n.h * g.ih), 1, g.ih - y);
      const full = x <= 1 && y <= 1 && w >= g.iw - 2 && hh >= g.ih - 2;
      const before = JSON.stringify(cur.crop || null);
      if (full) delete cur.crop; else cur.crop = { x, y, w, h: hh };
      if (JSON.stringify(cur.crop || null) !== before) edited();
    }
    cropping = false;
    root.classList.remove('cropping');
    show(cur);
  }

  function drawCrop() {
    if (!cr) return;
    const st = { left: `${cr.x * 100}%`, top: `${cr.y * 100}%`, width: `${cr.w * 100}%`, height: `${cr.h * 100}%` };
    Object.assign(cropShade.style, st);
    Object.assign(cropRect.style, st);
  }

  cropLayer.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const r = pic.getBoundingClientRect();
    const min = Math.min(0.5, 24 / Math.max(1, r.width));
    const minH = Math.min(0.5, 24 / Math.max(1, r.height));
    const pt = (ev) => [clamp((ev.clientX - r.left) / r.width, 0, 1), clamp((ev.clientY - r.top) / r.height, 0, 1)];
    const handle = e.target.dataset && e.target.dataset.h;
    const start = pt(e);
    const c0 = { ...cr };
    const inside = start[0] >= cr.x && start[0] <= cr.x + cr.w && start[1] >= cr.y && start[1] <= cr.y + cr.h;
    const mode = handle || (inside ? 'move' : 'new');
    cropLayer.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const [u, v] = pt(ev);
      if (mode === 'move') {
        cr.x = clamp(c0.x + u - start[0], 0, 1 - c0.w);
        cr.y = clamp(c0.y + v - start[1], 0, 1 - c0.h);
      } else if (mode === 'new') {
        const b = boxOf(start, [u, v]);
        cr = { x: b.x, y: b.y, w: Math.max(min, b.w), h: Math.max(minH, b.h) };
        cr.x = Math.min(cr.x, 1 - cr.w);
        cr.y = Math.min(cr.y, 1 - cr.h);
      } else {
        let x1 = c0.x; let y1 = c0.y; let x2 = c0.x + c0.w; let y2 = c0.y + c0.h;
        if (mode.includes('w')) x1 = clamp(u, 0, x2 - min);
        if (mode.includes('e')) x2 = clamp(u, x1 + min, 1);
        if (mode.includes('n')) y1 = clamp(v, 0, y2 - minH);
        if (mode.includes('s')) y2 = clamp(v, y1 + minH, 1);
        cr = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
      }
      drawCrop();
    };
    const up = () => {
      cropLayer.removeEventListener('pointermove', move);
      cropLayer.removeEventListener('pointerup', up);
      cropLayer.removeEventListener('pointercancel', up);
    };
    cropLayer.addEventListener('pointermove', move);
    cropLayer.addEventListener('pointerup', up);
    cropLayer.addEventListener('pointercancel', up);
  });

  // ---- keys and lifetime ----

  function onKey(e) {
    // The viewer is modal: board shortcuts (undo, tools) wait until it closes.
    e.stopPropagation();
    const k = e.key;
    let handled = true;
    if (k === 'Escape') { if (cropping) endCrop(false); else close(); }
    else if (k === 'Enter' && cropping) endCrop(true);
    else if (k === 'ArrowLeft') step(-1);
    else if (k === 'ArrowRight') step(1);
    else if ((k === '+' || k === '=') && !cropping) zoomBy(1.25);
    else if (k === '-' && !cropping) zoomBy(1 / 1.25);
    else if (k === '0' && !cropping) fit();
    else if (k.toLowerCase() === 'r' && !e.ctrlKey && !cropping && !opts.only) { rotateItem(cur); edited(); show(cur); }
    else if (k.toLowerCase() === 'c' && !e.ctrlKey && !cropping) startCrop();
    else handled = false;
    if (handled) e.preventDefault();
  }
  const onResize = () => layout();
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', onResize);

  function close() {
    if (!root.isConnected) return;
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    root.remove();
    openViewer = null;
    if (prevFocus && prevFocus.isConnected && prevFocus.focus) prevFocus.focus({ preventScroll: true });
  }

  openViewer = { close };
  show(cur);
  if (opts.crop) startCrop();
  return openViewer;
}

/** Closes the viewer if it is open (e.g. when the board changes). */
export function closeLightbox() {
  if (openViewer) openViewer.close();
}
