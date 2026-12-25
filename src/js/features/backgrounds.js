// The background behind the four views, and its picker (top bar and Settings).
//
// #backdrop lies under #view. Patterns are one element masked by a tile, so
// they take the theme's own text color; in Space it moves and zooms with the
// canvas by transform. Classes on #view (has-bgd, bgd-image, bgd-page) let the
// views show it through, see css/backgrounds.css.

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, settings, registerBoardMenu, registerCommand, registerSettings } from '../api.js';
import { closeMenu, pickFiles, toast } from '../ui.js';
import { mediaUrl } from '../model.js';
import { PATTERNS, VIEW_IDS, patternUrl, backgroundFor, chosenFor, sameInAll, choose, validBackground, onPage } from '../backgrounds.js';

const VIEW_NAMES = { tidy: 'Tidy', space: 'Space', kanban: 'Kanban', calendar: 'Calendar', draw: 'Draw' };
const TILE = 480; // px of one pattern tile at 100%
const MAX_SIDE = 2560; // larger photos are scaled down
const MAX_RECENT = 9;

// ---------- the layer ----------

let layer = null;
let shown = ''; // what the layer was built for
let pat = null; // the pattern element
let canvas = { x: 0, y: 0, z: 1 };

function paint() {
  const view = document.getElementById('view');
  if (!layer || !view) return;
  const board = api.board();
  const mode = api.mode();
  const bg = board ? backgroundFor(board, mode) : null;
  view.classList.toggle('has-bgd', !!bg);
  view.classList.toggle('bgd-image', !!bg && bg.kind === 'image');
  view.classList.toggle('bgd-page', !!bg && onPage(bg));
  const key = bg ? `${bg.kind} ${bg.id || bg.file} ${mode === 'space'}` : '';
  if (key !== shown) {
    shown = key;
    pat = null;
    layer.className = bg ? `on${mode === 'space' ? ' in-space' : ''}` : '';
    if (!bg) layer.replaceChildren();
    else if (bg.kind === 'pattern') {
      pat = h('div', { class: 'bgd-pat' });
      pat.style.maskImage = `url("${patternUrl(bg.id)}")`;
      layer.replaceChildren(pat);
      if (mode === 'space' && board.view) canvas = { x: 0, y: 0, z: 1, ...board.view };
    } else {
      const img = h('div', { class: 'bgd-img' });
      img.style.backgroundImage = `url("${mediaUrl(bg.file)}")`;
      layer.replaceChildren(img, h('div', { class: 'bgd-dim' }));
    }
  }
  if (!bg) return;
  if (bg.kind === 'pattern') { layer.style.setProperty('--bgd-strength', String(bg.strength / 100)); follow(); return; }
  layer.style.setProperty('--bgd-dim', `${bg.dim}%`);
  layer.style.setProperty('--bgd-blur', `${bg.blur}px`);
}

/** Space: the pattern belongs to the canvas, so it pans and zooms with it. */
function follow() {
  if (!pat) return;
  if (!layer.classList.contains('in-space')) { pat.style.transform = ''; pat.style.maskSize = ''; return; }
  const tile = TILE * Math.max(0.5, Math.min(2, canvas.z));
  const off = (v) => ((v % tile) + tile) % tile - tile;
  const size = `${tile}px`;
  if (pat.style.maskSize !== size) { pat.style.maskSize = size; pat.style.setProperty('--bgd-tile', size); }
  pat.style.transform = `translate(${off(canvas.x)}px, ${off(canvas.y)}px)`;
}

// ---------- images ----------

const recent = () => {
  const l = settings().backgroundImages;
  return Array.isArray(l) ? l.filter((file) => validBackground({ kind: 'image', file })).slice(0, MAX_RECENT) : [];
};

/** Keeps a picture for next time. Not from a board with a password: its choices stay in it. */
function remember(file) {
  settings().backgroundImages = [file, ...recent().filter((f) => f !== file)].slice(0, MAX_RECENT);
  api.saveLibrary();
}

/** Bytes and type of a picture, scaled down when it's larger than a screen needs. */
async function prepare(file) {
  const fromName = (file.name || '').split('.').pop().toLowerCase();
  const ext = /^[a-z0-9]{1,8}$/.test(fromName) ? fromName : (file.type.split('/')[1] || 'png').replace(/[^a-z0-9]/g, '').slice(0, 8);
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode(); // throws when it isn't a picture
    const k = MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight);
    if (k < 1 && !/gif|svg/.test(file.type)) {
      const cv = h('canvas', { width: Math.round(img.naturalWidth * k), height: Math.round(img.naturalHeight * k) });
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      const blob = await new Promise((r) => cv.toBlob(r, 'image/webp', 0.88));
      if (blob) return [new Uint8Array(await blob.arrayBuffer()), 'webp'];
    }
    return [new Uint8Array(await file.arrayBuffer()), ext];
  } finally { URL.revokeObjectURL(url); }
}

