// Space view: the same items on a free canvas you can pan and zoom.

import { h, svgEl, autosizeIn, iconBtn, clamp, round1 } from './dom.js';
import { icon } from './icons.js';
import { newItem, parseVideo, estimateH, itemText, strokePath, pen, penVar, PEN_SIZES, uid } from './model.js';
import { renderWidget, penPicker } from './widgets.js';
import { pickFiles, promptLink, toast, isMenuOpen, openMenu } from './ui.js';
import { getInserts, getItemActions } from './api.js';
import { importFile } from './media.js';
import { recordVoice } from './recorder.js';
import { spaceObjects, OBJECT_TOOLS } from './space-objects.js';
import { connectDots } from './space-connect.js';
import { api, emit, settings } from './api.js';
import { snapRect, unionRect, intersects } from './space-snap.js';
import { createMinimap } from './space-minimap.js';
import { TINTS, TINTABLE, applyTint, tintDot } from './tints.js';
import { strokeEl, paintStroke, newStroke, addPoint, eraseAt, strokeWidth, penToolPicker, setPenTool } from './strokes.js';

const TOOLS = [
  { tool: 'select', icon: 'mouse-pointer-2', label: 'Select, move and type', key: 'v' },
  { tool: 'text', icon: 'type', label: 'Text', key: 't' },
  { tool: 'sticky', icon: 'sticky-note', label: 'Sticky note', key: 'n' },
  { tool: 'checklist', icon: 'list-checks', label: 'Checklist', key: 'c' },
  { tool: 'table', icon: 'table', label: 'Table', key: 'b' },
  { tool: 'image', icon: 'image', label: 'Image', key: 'i' },
  { tool: 'video', icon: 'clapperboard', label: 'Video link', key: 'l' },
  { tool: 'audio', icon: 'mic', label: 'Voice note', key: 'r' },
  { tool: 'draw', icon: 'pencil', label: 'Draw', key: 'd' },
  ...OBJECT_TOOLS, // shapes, frames and arrows (space-objects.js)
];

const MIN_W = { text: 60, sticky: 120, checklist: 160, image: 60, video: 220, audio: 220, drawing: 40, divider: 60, link: 200, pdf: 200 };
MIN_W.table = 140;
MIN_W.db = 320;
MIN_W.dblist = 320;
MIN_W.sticker = 40;
MIN_W.code = 200;
MIN_W.math = 100;
const ZMIN = 0.2;
const ZMAX = 3;
const SNAP_PX = 6; // snap distance on screen
const ERASER_PX = 9; // eraser radius on screen

/** Items need a place to be drawn at. A wrong one (others may write on a shared board) becomes the corner. */
function placeAll(items) {
  const FAR = 1e7;
  const ok = (n) => typeof n === 'number' && Math.abs(n) <= FAR;
  for (const it of items) {
    if (!ok(it.x)) it.x = 0;
    if (!ok(it.y)) it.y = 0;
    if (!ok(it.w) || it.w < 1) it.w = 320;
    if (it.h != null && !(ok(it.h) && it.h >= 0)) delete it.h;
    if (it.z != null && !ok(it.z)) delete it.z;
  }
}

