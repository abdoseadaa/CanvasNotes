// Space view: the same items on a free canvas you can pan and zoom.

import { h, svgEl, autosizeIn, iconBtn, clamp, round1 } from './dom.js';
import { icon } from './icons.js';
import { newItem, parseVideo, estimateH, strokePath, pen, penVar, PEN_SIZES, uid } from './model.js';
import { renderWidget, penPicker } from './widgets.js';
import { pickFiles, promptLink, toast, isMenuOpen, openMenu } from './ui.js';
import { getInserts } from './api.js';
import { importFile } from './media.js';
import { recordVoice } from './recorder.js';
import { spaceObjects, OBJECT_TOOLS } from './space-objects.js';

const TOOLS = [
  { tool: 'select', icon: 'mouse-pointer-2', label: 'Select, move and type', key: 'v' },
  { tool: 'text', icon: 'type', label: 'Text', key: 't' },
  { tool: 'sticky', icon: 'sticky-note', label: 'Sticky note', key: 'n' },
  { tool: 'checklist', icon: 'list-checks', label: 'Checklist', key: 'c' },
  { tool: 'image', icon: 'image', label: 'Image', key: 'i' },
  { tool: 'video', icon: 'clapperboard', label: 'Video link', key: 'l' },
  { tool: 'audio', icon: 'mic', label: 'Voice note', key: 'r' },
  { tool: 'draw', icon: 'pencil', label: 'Draw', key: 'd' },
  ...OBJECT_TOOLS, // shapes, frames and arrows (space-objects.js)
];

const MIN_W = { text: 60, sticky: 120, checklist: 160, image: 60, video: 220, audio: 220, drawing: 40, divider: 60, link: 200, pdf: 200 };
const ZMIN = 0.2;
const ZMAX = 3;