async function pickImage() {
  const [file] = await pickFiles('image/*', false);
  if (!file) return null;
  try {
    const [bytes, ext] = await prepare(file);
    return await window.cn.saveMedia(bytes, ext);
  } catch (err) {
    console.error(err);
    toast(`${file.name || 'That file'} couldn't be used as a picture.`);
    return null;
  }
}

// ---------- picker ----------

/**
 * The choices: patterns, pictures and their sliders. scope is 'board' (the open
 * one) or 'app'. In Settings the view is picked too; from the top bar it's the
 * one on screen.
 */
function chooser({ scope, view, pickView = false }) {
  const el = h('div', { class: 'bgp' });
  let same = null;
  const board = () => (scope === 'board' ? api.board() : null);
  const isSame = () => { const s = sameInAll(board()); return s === null ? (same ?? scope === 'board') : s; };
  const save = () => { if (scope === 'board') api.change(); else api.saveLibrary(); };

  function set(bg) {
    if (scope === 'board' && !api.board()) return;
    choose(board(), view, bg, isSame());
    save();
    paint();
    draw();
  }
  /** Changing a choice keeps its sliders. */
  const pickPattern = (id) => { const c = chosenFor(board(), view); set({ kind: 'pattern', id, strength: c && c.kind === 'pattern' ? c.strength : 35 }); };
  const pickFile = (file) => { const c = chosenFor(board(), view); set(c && c.kind === 'image' ? { ...c, file } : { kind: 'image', file, dim: 45, blur: 0 }); };

  function tile(label, on, onclick, inner, cls = '') {
    return h('button', { class: `bgp-tile ${cls}${on ? ' on' : ''}`, type: 'button', title: label, 'aria-label': label, 'aria-pressed': String(on), onclick }, inner);
  }

  function slider(label, key, min, max, bg) {
    const input = h('input', { type: 'range', class: 'bgp-range', min: String(min), max: String(max), value: String(bg[key]), 'aria-label': label });
    const apply = () => { choose(board(), view, { ...chosenFor(board(), view), [key]: Number(input.value) }, isSame()); paint(); };
    input.addEventListener('input', apply);
    input.addEventListener('change', () => { apply(); save(); });
    return h('label', { class: 'bgp-slide' }, h('span', { class: 'set-label' }, label), input);
  }

  function toggle(label, hint, on, change) {
    const input = h('input', { type: 'checkbox', class: 'switch-input' });
    input.checked = on;
    input.addEventListener('change', () => change(input.checked));
    return h('label', { class: 'set-row' },
      h('span', { class: 'set-text' }, h('span', { class: 'set-label' }, label), hint ? h('span', { class: 'set-hint' }, hint) : null),
      input, h('span', { class: 'switch', 'aria-hidden': 'true' }));
  }

  function draw() {
    const scroll = el.querySelector('.bgp-scroll');
    const top = scroll ? scroll.scrollTop : 0;
    const cur = chosenFor(board(), view);
    const all = isSame();
    const groups = [view, ...VIEW_IDS.filter((v) => v !== view)].filter((v) => PATTERNS.some((p) => p.view === v)).map((v) => [
      h('div', { class: 'bgp-h' }, `Made for ${VIEW_NAMES[v]}`),
      h('div', { class: 'bgp-grid' }, PATTERNS.filter((p) => p.view === v).map((p) => {
        const face = h('span', { class: 'bgp-face' });
        face.style.maskImage = `url("${patternUrl(p.id)}")`;
        return tile(p.label, !!cur && cur.kind === 'pattern' && cur.id === p.id, () => pickPattern(p.id), [face, h('span', { class: 'bgp-name' }, p.label)]);
      }))]);
    const files = recent();
    if (cur && cur.kind === 'image' && !files.includes(cur.file)) files.unshift(cur.file);
    const plain = !cur || cur.kind === 'none';
    el.replaceChildren(...[
      pickView ? h('div', { class: 'ai-seg', role: 'radiogroup', 'aria-label': 'View' }, VIEW_IDS.map((v) => h('button', {
        class: v === view ? 'on' : '', role: 'radio', 'aria-checked': String(v === view), onclick: () => { view = v; draw(); },
      }, VIEW_NAMES[v]))) : null,
      h('div', { class: 'bgp-scroll' },
        h('div', { class: 'bgp-grid' },
          scope === 'board' ? tile('Same as other boards', !cur, () => set(null), [icon('layers', 16), h('span', { class: 'bgp-name' }, 'Default')], 'plain') : null,
          tile('Plain, no background', scope === 'board' ? !!cur && plain : plain, () => set(scope === 'board' ? { kind: 'none' } : null), [icon('ban', 16), h('span', { class: 'bgp-name' }, 'Plain')], 'plain'),
          tile('Choose a picture from this PC', false, async () => {
            const owner = board();
            const file = await pickImage();
            if (!file || (scope === 'board' && api.board() !== owner)) return;
            if (!owner || !owner.locked) remember(file);
            pickFile(file);
          }, [icon('image-plus', 16), h('span', { class: 'bgp-name' }, 'Your image')], 'plain'),
          files.map((f) => {
            const face = h('span', { class: 'bgp-photo' });
            face.style.backgroundImage = `url("${mediaUrl(f)}")`;
            return h('div', { class: 'bgp-cell' }, tile('Your image', !!cur && cur.kind === 'image' && cur.file === f, () => pickFile(f), face),
              recent().includes(f) ? h('button', {
                class: 'bgp-x', title: 'Remove from this list', 'aria-label': 'Remove from this list',
                onclick: () => { settings().backgroundImages = recent().filter((x) => x !== f); api.saveLibrary(); draw(); },
              }, icon('x', 11)) : null);
          })),
        groups),
      h('div', { class: 'bgp-foot' },
        cur && cur.kind === 'pattern' ? slider('Strength', 'strength', 5, 100, cur) : null,
        cur && cur.kind === 'image' ? [slider('Fade', 'dim', 0, 95, cur), slider('Blur', 'blur', 0, 40, cur)] : null,
        cur && cur.kind !== 'none' && (view === 'tidy' || all) ? toggle('Page behind the text', 'In Tidy, keeps long notes easy to read', onPage(cur), (v) => set({ ...cur, page: v })) : null,
        toggle('Same in every view', null, all, (v) => {
          same = v;
          if (cur) { choose(board(), view, cur, v); if (!v) for (const x of VIEW_IDS) choose(board(), x, cur, false); save(); paint(); }
          draw();
        })),
    ].filter(Boolean));
    el.querySelector('.bgp-scroll').scrollTop = top;
  }
  draw();
  el.cnDraw = draw;
  return el;
}