export function renderSpace(container, board, ctx) {
  placeAll(board.items);
  const view = { x: 0, y: 0, z: 1, ...(board.view || {}) };
  let tool = 'select';
  const selected = new Set(); // ids of selected items
  let byHand = false; // cards were picked one by one, so their order means something
  let dots = null; // connection dots (space-connect.js)
  let sessionDrawing = null;
  let lastClient = null;
  let topZ = board.items.reduce((m, i) => Math.max(m, i.z || 0), 0);
  const frames = new Map();
  let chromeRaf = 0;
  let ui = null; // selection toolbar, guides, minimap (see buildInteractionUi)

  const root = h('div', { class: 'space tool-select', tabindex: '-1' });
  const world = h('div', { class: 'world' });
  const hint = h('div', { class: 'space-hint' },
    h('div', { class: 'space-hint-title' }, 'Click anywhere to start typing'),
    h('div', {}, 'Paste or drop images, links and files. Drag the background to move around.'));
  root.append(world, hint);

  // ---------- chrome ----------

  const toolBtns = new Map();
  const toolbar = h('div', { class: 'toolbar', role: 'toolbar', 'aria-label': 'Tools' }, TOOLS.map((t) => {
    const b = h('button', {
      class: 'tbtn', title: `${t.label} (${t.key.toUpperCase()})`, 'aria-label': t.label,
      onclick: () => pickTool(t.tool),
    }, icon(t.icon, 18));
    toolBtns.set(t.tool, b);
    return b;
  }));
  // Features add more things to insert (web links, PDFs, screen snips...).
  if (getInserts('toolbar').length) {
    const more = h('button', { class: 'tbtn', title: 'More', 'aria-label': 'More things to add' }, icon('ellipsis', 18));
    more.addEventListener('click', () => {
      pickTool('select');
      const r = more.getBoundingClientRect();
      openMenu({ x: r.right + 8, y: r.top, flipY: r.bottom }, getInserts('toolbar').map((ins) => ({
        label: ins.label, icon: ins.icon,
        onClick: async () => {
          const items = await ins.run({ rect: r, mode: 'space' });
          if (items && items.length && root.isConnected) insertItems(items, null, true);
        },
      })));
    });
    toolbar.append(more);
  }
  const sizeBtns = PEN_SIZES.map((s) => h('button', {
    class: `pen-size${pen.size === s ? ' on' : ''}`, 'aria-label': `Pen size ${s}`, title: ['Thin', 'Medium', 'Thick'][PEN_SIZES.indexOf(s)],
    onclick: () => { pen.size = s; sizeBtns.forEach((b) => b.classList.toggle('on', b === sizeBtns[PEN_SIZES.indexOf(s)])); },
  }, h('span', { style: { width: `${s + 2}px`, height: `${s + 2}px` } })));
  const penBar = h('div', { class: 'penbar' }, penPicker(), h('div', { class: 'penbar-sep' }), sizeBtns);
  const zoomLabel = h('button', { class: 'zlabel', title: 'Reset to 100% (Ctrl+0)', onclick: () => zoomTo(1) });
  const zoomBar = h('div', { class: 'zoombar' },
    iconBtn('minus', 'Zoom out (Ctrl+-)', () => zoomBy(1 / 1.2)),
    zoomLabel,
    iconBtn('plus', 'Zoom in (Ctrl+=)', () => zoomBy(1.2)),
    iconBtn('maximize', 'Show everything', fit));
  root.append(toolbar, penBar, zoomBar);
  container.append(root);
  ui = buildInteractionUi();

  // ---------- view transform ----------

  function applyView() {
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.z})`;
    const g = 20 * view.z;
    root.style.backgroundSize = `${g}px ${g}px`;
    root.style.backgroundPosition = `${view.x}px ${view.y}px`;
    zoomLabel.textContent = `${Math.round(view.z * 100)}%`;
    emit('space:view', view);
    scheduleChrome();
  }
  function saveView() {
    board.view = { x: Math.round(view.x), y: Math.round(view.y), z: Math.round(view.z * 1000) / 1000 };
    ctx.change();
  }
  let viewTimer = null;
  const saveViewSoon = () => { clearTimeout(viewTimer); viewTimer = setTimeout(saveView, 500); };

  function toWorld(cx, cy) {
    const r = root.getBoundingClientRect();
    return { x: (cx - r.left - view.x) / view.z, y: (cy - r.top - view.y) / view.z };
  }
  function center() {
    const r = root.getBoundingClientRect();
    return toWorld(r.left + r.width / 2 + 30, r.top + r.height / 2);
  }
  function zoomAt(cx, cy, factor) {
    const r = root.getBoundingClientRect();
    const px = cx - r.left;
    const py = cy - r.top;
    const wx = (px - view.x) / view.z;
    const wy = (py - view.y) / view.z;
    view.z = clamp(view.z * factor, ZMIN, ZMAX);
    view.x = px - wx * view.z;
    view.y = py - wy * view.z;
    applyView();
    saveViewSoon();
  }
  function zoomBy(f) {
    const r = root.getBoundingClientRect();
    zoomAt(r.left + r.width / 2, r.top + r.height / 2, f);
  }
  function zoomTo(z) { zoomBy(z / view.z); }

  function fit() {
    if (!board.items.length) { view.x = 0; view.y = 0; view.z = 1; applyView(); saveView(); return; }
    let x1 = Infinity; let y1 = Infinity; let x2 = -Infinity; let y2 = -Infinity;
    for (const it of board.items) {
      x1 = Math.min(x1, it.x); y1 = Math.min(y1, it.y);
      x2 = Math.max(x2, it.x + it.w); y2 = Math.max(y2, it.y + estimateH(it));
    }
    const r = root.getBoundingClientRect();
    const availW = Math.max(200, r.width - 180);
    const availH = Math.max(200, r.height - 120);
    view.z = clamp(Math.min(availW / (x2 - x1), availH / (y2 - y1), 1), ZMIN, 1);
    view.x = 70 + (r.width - 70) / 2 - ((x1 + x2) / 2) * view.z;
    view.y = r.height / 2 - ((y1 + y2) / 2) * view.z;
    applyView();
    saveView();
  }

  // ---------- items ----------

  const ro = new ResizeObserver((entries) => {
    for (const en of entries) {
      const it = board.items.find((i) => i.id === en.target.dataset.id);
      if (it) it.h = Math.round(en.target.offsetHeight);
    }
    scheduleChrome();
  });

  function makeFrame(it) {
    const content = renderWidget(it, { mode: 'space', change: ctx.change, remove: () => removeItem(it) });
    const f = h('div', { class: `sitem t-${it.type}`, 'data-id': it.id });
    f.style.left = `${it.x}px`;
    f.style.top = `${it.y}px`;
    f.style.width = `${it.w}px`;
    if (it.z) f.style.zIndex = it.z;
    const grip = h('div', { class: 's-grip', title: 'Drag to move' }, icon('grip-vertical', 14));
    const rz = h('div', { class: 's-resize', title: 'Drag to resize' });
    f.append(content, grip, rz, lockBadge(it, f));
    f.cnContent = content;
    if (content.cnSelTools) f.cnSelTools = content.cnSelTools; // a widget's own selection buttons
    f.cnSelect = () => select(it); // for widgets that take keyboard focus
    if (it.locked) f.classList.add('locked');
    f.addEventListener('pointerdown', (e) => onItemDown(e, it, f));

    const ta = it.type === 'text' && content.cnTA;
    if (ta) {
      ta.addEventListener('blur', () => setTimeout(() => {
        if (!root.isConnected || !board.items.includes(it)) return;
        if (ta.cnKeep) return; // a link prompt for it is open
        if (!String(it.text || '').trim() && !it.locked && document.activeElement !== ta && !f.classList.contains('dragging')) removeItem(it);
      }, 150));
    }
    f.cnFocus = (where) => content.cnFocus && content.cnFocus(where);
    f.cnDestroy = () => content.cnDestroy && content.cnDestroy();
    frames.set(it.id, f);
    ro.observe(f);
    return f;
  }

  function mountFrame(it, replace) {
    const f = makeFrame(it);
    if (replace) { replace.cnDestroy && replace.cnDestroy(); replace.replaceWith(f); } else world.append(f);
    autosizeIn(f);
    requestAnimationFrame(() => autosizeIn(f));
    if (selected.has(it.id)) f.classList.add('selected');
    scheduleChrome();
    return f;
  }

  function updateHint() { hint.style.display = board.items.length ? 'none' : ''; scheduleChrome(); }

  /** Selects just this item (or nothing) and brings it to the front. */
  function select(it) {
    setSelection(it ? [it] : []);
    if (!it) return;
    const f = frames.get(it.id);
    if (!f) return;
    if ((it.z || 0) < topZ || !it.z) { it.z = ++topZ; f.style.zIndex = it.z; }
  }

  function addItem(it, focusWhere) {
    it.z = ++topZ;
    board.items.push(it);
    const f = mountFrame(it);
    select(it);
    updateHint();
    ctx.change();
    if (focusWhere) f.cnFocus(focusWhere);
    return f;
  }

  function removeItem(it) {
    const i = board.items.indexOf(it);
    if (i < 0) return;
    board.items.splice(i, 1);
    const f = frames.get(it.id);
    if (f) { ro.unobserve(f); f.cnDestroy(); f.remove(); }
    frames.delete(it.id);
    if (selected.delete(it.id)) setSelection(selectedItems());
    if (sessionDrawing === it) sessionDrawing = null;
    updateHint();
    ctx.change();
  }

  /** Copies items a little down and to the right, and selects the copies. */
  function duplicateItems(items) {
    if (!items.length) return;
    const copies = items.map((it) => {
      const copy = structuredClone(it);
      copy.id = uid();
      copy.x += 28;
      copy.y += 28;
      delete copy.h;
      delete copy.auto;
      delete copy.locked;
      if (Array.isArray(copy.rows)) copy.rows.forEach((r) => { r.id = uid(); });
      copy.z = ++topZ;
      board.items.push(copy);
      mountFrame(copy);
      return copy;
    });
    updateHint();
    setSelection(copies);
    ctx.change();
  }

  function createAt(type, p) {
    const it = newItem(type);
    if (type === 'text') { it.x = Math.round(p.x - 3); it.y = Math.round(p.y - 16); }
    else { it.x = Math.round(p.x - 24); it.y = Math.round(p.y - 24); }
    addItem(it, type === 'checklist' ? 'title' : 'end');
  }

  // ---------- moving and resizing ----------

  function onItemDown(e, it, f) {
    if (e.button !== 0 || tool === 'draw') return;
    const t = e.target;
    if (t.closest('.s-lock')) return;
    const field = t.closest('textarea, input');
    if ((e.shiftKey || e.ctrlKey || e.metaKey) && !(field && document.activeElement === field)) {
      // Shift/Ctrl+click adds or removes the card from the selection.
      e.preventDefault();
      const ae = document.activeElement;
      if (ae && ae !== root && root.contains(ae)) ae.blur();
      root.focus({ preventScroll: true });
      toggleSelect(it);
      return;
    }
    if (t.closest('.s-resize')) { startResize(e, it, f); return; }
    const inGroup = selected.has(it.id) && selected.size > 1;
    const onGrip = !!t.closest('.s-grip');
    if (!onGrip && t.closest('button, input, a, iframe, video, .wave, .pad-tools')) { select(it); return; }
    if (!onGrip && t.closest('.nodrag')) return; // e.g. table cells: drag a table by its frame
    if (!inGroup) select(it);
    const ta = t.closest('textarea, [contenteditable="true"]');
    if (!onGrip && ta && document.activeElement === ta) return; // selecting text
    if (onGrip) e.preventDefault();
    if (it.locked) { if (inGroup) select(it); return; } // locked: still editable, not movable
    const movers = (inGroup ? selectedItems() : [it]).filter((i) => !i.locked);
    startMove(e, movers, () => { if (inGroup) select(it); });
  }

  /** Drags items together, snapping the group to other cards (Alt turns it off). */
  function startMove(e, movers, onClick) {
    const sx = e.clientX;
    const sy = e.clientY;
    const starts = movers.map((m) => ({ it: m, x: m.x, y: m.y, f: frames.get(m.id) })).filter((m) => m.f);
    const box0 = unionRect(starts.map((m) => rectOf(m.it)));
    let others = null;
    let dragging = false;
    const move = (ev) => {
      if (!dragging) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
        dragging = true;
        starts.forEach((m) => m.f.classList.add('dragging'));
        const ae = document.activeElement;
        if (ae && starts.some((m) => m.f.contains(ae))) ae.blur();
        const sel = window.getSelection();
        if (sel) sel.removeAllRanges();
        document.body.classList.add('grabbing');
        others = snapTargets(new Set(movers.map((m) => m.id)));
      }
      let dx = (ev.clientX - sx) / view.z;
      let dy = (ev.clientY - sy) / view.z;
      let guides = [];
      if (!ev.altKey && box0) {
        const r = snapRect({ ...box0, x: box0.x + dx, y: box0.y + dy }, others, SNAP_PX / view.z);
        dx += r.dx; dy += r.dy; guides = r.guides;
      }
      for (const m of starts) {
        m.it.x = Math.round(m.x + dx);
        m.it.y = Math.round(m.y + dy);
        m.f.style.left = `${m.it.x}px`;
        m.f.style.top = `${m.it.y}px`;
      }
      showGuides(guides);
      scheduleChrome();
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('grabbing');
      showGuides([]);
      if (dragging) {
        starts.forEach((m) => { m.f.classList.remove('dragging'); delete m.it.auto; });
        ctx.change();
      } else if (onClick) onClick();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  function startResize(e, it, f) {
    e.preventDefault();
    e.stopPropagation();
    select(it);
    if (it.locked) return;
    const sx = e.clientX;
    const w0 = it.w;
    const min = MIN_W[it.type] || 60;
    const others = snapTargets(new Set([it.id]));
    const move = (ev) => {
      let w = w0 + (ev.clientX - sx) / view.z;
      let guides = [];
      if (!ev.altKey) {
        const r = snapRect({ x: it.x, y: it.y, w, h: f.offsetHeight }, others, SNAP_PX / view.z, { xs: ['r'], ys: [] });
        w += r.dx; guides = r.guides;
      }
      it.w = Math.max(min, Math.round(w));
      f.style.width = `${it.w}px`;
      autosizeIn(f);
      showGuides(it.w === Math.round(w) ? guides : []);
      scheduleChrome();
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('grabbing');
      showGuides([]);
      ctx.change();
    };
    document.body.classList.add('grabbing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  // ---------- background: click to type, drag to pan ----------

  function startPan(e, done) {
    const sx = e.clientX;
    const sy = e.clientY;
    const vx = view.x;
    const vy = view.y;
    let moved = false;
    const move = (ev) => {
      if (!moved) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
        moved = true;
        root.classList.add('panning');
      }
      view.x = vx + ev.clientX - sx;
      view.y = vy + ev.clientY - sy;
      applyView();
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      root.classList.remove('panning');
      if (moved) saveView();
      if (done) done(moved);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  root.addEventListener('pointerdown', (e) => {
    if (e.button === 1) { e.preventDefault(); e.stopPropagation(); startPan(e); }
  }, true);

  root.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (e.target.closest('.toolbar, .penbar, .zoombar, .selbar, .minimap')) return;
    if (tool === 'draw') { startStroke(e); return; }
    if (e.target !== root && e.target !== hint && !hint.contains(e.target)) return;
    if (e.shiftKey && tool === 'select') { startMarquee(e); return; }
    const ae = document.activeElement;
    const hadFocus = !!ae && root.contains(ae) && (ae.tagName === 'TEXTAREA' || ae.tagName === 'INPUT' || ae.isContentEditable);
    const hadSel = selected.size > 0;
    const p = toWorld(e.clientX, e.clientY);
    startPan(e, (moved) => {
      if (moved) return;
      if (tool === 'select') {
        if (hadFocus || hadSel) { select(null); root.focus({ preventScroll: true }); return; }
        createAt('text', p);
      } else {
        createAt(tool, p);
        pickTool('select');
      }
    });
  });

  root.addEventListener('wheel', (e) => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? root.clientHeight : 1;
    if (e.ctrlKey || e.metaKey) {
      zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * unit * 0.0025));
      return;
    }
    if (e.shiftKey && !e.deltaX) view.x -= e.deltaY * unit;
    else { view.x -= e.deltaX * unit; view.y -= e.deltaY * unit; }
    applyView();
    saveViewSoon();
  }, { passive: false });

  // Focusing or typing in a card near the edge makes the browser scroll the
  // canvas element itself, which throws every screen-to-world sum off (cards,
  // toolbars and drags all shift). Turn that scroll into a pan instead.
  root.addEventListener('scroll', () => {
    if (!root.scrollLeft && !root.scrollTop) return;
    view.x -= root.scrollLeft;
    view.y -= root.scrollTop;
    root.scrollLeft = 0;
    root.scrollTop = 0;
    applyView();
    saveViewSoon();
  });

  root.addEventListener('pointermove', (e) => { lastClient = { x: e.clientX, y: e.clientY }; });
  root.addEventListener('pointerleave', () => { lastClient = null; });

  // ---------- drawing ----------

  function startStroke(e) {
    e.preventDefault();
    root.setPointerCapture(e.pointerId);
    if (pen.tool === 'eraser') { startErase(e); return; }
    const st = newStroke(e.pointerType === 'pen');
    const live = svgEl('svg', { class: 'live-stroke' });
    const path = strokeEl(st);
    live.append(path);
    world.append(live);
    const add = (ev) => {
      const p = toWorld(ev.clientX, ev.clientY);
      const l = st.pts[st.pts.length - 1];
      if (l && Math.hypot(p.x - l[0], p.y - l[1]) < 1.5 / view.z) return;
      addPoint(st, p.x, p.y, ev);
      paintStroke(path, st);
    };
    add(e);
    const move = (ev) => {
      const evs = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [];
      (evs.length ? evs : [ev]).forEach(add);
    };
    const up = () => {
      root.removeEventListener('pointermove', move);
      root.removeEventListener('pointerup', up);
      root.removeEventListener('pointercancel', up);
      root.removeEventListener('lostpointercapture', up);
      live.remove();
      if (st.pts.length) commitStroke(st);
    };
    root.addEventListener('pointermove', move);
    root.addEventListener('pointerup', up);
    root.addEventListener('pointercancel', up);
    root.addEventListener('lostpointercapture', up);
  }

  /** Strokes drawn close together in one go become one drawing item. */
  function commitStroke(stroke) {
    const worldPts = stroke.pts;
    let it = sessionDrawing && board.items.includes(sessionDrawing) && sessionDrawing.w === sessionDrawing.vw && Array.isArray(sessionDrawing.strokes) ? sessionDrawing : null;
    const xs = worldPts.map((p) => p[0]);
    const ys = worldPts.map((p) => p[1]);
    if (it) {
      const gap = Math.max(
        it.x - Math.max(...xs), Math.min(...xs) - (it.x + it.vw),
        it.y - Math.max(...ys), Math.min(...ys) - (it.y + it.vh));
      if (gap > 160) it = null;
    }
    const all = [];
    if (it) for (const s of it.strokes) all.push({ ...s, pts: s.pts.map(([x, y]) => [x + it.x, y + it.y]) });
    all.push({ ...stroke, pts: worldPts });
    let x1 = Infinity; let y1 = Infinity; let x2 = -Infinity; let y2 = -Infinity;
    for (const s of all) for (const [x, y] of s.pts) { x1 = Math.min(x1, x); y1 = Math.min(y1, y); x2 = Math.max(x2, x); y2 = Math.max(y2, y); }
    const pad = Math.max(12, Math.ceil(Math.max(...all.map(strokeWidth)) / 2) + 4);
    const ox = Math.floor(x1 - pad);
    const oy = Math.floor(y1 - pad);
    const w = Math.max(24, Math.ceil(x2 + pad) - ox);
    const hh = Math.max(24, Math.ceil(y2 + pad) - oy);
    const strokes = all.map((s) => ({ ...s, pts: s.pts.map(([x, y]) => [round1(x - ox), round1(y - oy)]) }));
    const isNew = !it;
    if (isNew) it = newItem('drawing');
    Object.assign(it, { x: ox, y: oy, w, vw: w, vh: hh, strokes });
    for (const k of ['h', 'els', 'height']) delete it[k]; // ink on the canvas, not a drawing with a frame
    sessionDrawing = it;
    if (isNew) {
      it.z = ++topZ;
      board.items.push(it);
      mountFrame(it);
      updateHint();
    } else {
      const old = frames.get(it.id);
      ro.unobserve(old);
      mountFrame(it, old);
    }
    ctx.change();
  }

  // ---------- tools ----------

  async function pickTool(t) {
    if (t === 'image') {
      pickTool('select');
      const files = await pickFiles('image/*', true);
      await addFiles(files);
      return;
    }
    if (t === 'video') {
      pickTool('select');
      const url = await promptLink(toolBtns.get('video').getBoundingClientRect(), 'right');
      const v = url && parseVideo(url);
      if (v) insertItems([newItem('video', v)], null, true);
      return;
    }
    if (t === 'audio') {
      pickTool('select');
      const it = await recordVoice();
      if (it && root.isConnected) insertItems([it], null, true);
      return;
    }
    tool = t;
    root.className = `space tool-${t}`;
    syncPenClass();
    root.classList.toggle('multi', selected.size > 1);
    toolBtns.forEach((b, k) => b.classList.toggle('on', k === t));
    if (t !== 'draw') sessionDrawing = null;
    if (t === 'draw') select(null);
    scheduleChrome();
  }

  async function addFiles(files) {
    const items = [];
    for (const f of files) {
      try { const it = await importFile(f); if (it) items.push(it); } catch (err) { console.error(err); toast(`Couldn't add ${f.name}.`); }
    }
    if (items.length) insertItems(items, null, true);
  }

  /** Places new items at a screen point, the mouse, or the middle of the view. */
  function insertItems(items, client, atCenter = false) {
    if (!items.length) return;
    const base = client ? toWorld(client.x, client.y) : (!atCenter && lastClient ? toWorld(lastClient.x, lastClient.y) : center());
    items.forEach((it, i) => {
      it.x = Math.round(base.x - it.w / 2 + i * 28);
      it.y = Math.round(base.y - 40 + i * 28);
      const last = i === items.length - 1;
      addItem(it, last && (['text', 'sticky', 'checklist'].includes(it.type) || (['code', 'math'].includes(it.type) && !itemText(it))) ? 'end' : null);
    });
  }

  // ---------- keyboard ----------

  function onKey(e) {
    if (!root.isConnected) return;
    const ae = document.activeElement;
    const editing = ae && (ae.tagName === 'TEXTAREA' || ae.tagName === 'INPUT' || ae.isContentEditable);
    if (e.key === 'Escape') {
      if (isMenuOpen()) return;
      if (editing) ae.blur();
      pickTool('select');
      select(null);
      return;
    }
    if (editing || isMenuOpen()) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && selected.size) {
      e.preventDefault();
      deleteSelection();
      return;
    }
    if (onSelectionKey(e)) return;
    if (e.ctrlKey || e.metaKey) {
      if (e.key === '=' || e.key === '+') { e.preventDefault(); zoomBy(1.2); }
      else if (e.key === '-') { e.preventDefault(); zoomBy(1 / 1.2); }
      else if (e.key === '0') { e.preventDefault(); zoomTo(1); }
      else if (e.key.toLowerCase() === 'd' && selected.size) {
        e.preventDefault();
        duplicateItems(selectedItems());
      } else if (e.key.toLowerCase() === 'a' && !e.shiftKey) {
        e.preventDefault();
        setSelection(board.items);
      }
      return;
    }
    if (e.altKey) return;
    if (tool === 'draw' && onPenKey(e)) return;
    const t = TOOLS.find((x) => x.key === e.key.toLowerCase());
    if (t) { e.preventDefault(); pickTool(t.tool); }
  }
  window.addEventListener('keydown', onKey);

  // ---------- selection, toolbar, guides, minimap ----------

  function buildInteractionUi() {
    // Pen tools go first in the draw bar.
    penBar.prepend(...penToolPicker(), h('div', { class: 'penbar-sep' }));
    document.addEventListener('cn:pentool', syncPenClass);

    const guides = h('div', { class: 'guides', 'aria-hidden': 'true' });
    const ring = h('div', { class: 'eraser-ring', 'aria-hidden': 'true' });
    ring.style.width = ring.style.height = `${ERASER_PX * 2}px`;
    root.addEventListener('pointermove', (e) => {
      const r = root.getBoundingClientRect();
      ring.style.transform = `translate(${e.clientX - r.left - ERASER_PX}px, ${e.clientY - r.top - ERASER_PX}px)`;
    });

    // Selection toolbar: colors, lock, duplicate, delete. Acts on every selected card.
    const swatches = h('div', { class: 'selbar-colors', role: 'group', 'aria-label': 'Card color' },
      h('button', { class: 'sw sw-none', title: 'No color', 'aria-label': 'No color', onclick: () => setColor(null) }),
      TINTS.map((c) => h('button', {
        class: `sw c-${c}`, title: c[0].toUpperCase() + c.slice(1), 'aria-label': `${c} card`,
        style: { background: tintDot(c) }, onclick: () => setColor(c),
      })));
    const colorBtn = h('button', {
      class: 'ibtn sel-color', title: 'Color', 'aria-label': 'Color', 'aria-expanded': 'false',
      onclick: () => {
        const open = !selbar.classList.contains('colors-open');
        selbar.classList.toggle('colors-open', open);
        colorBtn.setAttribute('aria-expanded', String(open));
        place();
      },
    }, icon('palette', 16));
    const linkBtn = iconBtn('waypoints', 'Connect', connectSelection, 'sel-link');
    const lockBtn = iconBtn('lock-open', 'Lock', toggleLock, 'sel-lock');
    // Feature actions for the selection (registerItemActions), e.g. AI.
    const aiBtn = iconBtn('sparkles', 'AI', () => {
      const r = aiBtn.getBoundingClientRect();
      const entries = getItemActions(selectedItems().filter((i) => i.type !== 'arrow'), { mode: 'space', board: api.board() });
      if (entries.length) openMenu({ x: r.left, y: r.bottom + 6, flipY: r.top }, entries);
    }, 'sel-ai');
    // A card can offer its own buttons (f.cnSelTools, e.g. shape fill); shown when it's selected alone.
    const extra = h('div', { class: 'selbar-extra' });
    const selbar = h('div', { class: 'selbar', role: 'toolbar', 'aria-label': 'Selection' },
      h('div', { class: 'selbar-row' },
        extra,
        aiBtn,
        colorBtn,
        linkBtn,
        lockBtn,
        iconBtn('copy', 'Duplicate (Ctrl+D)', () => duplicateItems(selectedItems())),
        iconBtn('trash-2', 'Delete (Del)', deleteSelection, 'sel-del')),
      swatches);
    selbar.addEventListener('pointerdown', (e) => e.preventDefault()); // keep focus where it is

    const minimap = createMinimap({ onNavigate: centerOn });
    const mmBtn = iconBtn('map', 'Hide minimap', () => {
      settings().spaceMinimap = !mmOn();
      api.saveLibrary();
      refreshMinimapBtn();
      scheduleChrome();
    }, 'mm-toggle');
    zoomBar.append(mmBtn);
    root.append(guides, selbar, minimap.el, ring);

    function refreshMinimapBtn() {
      const on = mmOn();
      const label = on ? 'Hide minimap' : 'Show minimap';
      mmBtn.title = label;
      mmBtn.setAttribute('aria-label', label);
      mmBtn.classList.toggle('on', on);
    }
    refreshMinimapBtn();

    function place() {
      const items = selectedItems();
      // Arrows carry their own bar, so a selection of only arrows needs no other.
      if (!items.length || tool === 'draw' || items.every((i) => i.type === 'arrow')) {
        selbar.classList.remove('show', 'colors-open');
        return;
      }
      const single = items.length === 1 ? frames.get(items[0].id) : null;
      const tools = single && single.cnSelTools;
      if (extra.cnFor !== tools) {
        extra.replaceChildren(...(tools || []));
        extra.cnFor = tools;
      }
      extra.style.display = tools ? '' : 'none';
      aiBtn.style.display = getItemActions(items.filter((i) => i.type !== 'arrow'), { mode: 'space', board: api.board() }).length ? '' : 'none';
      linkBtn.style.display = connectable().length > 1 ? '' : 'none';
      const tintable = items.some((i) => TINTABLE.includes(i.type));
      colorBtn.style.display = tintable ? '' : 'none';
      if (!tintable) selbar.classList.remove('colors-open');
      const cur = new Set(items.filter((i) => TINTABLE.includes(i.type)).map((i) => (TINTS.includes(i.color) ? i.color : '')));
      swatches.querySelectorAll('.sw').forEach((b, k) => b.classList.toggle('on', cur.size === 1 && cur.has(k === 0 ? '' : TINTS[k - 1])));
      const allLocked = items.every((i) => i.locked);
      lockBtn.replaceChildren(icon(allLocked ? 'lock' : 'lock-open', 16));
      lockBtn.classList.toggle('on', allLocked);
      const label = allLocked ? 'Unlock' : 'Lock';
      lockBtn.title = label;
      lockBtn.setAttribute('aria-label', label);
      selbar.querySelector('.sel-del').classList.toggle('dim', items.every((i) => i.locked));
      selbar.classList.add('show');
      const b = unionRect(items.map(rectOf));
      const rw = root.clientWidth;
      const pad = 5 * view.z;
      const bw = selbar.offsetWidth;
      const bh = selbar.offsetHeight;
      let left = view.x + (b.x + b.w) * view.z + pad - bw;
      let top = view.y + b.y * view.z - pad - bh - 8;
      if (top < 8) {
        // Below the selection if there's room, else at the top, so a tall
        // selection doesn't send the bar to the far corner when colors open.
        const below = view.y + (b.y + b.h) * view.z + pad + 10;
        top = below + bh <= root.clientHeight - 8 ? below : 8;
      }
      left = Math.max(64, Math.min(rw - bw - 8, left));
      top = Math.max(8, Math.min(root.clientHeight - bh - 8, top));
      selbar.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    }

    function drawGuides(list) {
      guides.replaceChildren(...list.map((g) => {
        const el = h('div', { class: `guide g-${g.axis}` });
        const ext = 10;
        if (g.axis === 'x') {
          el.style.left = `${Math.round(view.x + g.at * view.z)}px`;
          el.style.top = `${view.y + g.from * view.z - ext}px`;
          el.style.height = `${(g.to - g.from) * view.z + ext * 2}px`;
        } else {
          el.style.top = `${Math.round(view.y + g.at * view.z)}px`;
          el.style.left = `${view.x + g.from * view.z - ext}px`;
          el.style.width = `${(g.to - g.from) * view.z + ext * 2}px`;
        }
        return el;
      }));
    }

    function paintMinimap() {
      const show = mmOn() && board.items.length > 0;
      minimap.el.style.display = show ? '' : 'none';
      if (!show) return;
      const rects = board.items.map((it) => {
        const r = rectOf(it);
        const c = TINTS.includes(it.color) && TINTABLE.includes(it.type) ? it.color : '';
        return { ...r, cls: c ? `c-${c}` : `t-${it.type}` };
      });
      minimap.update(rects, viewportRect());
    }

    function closeColors() {
      selbar.classList.remove('colors-open');
      colorBtn.setAttribute('aria-expanded', 'false');
    }

    return { place, drawGuides, paintMinimap, closeColors };
  }

  function mmOn() { return settings().spaceMinimap !== false; }

  /** Updates the selection toolbar and minimap on the next frame. */
  function scheduleChrome() {
    if (chromeRaf || !ui) return;
    chromeRaf = requestAnimationFrame(() => {
      chromeRaf = 0;
      if (!root.isConnected) return;
      ui.place();
      ui.paintMinimap();
      if (dots) dots.place();
    });
  }

  function showGuides(list) { if (ui) ui.drawGuides(list); }

  function viewportRect() {
    return { x: -view.x / view.z, y: -view.y / view.z, w: root.clientWidth / view.z, h: root.clientHeight / view.z };
  }

  function centerOn(wx, wy) {
    view.x = root.clientWidth / 2 - wx * view.z;
    view.y = root.clientHeight / 2 - wy * view.z;
    applyView();
    saveViewSoon();
  }

  /** An item's box on the canvas, in world units. */
  function rectOf(it) {
    const f = frames.get(it.id);
    return { x: it.x, y: it.y, w: f ? f.offsetWidth : it.w, h: f ? f.offsetHeight : estimateH(it) };
  }

  /** Cards near the view that a moving card can line up with. */
  function snapTargets(skip) {
    const vp = viewportRect();
    const near = { x: vp.x - vp.w, y: vp.y - vp.h, w: vp.w * 3, h: vp.h * 3 };
    return board.items.filter((i) => !skip.has(i.id) && frames.has(i.id)).map(rectOf).filter((r) => intersects(r, near));
  }

  function selectedItems() { return board.items.filter((i) => selected.has(i.id)); }

  function setSelection(items) {
    const ids = new Set(items.map((i) => i.id));
    const same = ids.size === selected.size && [...ids].every((id) => selected.has(id));
    if (!same && ui) ui.closeColors();
    if (!same) byHand = false;
    for (const id of selected) if (!ids.has(id)) { const f = frames.get(id); if (f) f.classList.remove('selected'); }
    selected.clear();
    for (const id of ids) {
      const f = frames.get(id);
      if (!f) continue;
      selected.add(id);
      f.classList.add('selected');
    }
    root.classList.toggle('multi', selected.size > 1);
    scheduleChrome();
  }

  function toggleSelect(it) {
    const items = [...selected].map((id) => board.items.find((i) => i.id === id)).filter(Boolean); // in the order they were picked
    const keep = byHand || items.length < 2;
    setSelection(selected.has(it.id) ? items.filter((i) => i !== it) : [...items, it]);
    byHand = keep;
  }

  /** The selected cards that Connect would join. Frames count only when there aren't two cards. */
  function connectable() {
    const all = selectedItems().filter((i) => i.type !== 'arrow');
    const cards = all.filter((i) => i.type !== 'frame');
    return cards.length > 1 ? cards : all;
  }

  /** Joins the selected cards: in the order they were picked, or in reading order after a box or Ctrl+A. */
  function connectSelection() {
    let cards = connectable();
    if (byHand) {
      const order = [...selected];
      cards.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    } else {
      const rows = [];
      for (const r of cards.map((it) => ({ it, ...rectOf(it) })).sort((a, b) => a.y + a.h / 2 - b.y - b.h / 2)) {
        const mid = r.y + r.h / 2;
        const row = rows[rows.length - 1];
        if (row && mid < row[0].y + row[0].h) row.push(r); else rows.push([r]);
      }
      cards = rows.flatMap((row) => row.sort((a, b) => a.x - b.x).map((r) => r.it));
    }
    const keep = byHand;
    objs.connect(cards);
    setSelection(cards);
    byHand = keep;
  }

  /** Shift+drag on the background: select every card the box touches. */
  function startMarquee(e) {
    e.preventDefault();
    const ae = document.activeElement;
    if (ae && ae !== root && root.contains(ae)) ae.blur();
    root.focus({ preventScroll: true });
    root.setPointerCapture(e.pointerId);
    const base = selectedItems();
    const r0 = root.getBoundingClientRect();
    const sx = e.clientX - r0.left;
    const sy = e.clientY - r0.top;
    const box = h('div', { class: 'marquee' });
    root.append(box);
    const move = (ev) => {
      const cx = ev.clientX - r0.left;
      const cy = ev.clientY - r0.top;
      const x = Math.min(sx, cx);
      const y = Math.min(sy, cy);
      const w = Math.abs(cx - sx);
      const hh = Math.abs(cy - sy);
      Object.assign(box.style, { transform: `translate(${x}px, ${y}px)`, width: `${w}px`, height: `${hh}px` });
      const wr = { x: (x - view.x) / view.z, y: (y - view.y) / view.z, w: w / view.z, h: hh / view.z };
      const hits = board.items.filter((it) => frames.has(it.id) && intersects(rectOf(it), wr));
      setSelection([...new Set([...base, ...hits])]);
    };
    const up = () => {
      root.removeEventListener('pointermove', move);
      root.removeEventListener('pointerup', up);
      root.removeEventListener('pointercancel', up);
      root.removeEventListener('lostpointercapture', up);
      box.remove();
    };
    root.addEventListener('pointermove', move);
    root.addEventListener('pointerup', up);
    root.addEventListener('pointercancel', up);
    root.addEventListener('lostpointercapture', up);
  }

  function deleteSelection() {
    const items = selectedItems();
    const gone = items.filter((i) => !i.locked);
    gone.forEach(removeItem);
    if (gone.length < items.length) toast(gone.length ? 'Locked cards were kept.' : 'Locked cards can\u2019t be deleted. Unlock them first.');
  }

  /** Small lock badge on locked cards. Click it to unlock. */
  function lockBadge(it, f) {
    return h('button', {
      class: 's-lock', title: 'Locked. Click to unlock', 'aria-label': 'Unlock card',
      onclick: (e) => {
        e.stopPropagation();
        delete it.locked;
        f.classList.remove('locked');
        ctx.change();
        scheduleChrome();
      },
    }, icon('lock', 11));
  }

  function toggleLock() {
    const items = selectedItems();
    const lock = !items.every((i) => i.locked);
    for (const it of items) {
      if (lock) it.locked = true; else delete it.locked;
      const f = frames.get(it.id);
      if (f) f.classList.toggle('locked', lock);
    }
    ctx.change();
    scheduleChrome();
  }

  /** Sets (or clears) the color of the selected cards. Stickies always keep one. */
  function setColor(c) {
    let changed = false;
    for (const it of selectedItems()) {
      if (!TINTABLE.includes(it.type)) continue;
      if (it.type === 'sticky') {
        if (!c || it.color === c) continue;
        it.color = c;
        remount(it);
      } else {
        if (c) it.color = c; else delete it.color;
        const f = frames.get(it.id);
        if (f) applyTint(f.cnContent, it);
      }
      changed = true;
    }
    if (changed) ctx.change();
    scheduleChrome();
  }

  function remount(it) {
    const old = frames.get(it.id);
    if (!old) return;
    ro.unobserve(old);
    mountFrame(it, old);
  }

  /** Arrow keys nudge the selection (Shift for bigger steps). */
  function onSelectionKey(e) {
    const dirs = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const d = dirs[e.key];
    if (!d || !selected.size || e.ctrlKey || e.metaKey || e.altKey) return false;
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    let moved = false;
    for (const it of selectedItems()) {
      if (it.locked) continue;
      it.x += d[0] * step;
      it.y += d[1] * step;
      delete it.auto;
      const f = frames.get(it.id);
      if (f) { f.style.left = `${it.x}px`; f.style.top = `${it.y}px`; }
      moved = true;
    }
    if (moved) { ctx.change(); scheduleChrome(); }
    return true;
  }

  // ---------- pen tools ----------

  function syncPenClass() {
    root.classList.toggle('pen-eraser', pen.tool === 'eraser');
    root.classList.toggle('pen-highlighter', pen.tool === 'highlighter');
  }

  /** In the draw tool: P pen, H highlighter, E eraser. */
  function onPenKey(e) {
    const t = { p: 'pen', h: 'highlighter', e: 'eraser' }[e.key.toLowerCase()];
    if (!t || e.ctrlKey || e.metaKey) return false;
    e.preventDefault();
    setPenTool(t);
    return true;
  }

  /** Eraser: removes whole strokes it touches, in unlocked drawings. */
  function startErase(e) {
    const touched = new Set();
    const at = (ev) => {
      const p = toWorld(ev.clientX, ev.clientY);
      const rw = ERASER_PX / view.z;
      for (const it of board.items) {
        if (it.type !== 'drawing' || it.locked || !Array.isArray(it.strokes) || !it.w) continue;
        const b = rectOf(it);
        const s = it.vw / it.w;
        const reach = rw + (Math.max(0, ...it.strokes.map(strokeWidth)) / 2) / s;
        if (p.x < b.x - reach || p.x > b.x + b.w + reach || p.y < b.y - reach || p.y > b.y + b.h + reach) continue;
        if (eraseAt(it.strokes, (p.x - it.x) * s, (p.y - it.y) * s, rw * s)) {
          touched.add(it);
          remount(it);
        }
      }
    };
    at(e);
    const move = (ev) => {
      const evs = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [];
      (evs.length ? evs : [ev]).forEach(at);
    };
    const up = () => {
      root.removeEventListener('pointermove', move);
      root.removeEventListener('pointerup', up);
      root.removeEventListener('pointercancel', up);
      root.removeEventListener('lostpointercapture', up);
      for (const it of touched) if (!it.strokes.length) removeItem(it);
      if (touched.size) ctx.change();
    };
    root.addEventListener('pointermove', move);
    root.addEventListener('pointerup', up);
    root.addEventListener('pointercancel', up);
    root.addEventListener('lostpointercapture', up);
  }

  // ---------- first paint ----------

  /**
   * Items added in Tidy were placed with estimated heights. Now that real
   * heights are known, push each one below anything above it that it overlaps.
   */
  function settle() {
    let moved = false;
    const placed = [];
    for (const it of board.items) {
      const f = frames.get(it.id);
      if (!f) continue;
      const hgt = f.offsetHeight;
      if (it.auto) {
        let minY = it.y;
        const beside = placed.filter((p) => it.x < p.x + p.w && p.x < it.x + it.w);
        // Moving down can land on the next one, so look again until it's clear.
        for (let hit; (hit = beside.find((p) => minY < p.bottom + 16 && minY + hgt > p.y));) minY = hit.bottom + 20;
        if (minY !== it.y) {
          it.y = Math.round(minY);
          f.style.top = `${it.y}px`;
          moved = true;
        }
      }
      placed.push({ x: it.x, y: it.y, w: it.w, bottom: it.y + hgt });
    }
    if (moved) ctx.change();
  }

  // Shapes, frames and arrows: tools, arrow routing, frame dragging.
  const objs = spaceObjects({
    root, world, board, ctx, frames, view, toWorld, select, addItem, removeItem, pickTool, tool: () => tool,
  });
  dots = connectDots({
    root, frames, view, tool: () => tool, byId: (id) => board.items.find((i) => i.id === id), connectFrom: objs.connectFrom,
  });

  for (const it of board.items) {
    const f = makeFrame(it);
    world.append(f);
  }
  autosizeIn(world);
  settle();
  applyView();
  pickTool('select');
  updateHint();
  requestAnimationFrame(() => {
    if (!root.isConnected) return;
    autosizeIn(world);
    settle();
    if (!board.view && board.items.length) fit();
  });

  return {
    /** Center the view on an item, select it and flash it. */
    reveal(id) {
      const it = board.items.find((i) => i.id === id);
      const f = frames.get(id);
      if (!it || !f) return;
      const r = root.getBoundingClientRect();
      view.x = r.width / 2 - (it.x + it.w / 2) * view.z;
      view.y = r.height / 2 - (it.y + f.offsetHeight / 2) * view.z;
      applyView();
      saveViewSoon();
      select(it);
      f.classList.remove('reveal-flash');
      void f.offsetWidth;
      f.classList.add('reveal-flash');
    },
    destroy() {
      window.removeEventListener('keydown', onKey);
      objs.destroy();
      document.removeEventListener('cn:pentool', syncPenClass);
      cancelAnimationFrame(chromeRaf);
      clearTimeout(viewTimer);
      ro.disconnect();
      frames.forEach((f) => f.cnDestroy());
    },
    insertItems: (items, client) => insertItems(items, client),
  };
}