export function renderSpace(container, board, ctx) {
  const view = { x: 0, y: 0, z: 1, ...(board.view || {}) };
  let tool = 'select';
  let selectedId = null;
  let sessionDrawing = null;
  let lastClient = null;
  let topZ = board.items.reduce((m, i) => Math.max(m, i.z || 0), 0);
  const frames = new Map();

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

  // ---------- view transform ----------

  function applyView() {
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.z})`;
    const g = 20 * view.z;
    root.style.backgroundSize = `${g}px ${g}px`;
    root.style.backgroundPosition = `${view.x}px ${view.y}px`;
    zoomLabel.textContent = `${Math.round(view.z * 100)}%`;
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
  });

  function makeFrame(it) {
    const content = renderWidget(it, { mode: 'space', change: ctx.change, remove: () => removeItem(it) });
    const f = h('div', { class: `sitem t-${it.type}`, 'data-id': it.id });
    f.style.left = `${it.x}px`;
    f.style.top = `${it.y}px`;
    f.style.width = `${it.w}px`;
    if (it.z) f.style.zIndex = it.z;
    const grip = h('div', { class: 's-grip', title: 'Drag to move' }, icon('grip-vertical', 14));
    const bar = h('div', { class: 's-bar' },
      iconBtn('copy', 'Duplicate', () => duplicate(it)),
      iconBtn('trash-2', 'Delete (Del)', () => removeItem(it)));
    const rz = h('div', { class: 's-resize', title: 'Drag to resize' });
    f.append(content, grip, bar, rz);
    f.addEventListener('pointerdown', (e) => onItemDown(e, it, f));

    if (it.type === 'text') {
      const ta = content.cnTA;
      ta.addEventListener('blur', () => setTimeout(() => {
        if (!root.isConnected || !board.items.includes(it)) return;
        if (ta.cnKeep) return; // a link prompt for it is open
        if (!String(it.text || '').trim() && document.activeElement !== ta && !f.classList.contains('dragging')) removeItem(it);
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
    if (selectedId === it.id) f.classList.add('selected');
    return f;
  }

  function updateHint() { hint.style.display = board.items.length ? 'none' : ''; }

  function select(it) {
    if (selectedId && frames.get(selectedId)) frames.get(selectedId).classList.remove('selected');
    selectedId = it ? it.id : null;
    if (!it) return;
    const f = frames.get(it.id);
    if (!f) return;
    f.classList.add('selected');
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
    if (selectedId === it.id) selectedId = null;
    if (sessionDrawing === it) sessionDrawing = null;
    updateHint();
    ctx.change();
  }

  function duplicate(it) {
    const copy = structuredClone(it);
    copy.id = uid();
    copy.x += 28;
    copy.y += 28;
    delete copy.h;
    if (Array.isArray(copy.rows)) copy.rows.forEach((r) => { r.id = uid(); });
    addItem(copy);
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
    if (t.closest('.s-resize')) { startResize(e, it, f); return; }
    if (t.closest('.s-bar')) return;
    select(it);
    const onGrip = !!t.closest('.s-grip');
    if (!onGrip && t.closest('button, input, a, iframe, video, .wave, .pad-tools')) return;
    const ta = t.closest('textarea, [contenteditable="true"]');
    if (!onGrip && ta && document.activeElement === ta) return; // selecting text
    if (onGrip) e.preventDefault();

    const sx = e.clientX;
    const sy = e.clientY;
    const ix = it.x;
    const iy = it.y;
    let dragging = false;
    const move = (ev) => {
      if (!dragging) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
        dragging = true;
        f.classList.add('dragging');
        const ae = document.activeElement;
        if (ae && f.contains(ae)) ae.blur();
        const sel = window.getSelection();
        if (sel) sel.removeAllRanges();
        document.body.classList.add('grabbing');
      }
      it.x = Math.round(ix + (ev.clientX - sx) / view.z);
      it.y = Math.round(iy + (ev.clientY - sy) / view.z);
      f.style.left = `${it.x}px`;
      f.style.top = `${it.y}px`;
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('grabbing');
      if (dragging) { f.classList.remove('dragging'); delete it.auto; ctx.change(); }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  function startResize(e, it, f) {
    e.preventDefault();
    e.stopPropagation();
    select(it);
    const sx = e.clientX;
    const w0 = it.w;
    const min = MIN_W[it.type] || 60;
    const move = (ev) => {
      it.w = Math.max(min, Math.round(w0 + (ev.clientX - sx) / view.z));
      f.style.width = `${it.w}px`;
      autosizeIn(f);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('grabbing');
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
    if (e.target.closest('.toolbar, .penbar, .zoombar')) return;
    if (tool === 'draw') { startStroke(e); return; }
    if (e.target !== root && e.target !== hint && !hint.contains(e.target)) return;
    const ae = document.activeElement;
    const hadFocus = !!ae && root.contains(ae) && (ae.tagName === 'TEXTAREA' || ae.tagName === 'INPUT' || ae.isContentEditable);
    const hadSel = !!selectedId;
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

  root.addEventListener('pointermove', (e) => { lastClient = { x: e.clientX, y: e.clientY }; });
  root.addEventListener('pointerleave', () => { lastClient = null; });

  // ---------- drawing ----------

  function startStroke(e) {
    e.preventDefault();
    root.setPointerCapture(e.pointerId);
    const pts = [];
    const color = pen.color;
    const size = pen.size;
    const live = svgEl('svg', { class: 'live-stroke' });
    const path = svgEl('path', { fill: 'none', 'stroke-width': size, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    path.style.stroke = penVar(color);
    live.append(path);
    world.append(live);
    const add = (ev) => {
      const p = toWorld(ev.clientX, ev.clientY);
      const l = pts[pts.length - 1];
      if (l && Math.hypot(p.x - l[0], p.y - l[1]) < 1.5 / view.z) return;
      pts.push([round1(p.x), round1(p.y)]);
      path.setAttribute('d', strokePath(pts));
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
      live.remove();
      if (pts.length) commitStroke(pts, color, size);
    };
    root.addEventListener('pointermove', move);
    root.addEventListener('pointerup', up);
    root.addEventListener('pointercancel', up);
  }

  /** Strokes drawn close together in one go become one drawing item. */
  function commitStroke(worldPts, color, size) {
    let it = sessionDrawing && board.items.includes(sessionDrawing) && sessionDrawing.w === sessionDrawing.vw ? sessionDrawing : null;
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
    all.push({ color, size, pts: worldPts });
    let x1 = Infinity; let y1 = Infinity; let x2 = -Infinity; let y2 = -Infinity;
    for (const s of all) for (const [x, y] of s.pts) { x1 = Math.min(x1, x); y1 = Math.min(y1, y); x2 = Math.max(x2, x); y2 = Math.max(y2, y); }
    const pad = 12;
    const ox = Math.floor(x1 - pad);
    const oy = Math.floor(y1 - pad);
    const w = Math.max(24, Math.ceil(x2 + pad) - ox);
    const hh = Math.max(24, Math.ceil(y2 + pad) - oy);
    const strokes = all.map((s) => ({ ...s, pts: s.pts.map(([x, y]) => [round1(x - ox), round1(y - oy)]) }));
    const isNew = !it;
    if (isNew) it = newItem('drawing');
    Object.assign(it, { x: ox, y: oy, w, vw: w, vh: hh, strokes });
    delete it.h;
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
    toolBtns.forEach((b, k) => b.classList.toggle('on', k === t));
    if (t !== 'draw') sessionDrawing = null;
    if (t === 'draw') select(null);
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
      addItem(it, last && ['text', 'sticky', 'checklist'].includes(it.type) ? 'end' : null);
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
    if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
      const it = board.items.find((i) => i.id === selectedId);
      if (it) { e.preventDefault(); removeItem(it); }
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      if (e.key === '=' || e.key === '+') { e.preventDefault(); zoomBy(1.2); }
      else if (e.key === '-') { e.preventDefault(); zoomBy(1 / 1.2); }
      else if (e.key === '0') { e.preventDefault(); zoomTo(1); }
      else if (e.key.toLowerCase() === 'd' && selectedId) {
        e.preventDefault();
        const it = board.items.find((i) => i.id === selectedId);
        if (it) duplicate(it);
      }
      return;
    }
    if (e.altKey) return;
    const t = TOOLS.find((x) => x.key === e.key.toLowerCase());
    if (t) { e.preventDefault(); pickTool(t.tool); }
  }
  window.addEventListener('keydown', onKey);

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
        for (const p of placed) {
          const overlapX = it.x < p.x + p.w && p.x < it.x + it.w;
          if (overlapX && it.y < p.bottom + 16 && it.y + hgt > p.y) minY = Math.max(minY, p.bottom + 20);
        }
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
      clearTimeout(viewTimer);
      ro.disconnect();
      frames.forEach((f) => f.cnDestroy());
    },
    insertItems: (items, client) => insertItems(items, client),
  };
}