let pop = null; // { close }
let btn = null;

export function openBackgrounds(scope = 'board') {
  if (pop) { pop.close(); return; }
  if (!api.board()) return;
  closeMenu();
  const body = h('div');
  const segs = [['board', 'This board'], ['app', 'All boards']].map(([id, label]) => h('button', { role: 'radio', onclick: () => show(id) }, label));
  const el = h('div', { class: 'popover bgp-pop', role: 'dialog', 'aria-label': 'Background' },
    h('div', { class: 'pop-title' }, 'Background'),
    h('div', { class: 'ai-seg', role: 'radiogroup', 'aria-label': 'Use on' }, segs), body);
  function show(id) {
    segs.forEach((b, i) => { const sel = ['board', 'app'][i] === id; b.classList.toggle('on', sel); b.setAttribute('aria-checked', String(sel)); });
    body.replaceChildren(chooser({ scope: id, view: api.mode() }));
  }
  const off = (e) => { if (!el.contains(e.target) && !(btn && btn.contains(e.target))) close(); };
  const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
  const offs = [on('view:rendered', ({ board }) => { if (board.id !== id0 || api.mode() !== mode0) close(); else body.firstChild.cnDraw(); }), on('board:locked', () => close())];
  const id0 = api.board().id;
  const mode0 = api.mode();
  function close() {
    if (!pop) return;
    pop = null;
    offs.forEach((f) => f());
    document.removeEventListener('pointerdown', off, true);
    document.removeEventListener('keydown', key, true);
    el.remove();
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }
  document.body.append(el);
  show(scope);
  const r = btn && btn.getBoundingClientRect();
  const at = r && r.width ? r : { left: innerWidth - 400, bottom: 50 };
  el.style.left = `${Math.max(8, Math.min(at.left, innerWidth - el.offsetWidth - 8))}px`;
  el.style.top = `${at.bottom + 6}px`;
  pop = { close };
  if (btn) btn.setAttribute('aria-expanded', 'true');
  document.addEventListener('pointerdown', off, true);
  document.addEventListener('keydown', key, true);
}

// ---------- setup ----------

export function setup() {
  const view = document.getElementById('view');
  layer = h('div', { id: 'backdrop', 'aria-hidden': 'true' });
  view.before(layer);
  on('view:rendered', paint);
  on('board:locked', paint);
  on('space:view', (v) => { canvas = v; follow(); });

  const tools = document.querySelector('#topbar-tools');
  if (tools) {
    btn = h('button', { class: 'ibtn', id: 'bgd-btn', title: 'Background', 'aria-label': 'Background', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => openBackgrounds() }, icon('wallpaper', 16));
    tools.append(btn);
  }
  registerCommand({ id: 'board.background', label: 'Change background', icon: 'wallpaper', run: () => openBackgrounds() });
  registerBoardMenu((meta) => [{
    label: 'Background…', icon: 'wallpaper',
    onClick: async () => { await api.openBoard(meta.id); if (api.board() && api.board().id === meta.id) openBackgrounds(); },
  }]);
  registerSettings({
    tab: 'look', id: 'background', title: 'Background', order: 20,
    hint: 'For every board. A board can have its own: use the background button at the top of it.',
    find: () => [{ label: 'Background', hint: 'Patterns and pictures behind your boards', kw: 'wallpaper image photo doodle whatsapp telegram' },
      { label: 'Same in every view', kw: 'background' }],
    render: () => chooser({ scope: 'app', view: api.board() ? api.mode() : 'tidy', pickView: true }),
  });
}
