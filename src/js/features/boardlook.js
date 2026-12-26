// Board icons and covers.
//
// The icon is an emoji or "lucide:<name>". It lives in board.extra.icon (so
// undo covers it) and is copied to the board's library entry (meta.icon) so
// the sidebar can show it without loading the board.
// The cover lives in board.extra.cover: { kind: 'color', id } or
// { kind: 'image', file, pos } (pos = vertical position, 0-100). Tidy shows it
// as a banner above the rows.

import { h, clamp } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, registerCommand } from '../api.js';
import { tidyTopHooks } from '../tidy.js';
import { mediaUrl } from '../model.js';
import { pickFiles, toast, closeMenu } from '../ui.js';
import { EMOJI } from './emoji.js';
import { imageForCover, picturesOn } from './ai-pictures.js';

// ---------- icons ----------

const L = window.lucide;
const toPascal = (n) => n.replace(/(^|-)([a-z0-9])/g, (_m, _d, c) => c.toUpperCase());
const toKebab = (n) => n.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([a-zA-Z])(\d)/g, '$1-$2').toLowerCase();
const hasLucide = (n) => !!(L && L.icons && L.icons[toPascal(n)]);

export function validIcon(v) {
  if (typeof v !== 'string' || !v) return false;
  if (v.startsWith('lucide:')) return /^lucide:[a-z0-9-]{1,60}$/.test(v);
  return v.length <= 24 && !/[\s<>&"'\\]/.test(v) && /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(v);
}

/** The element for a board icon; falls back to a Lucide icon when none is set. */
export function boardIconEl(value, size = 16, fallback = 'file-text') {
  if (validIcon(value)) {
    if (value.startsWith('lucide:')) {
      const name = value.slice(7);
      return h('span', { class: 'bicon' }, icon(hasLucide(name) ? name : fallback || 'file-text', size));
    }
    return h('span', {
      class: 'bicon emoji',
      style: { width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.92)}px` },
    }, value);
  }
  return fallback ? h('span', { class: 'bicon' }, icon(fallback, size)) : null;
}

const CURATED = [
  'file-text', 'notebook', 'notebook-pen', 'book-open', 'bookmark', 'inbox', 'archive', 'folder', 'briefcase',
  'calendar', 'calendar-check', 'clock', 'list-todo', 'list-checks', 'square-check', 'clipboard-list', 'target',
  'flag', 'star', 'heart', 'sparkles', 'lightbulb', 'brain', 'rocket', 'zap', 'flame', 'trophy', 'gift',
  'house', 'building-2', 'map', 'map-pin', 'compass', 'globe', 'plane', 'car', 'mountain', 'tent', 'sun', 'moon',
  'leaf', 'flower-2', 'coffee', 'utensils', 'shopping-cart', 'wallet', 'piggy-bank', 'receipt', 'chart-line',
  'chart-pie', 'code', 'terminal', 'cpu', 'database', 'server', 'bug', 'wrench', 'settings', 'shield', 'lock',
  'key', 'mail', 'message-circle', 'phone', 'users', 'user', 'graduation-cap', 'school', 'pencil', 'pen-tool',
  'palette', 'camera', 'image', 'film', 'music', 'mic', 'headphones', 'gamepad-2', 'puzzle', 'dumbbell',
  'bike', 'heart-pulse', 'pill', 'baby', 'dog', 'cat', 'package', 'layers', 'layout-grid', 'tag', 'hash',
  'bell', 'smile', 'circle', 'square', 'triangle',
];

let allIcons = null;
function iconNames() {
  if (!allIcons) {
    const set = new Set(CURATED.filter(hasLucide));
    for (const k of Object.keys((L && L.icons) || {})) set.add(toKebab(k));
    allIcons = [...set].filter(hasLucide);
  }
  return allIcons;
}

// ---------- floating panels ----------

let openPanel = null;

function closePanel() {
  if (!openPanel) return;
  document.removeEventListener('pointerdown', openPanel.off, true);
  document.removeEventListener('keydown', openPanel.key, true);
  openPanel.el.remove();
  openPanel = null;
}

function showPanel(el, rect) {
  closeMenu();
  closePanel();
  document.body.append(el);
  const r = el.getBoundingClientRect();
  let x = rect.left;
  let y = rect.bottom + 6;
  if (x + r.width > innerWidth - 8) x = Math.max(8, innerWidth - r.width - 8);
  if (y + r.height > innerHeight - 8) y = Math.max(8, rect.top - r.height - 6);
  el.style.left = `${Math.round(x)}px`;
  el.style.top = `${Math.round(y)}px`;
  const off = (e) => { if (!el.contains(e.target)) closePanel(); };
  const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePanel(); } };
  setTimeout(() => document.addEventListener('pointerdown', off, true));
  document.addEventListener('keydown', key, true);
  openPanel = { el, off, key };
}

/** Emoji / Lucide picker. onPick(value | null). */
export function openIconPicker(rect, current, onPick) {
  let tab = current && current.startsWith('lucide:') ? 'icons' : 'emoji';
  const search = h('input', { class: 'pop-input ip-search', placeholder: 'Search', spellcheck: 'false', 'aria-label': 'Search icons' });
  const grid = h('div', { class: 'ip-grid', role: 'listbox' });
  const tabBtn = (id, label) => h('button', {
    class: 'ip-tab', 'data-tab': id,
    onclick: () => { tab = id; paint(); search.focus(); },
  }, label);
  const tabs = [tabBtn('emoji', 'Emoji'), tabBtn('icons', 'Icons')];
  const pick = (v) => { closePanel(); onPick(v); };
  const head = h('div', { class: 'ip-head' }, ...tabs, h('span', { class: 'ip-gap' }),
    current ? h('button', { class: 'ip-remove', onclick: () => pick(null) }, 'Remove') : null);
  const panel = h('div', { class: 'popover icon-picker', role: 'dialog', 'aria-label': 'Choose an icon' }, head, search, grid);

  let first = null;
  function paint() {
    tabs.forEach((t) => t.classList.toggle('on', t.dataset.tab === tab));
    const q = search.value.trim().toLowerCase();
    const words = q.split(/\s+/).filter(Boolean);
    const cells = [];
    if (tab === 'emoji') {
      for (const x of EMOJI) {
        if (words.length && !words.every((w) => x.k.includes(w))) continue;
        cells.push(h('button', {
          class: `ip-cell emoji${current === x.e ? ' on' : ''}`, title: x.k.split(' ')[0], 'aria-label': x.k.split(' ')[0],
          onclick: () => pick(x.e),
        }, x.e));
      }
    } else {
      const names = q ? iconNames().filter((n) => words.every((w) => n.includes(w))) : CURATED.filter(hasLucide);
      for (const n of names.slice(0, 240)) {
        cells.push(h('button', {
          class: `ip-cell${current === `lucide:${n}` ? ' on' : ''}`, title: n, 'aria-label': n,
          onclick: () => pick(`lucide:${n}`),
        }, icon(n, 19)));
      }
    }
    first = cells[0] || null;
    grid.replaceChildren(...(cells.length ? cells : [h('div', { class: 'ip-empty' }, 'Nothing found')]));
  }
  search.addEventListener('input', paint);
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter' && first) { e.preventDefault(); first.click(); } });
  paint();
  showPanel(panel, rect);
  search.focus();
}

// ---------- covers ----------

export const COVERS = [
  { id: 'stone', bg: '#e7e5e2' },
  { id: 'sand', bg: '#eee2cc' },
  { id: 'rose', bg: '#f2d5d3' },
  { id: 'sky', bg: '#d3e4f5' },
  { id: 'sage', bg: '#d7e6d2' },
  { id: 'lilac', bg: '#e2dbf2' },
  { id: 'slate', bg: '#47505c' },
  { id: 'ink', bg: '#23272f' },
  { id: 'dawn', bg: 'linear-gradient(120deg, #f6d5c4, #f2e6c6)' },
  { id: 'lagoon', bg: 'linear-gradient(120deg, #bfe2dd, #c8d7f3)' },
  { id: 'meadow', bg: 'linear-gradient(120deg, #d5eac6, #efedc3)' },
  { id: 'dusk', bg: 'linear-gradient(120deg, #d8c7ef, #f1c8d8)' },
  { id: 'ocean', bg: 'linear-gradient(120deg, #4b79a1, #283e51)' },
  { id: 'ember', bg: 'linear-gradient(120deg, #f0a35e, #e3655b)' },
  { id: 'forest', bg: 'linear-gradient(120deg, #5a7d5a, #2f4a3a)' },
  { id: 'night', bg: 'linear-gradient(120deg, #3a3f5c, #1c1f2e)' },
];
const presetOf = (id) => COVERS.find((c) => c.id === id);

function validCover(c) {
  if (!c || typeof c !== 'object') return null;
  if (c.kind === 'color' && presetOf(c.id)) return c;
  if (c.kind === 'image' && typeof c.file === 'string' && /^[\w.-]{1,120}$/.test(c.file)) return c;
  return null;
}

function openCoverPicker(rect, current) {
  const sw = COVERS.map((c) => h('button', {
    class: `cv-swatch${current && current.kind === 'color' && current.id === c.id ? ' on' : ''}`,
    title: c.id, 'aria-label': `Cover: ${c.id}`, style: { background: c.bg },
    onclick: () => { closePanel(); setCover({ kind: 'color', id: c.id }); },
  }));
  const panel = h('div', { class: 'popover cover-picker', role: 'dialog', 'aria-label': 'Choose a cover' },
    h('div', { class: 'ip-head' }, h('span', { class: 'pop-title cv-title' }, 'Cover'), h('span', { class: 'ip-gap' }),
      current ? h('button', { class: 'ip-remove', onclick: () => { closePanel(); setCover(null); } }, 'Remove') : null),
    h('div', { class: 'cv-grid' }, sw),
    h('button', { class: 'btn cv-upload', onclick: () => { closePanel(); uploadCover(); } }, icon('upload', 15), h('span', {}, 'Upload an image')),
    picturesOn() ? h('button', { class: 'btn cv-upload', onclick: () => { closePanel(); generateCover(); } }, icon('sparkles', 15), h('span', {}, 'Generate with AI')) : null);
  showPanel(panel, rect);
}

async function generateCover() {
  const board = api.board();
  const file = await imageForCover();
  if (file && api.board() === board) setCover({ kind: 'image', file, pos: 50 });
}

async function uploadCover() {
  const [file] = await pickFiles('image/*', false);
  if (!file) return;
  if (!/^image\//.test(file.type)) { toast(`${file.name} isn't an image.`); return; }
  try {
    const fromName = (file.name || '').split('.').pop().toLowerCase();
    const ext = /^[a-z0-9]{1,8}$/.test(fromName) ? fromName : (file.type.split('/')[1] || 'png').replace(/[^a-z0-9]/g, '').slice(0, 8);
    const name = await window.cn.saveMedia(new Uint8Array(await file.arrayBuffer()), ext);
    setCover({ kind: 'image', file: name, pos: 50 });
  } catch (err) {
    console.error(err);
    toast('Couldn\'t add that image.');
  }
}

// ---------- applying changes ----------

function extra(b) {
  if (!b.extra || typeof b.extra !== 'object') b.extra = {};
  return b.extra;
}

/** Copy the board's icon to its library entry. Returns true if it changed. */
export function syncMeta(b) {
  const lib = api.library();
  if (!b || !lib) return false;
  const meta = lib.boards.find((m) => m.id === b.id);
  if (!meta) return false;
  const v = b.extra && validIcon(b.extra.icon) ? b.extra.icon : null;
  if ((meta.icon || null) === v) return false;
  if (v) meta.icon = v; else delete meta.icon;
  api.refreshSidebar();
  return true;
}

export function setIcon(v) {
  const b = api.board();
  if (!b) return;
  if (v && validIcon(v)) extra(b).icon = v;
  else if (b.extra) delete b.extra.icon;
  api.change();
  syncMeta(b);
  paintAll();
}

export function setCover(c) {
  const b = api.board();
  if (!b) return;
  if (c) extra(b).cover = c;
  else if (b.extra) delete b.extra.cover;
  api.change();
  paintAll();
}

/** Opens the icon picker for the open board, next to its icon. */
export function pickIcon(rect) {
  const b = api.board();
  if (!b) return;
  const r = rect || (topBtn && topBtn.getBoundingClientRect());
  openIconPicker(r, b.extra && b.extra.icon, setIcon);
}

// ---------- top bar icon ----------

let topBtn = null;

function paintTopbar() {
  if (!topBtn) return;
  const b = api.board();
  const v = b && b.extra && validIcon(b.extra.icon) ? b.extra.icon : null;
  topBtn.classList.toggle('empty', !v);
  topBtn.title = v ? 'Change icon' : 'Add an icon';
  topBtn.replaceChildren(v ? boardIconEl(v, 18) : icon('smile-plus', 16));
}

// ---------- Tidy: cover banner and page icon ----------

let head = null; // { el, board, paint }

function coverEl(cover) {
  const box = h('div', { class: `cover k-${cover.kind}${cover.kind === 'color' ? ` c-${cover.id}` : ''}` });
  let img = null;
  if (cover.kind === 'color') box.style.background = presetOf(cover.id).bg;
  else {
    img = h('img', { class: 'cover-img', src: mediaUrl(cover.file), alt: '', draggable: 'false' });
    img.style.objectPosition = `center ${clamp(Number(cover.pos ?? 50), 0, 100)}%`;
    img.addEventListener('error', () => box.classList.add('broken'));
    box.append(img);
  }
  const bbtn = (label, fn) => h('button', { class: 'cover-btn', onclick: fn }, label);
  const bar = h('div', { class: 'cover-bar' },
    bbtn('Change cover', (e) => openCoverPicker(e.currentTarget.getBoundingClientRect(), cover)),
    img ? bbtn('Reposition', () => reposition(box, img, cover)) : null,
    bbtn('Remove', () => setCover(null)));
  box.append(bar);
  return box;
}

function reposition(box, img, cover) {
  let pos = clamp(Number(cover.pos ?? 50), 0, 100);
  const bar = box.querySelector('.cover-bar');
  const hint = h('div', { class: 'cover-hint' }, 'Drag the image to reposition');
  const done = (save) => {
    box.classList.remove('repos');
    hint.remove();
    img.removeEventListener('pointerdown', down);
    if (save) setCover({ ...cover, pos: Math.round(pos * 10) / 10 });
    else { img.style.objectPosition = `center ${cover.pos ?? 50}%`; paintAll(); }
  };
  bar.replaceChildren(
    h('button', { class: 'cover-btn primary', onclick: () => done(true) }, 'Save position'),
    h('button', { class: 'cover-btn', onclick: () => done(false) }, 'Cancel'));
  box.classList.add('repos');
  box.append(hint);
  function down(e) {
    if (e.button !== 0) return;
    e.preventDefault();
    const r = box.getBoundingClientRect();
    const nw = img.naturalWidth || r.width;
    const nh = img.naturalHeight || r.height;
    const shown = Math.max(r.height, (r.width * nh) / nw); // rendered height under object-fit: cover
    const overflow = shown - r.height;
    if (overflow < 1) return;
    const y0 = e.clientY;
    const p0 = pos;
    const move = (ev) => {
      pos = clamp(p0 - ((ev.clientY - y0) / overflow) * 100, 0, 100);
      img.style.objectPosition = `center ${pos}%`;
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('grabbing');
    };
    document.body.classList.add('grabbing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }
  img.addEventListener('pointerdown', down);
}

function tidyHead({ board }) {
  const el = h('div', { class: 'tidy-head' });
  const paint = () => {
    const ex = board.extra || {};
    const cover = validCover(ex.cover);
    const ic = validIcon(ex.icon) ? ex.icon : null;
    el.className = `tidy-head${cover ? ' has-cover' : ''}${ic ? ' has-icon' : ''}`;
    const actions = h('div', { class: 'page-actions' },
      ic ? null : h('button', { class: 'page-act', onclick: (e) => openIconPicker(e.currentTarget.getBoundingClientRect(), null, setIcon) },
        icon('smile-plus', 15), h('span', {}, 'Add icon')),
      cover ? null : h('button', {
        class: 'page-act',
        onclick: () => {
          const pool = COVERS.filter((c) => c.bg.startsWith('linear'));
          setCover({ kind: 'color', id: pool[Math.floor(Math.random() * pool.length)].id });
        },
      }, icon('image', 15), h('span', {}, 'Add cover')));
    const page = h('div', { class: 'page-head' },
      ic ? h('button', {
        class: 'page-icon', title: 'Change icon', 'aria-label': 'Change icon',
        onclick: (e) => openIconPicker(e.currentTarget.getBoundingClientRect(), ic, setIcon),
      }, boardIconEl(ic, 58)) : null,
      actions);
    el.replaceChildren(...[cover ? coverEl(cover) : null, page].filter(Boolean));
  };
  paint();
  head = { el, board, paint };
  return el;
}

function paintAll() {
  paintTopbar();
  if (head && head.el.isConnected && head.board === api.board()) head.paint();
}

// ---------- setup ----------

export function setup() {
  const title = document.getElementById('board-title');
  if (title) {
    topBtn = h('button', {
      class: 'ibtn board-icon-btn empty', id: 'board-icon', 'aria-label': 'Board icon',
      onclick: () => pickIcon(),
    });
    title.before(topBtn);
  }
  tidyTopHooks.push(tidyHead);

  on('board:opened', (b) => {
    if (syncMeta(b)) api.saveLibrary();
    paintTopbar();
  });
  on('board:changed', (b) => {
    // Undo/redo may have changed the icon.
    syncMeta(b);
    paintTopbar();
  });

  registerCommand({ id: 'board.icon', label: 'Change board icon', icon: 'smile-plus', run: () => pickIcon() });
  registerCommand({
    id: 'board.cover', label: 'Change cover', icon: 'image',
    run: () => {
      const b = api.board();
      if (!b) return;
      if (api.mode() !== 'tidy') api.setMode('tidy');
      const r = topBtn ? topBtn.getBoundingClientRect() : { left: 300, top: 60, bottom: 60 };
      openCoverPicker(r, b.extra && validCover(b.extra.cover));
    },
  });
}
