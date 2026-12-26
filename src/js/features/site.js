// Imported pages: an HTML file, a project folder or a zip, live in a card.
//
// A page item: { type: 'site', file, entry, title, text, poster: { file, w, h },
// height, view, autoload }. `file` is a zip in the media folder that
// main/features/site.js serves from an address of its own, so the page can't
// reach the app or the notes. `text` is what the page says, for search and AI.
// `view` is the width it is shown at ('desktop' | 'phone'; none: the card's own).
// Unlike embeds, these are your own files, so they load by themselves unless
// `autoload` is false. On a board others can write on they may be anyone's, so
// there each one waits for a press. Exports show the picture.
//
// Where a page was imported from is kept by the main process on this PC only.
// Older items may hold that path in `from`: it's never used, because on a shared
// board it could name any file here.

import { h, iconBtn } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, registerInsert, registerCommand, registerItemActions } from '../api.js';
import { newItem, mediaUrl } from '../model.js';
import { openMenu, toast } from '../ui.js';
import { busyPill } from '../ai-core.js';
import { boardRect } from '../web-prompt.js';
import { heightGrip } from '../height-grip.js';
import { nameField } from './embed.js';
import { askFirst } from '../ask-first.js';
import { othersWrite } from '../shared-boards.js';

const MIN_H = 160;
const DESKTOP = 1280;
const PHONE = 390;
const SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups allow-pointer-lock';
const FILE = /^[a-z0-9]+-[a-f0-9]+\.zip$/;

const heightOf = (it) => Math.max(MIN_H, Math.min(1400, Math.round(+it.height) || 440));
const nameOf = (it) => String(it.title || '').trim() || 'Page';
// A folder's index.html is opened as the folder itself: apps with their own routes expect "/".
const srcOf = (it) => `site://${it.file.slice(0, -4)}/${String(it.entry || 'index.html').replace(/(^|\/)index\.html$/, '$1').split('/').map(encodeURIComponent).join('/')}`;
const shared = () => othersWrite(api.openId());
/** Pages opened on a shared board since it was opened, so a redraw doesn't close them. Another file needs another press. */
const opened = new Set();
const keyOf = (it) => `${it.id} ${it.file}`;
const waits = (it) => (shared() ? !opened.has(keyOf(it)) : it.autoload === false);
const live = (it) => !!api.board() && api.board().items.includes(it);

/** Shows "label…" while a promise runs. */
async function busy(label, p) {
  const done = busyPill(label);
  try { return await p; } finally { done(); }
}

/** The page's picture, for places where nothing may run. */
export function siteStill(it) {
  const pic = it.poster && it.poster.file;
  return h('div', { class: 'card site-still' },
    h('div', { class: 'site-still-name' }, icon('panels-top-left', 14), h('span', { dir: 'auto' }, nameOf(it))),
    pic ? h('img', { src: mediaUrl(pic), alt: '' }) : null);
}

export function siteWidget(it, c) {
  if (document.body.classList.contains('xp')) {
    const el = siteStill(it);
    if (c.mode !== 'tidy') el.style.height = `${heightOf(it)}px`;
    return el;
  }

  let frame = null;
  const back = h('div', { class: 'site-back' });
  const stage = h('div', { class: 'em-stage site-stage' }, back);
  const title = h('span', { class: 'em-title', dir: 'auto' }, nameOf(it));
  const reload = iconBtn('refresh-cw', 'Reload page', () => load());
  const full = iconBtn('maximize', 'Full screen', () => fullScreen());
  const more = iconBtn('ellipsis', 'Page options', () => options());
  const head = h('div', { class: 'em-head' }, icon('panels-top-left', 14), title, h('span', { class: 'em-host' }), reload, full, more);
  const box = h('div', { class: 'card embed site' }, head, stage);

  /** Sizes the page: as wide as the card, or drawn at a set width and scaled to fit. */
  function fit() {
    if (!frame) return;
    const w = stage.clientWidth;
    const hh = stage.clientHeight;
    const big = document.fullscreenElement === stage;
    const want = it.view === 'phone' ? PHONE : it.view === 'desktop' && !big ? DESKTOP : 0;
    const s = frame.style;
    if (!want || (want === DESKTOP && w >= DESKTOP)) { s.cssText = ''; return; }
    const k = want === PHONE ? Math.min(1, w / PHONE) : w / want;
    s.cssText = `width:${want}px;height:${hh / k}px;transform-origin:0 0;transform:scale(${k});left:${Math.max(0, (w - want * k) / 2)}px;right:auto`;
  }

  function drawBack() {
    const pic = it.poster && it.poster.file;
    back.replaceChildren(...[
      pic ? h('img', { src: mediaUrl(pic), alt: '', draggable: 'false', onerror: (e) => e.target.remove() }) : null,
      !frame && waits(it) ? h('button', { class: 'btn site-open', onclick: load }, icon('play', 15), 'Open page') : null,
    ].filter(Boolean));
  }

  function load() {
    if (!FILE.test(it.file || '')) { back.replaceChildren(h('div', { class: 'em-msg' }, h('div', { class: 'em-big' }, 'This page\'s file is missing.'))); return; }
    if (frame) frame.remove();
    const auto = !shared() && it.autoload !== false; // nobody pressed anything (see busy() in sync.js)
    if (!auto) opened.add(keyOf(it));
    frame = h('iframe', { sandbox: SANDBOX, allow: shared() ? 'fullscreen' : 'fullscreen; autoplay', title: nameOf(it), src: srcOf(it), 'data-auto': auto ? '1' : null });
    const f = frame;
    f.style.visibility = 'hidden'; // the picture stays until the page is there
    f.addEventListener('load', () => { f.style.visibility = ''; }, { once: true });
    setTimeout(() => { f.style.visibility = ''; }, 2500);
    stage.append(frame);
    const v = f.style.visibility;
    fit();
    f.style.visibility = v;
    drawBack();
  }

  async function fullScreen() {
    if (!frame) load();
    const tip = h('button', { class: 'site-exit', onclick: () => document.exitFullscreen() }, icon('minimize', 14), 'Leave full screen (Esc)');
    stage.append(tip);
    const change = () => {
      fit();
      if (document.fullscreenElement === stage) { if (frame) frame.focus(); return; } // so arrow keys turn slides at once
      document.removeEventListener('fullscreenchange', change);
      tip.remove();
    };
    document.addEventListener('fullscreenchange', change);
    try { await stage.requestFullscreen(); } catch { document.removeEventListener('fullscreenchange', change); tip.remove(); }
  }

  /** Takes over what an import or another look found. */
  function take(r, { name = false } = {}) {
    const old = nameOf(it);
    if (r.file) Object.assign(it, { file: r.file, entry: r.entry });
    delete it.from; // from an older version
    it.text = r.text || '';
    if (r.poster) it.poster = r.poster; else delete it.poster;
    if (name && r.title) it.title = r.title;
    if (nameOf(it) !== old) title.textContent = nameOf(it);
    load();
    c.change();
  }

  /** kind: a file or folder to choose. Without it, the place this page came from. */
  async function update(kind, from) {
    if (from && shared() && !(await askFirst('Update this page?', [`It is read again from ${from}, and everyone on this board gets it.`], 'Update'))) return;
    const r = await busy('Updating the page', kind ? window.cn.invoke('x:site:pick', kind) : window.cn.invoke('x:site:update', it.file, it.entry));
    if (!r || !live(it)) return;
    if (!r.ok) { toast(r.error || 'That isn\'t a page anymore.', 7000); return; }
    take(r);
    toast('Page updated.', 2500);
  }

  async function startAt(entry) {
    const r = await busy('Opening', window.cn.invoke('x:site:look', { file: it.file, entry }));
    if (!live(it)) return;
    if (!r.ok) { toast(r.error, 6000); return; }
    it.entry = entry;
    take(r, { name: true });
  }

  async function options() {
    const r = more.getBoundingClientRect();
    const [pages, from] = await Promise.all([window.cn.invoke('x:site:pages', it.file).catch(() => []), window.cn.invoke('x:site:source', it.file).catch(() => null)]);
    const width = (label, v, ic) => ({ label, icon: ic, active: (it.view || '') === v, onClick: () => { if (v) it.view = v; else delete it.view; fit(); c.change(); } });
    openMenu({ x: r.left, y: r.bottom + 4, flipY: r.top }, [
      { heading: 'Show it as' },
      width('Card width', '', 'panels-top-left'),
      width('Computer screen', 'desktop', 'monitor'),
      width('Phone', 'phone', 'smartphone'),
      'sep',
      ...(Array.isArray(pages) && pages.length > 1 ? [{ label: 'Start page', icon: 'files', children: () => pages.map((p) => ({ label: p, icon: 'file', active: p === (it.entry || 'index.html'), onClick: () => startAt(p) })) }] : []),
      ...(shared() ? [] : [{ label: 'Load automatically', icon: it.autoload === false ? 'square' : 'square-check', onClick: () => { if (it.autoload === false) { delete it.autoload; if (!frame) load(); } else it.autoload = false; c.change(); } }]),
      { label: 'Rename', icon: 'pencil', onClick: () => nameField(title, it.title, nameOf(it), (v) => { if (v) it.title = v; else delete it.title; title.textContent = nameOf(it); c.change(); }) },
      from ? { label: 'Update from the original', icon: 'folder-sync', onClick: () => update(null, from) }
        : { label: 'Update from a file', icon: 'folder-sync', children: () => [
          { label: 'Choose a page', icon: 'panels-top-left', onClick: () => update('file') },
          { label: 'Choose a folder', icon: 'folder-code', onClick: () => update('folder') },
        ] },
    ]);
  }

  box.cnLayout = () => { box.style.height = `${heightOf(it)}px`; fit(); };
  box.cnLayout();
  if (c.mode === 'tidy') box.append(heightGrip(it, c, { min: MIN_H, onSize: box.cnLayout }));
  drawBack();
  const ro = new ResizeObserver(fit);
  ro.observe(stage);
  // Pages start when they are about to be seen, so a board with many of them opens quickly.
  const io = new IntersectionObserver((es) => {
    if (!es.some((e) => e.isIntersecting)) return;
    io.disconnect();
    if (!waits(it) && !frame) load();
  }, { rootMargin: '300px' });
  io.observe(box);
  box.cnDestroy = () => { ro.disconnect(); io.disconnect(); if (frame) frame.remove(); frame = null; };
  return box;
}

// ---------- importing ----------

function makeItem(r, name) {
  const it = newItem('site', { file: r.file, entry: r.entry, title: r.title || name || '', text: r.text || '' });
  if (r.poster) it.poster = r.poster;
  if (r.wide) it.view = 'desktop';
  opened.add(keyOf(it)); // you just chose it
  if (r.blank) toast('The page came up empty. It may need its own server to work.', 8000);
  else if (r.missing) toast(`${r.missing === 1 ? 'One file' : `${r.missing} files`} this page uses ${r.missing === 1 ? 'wasn\'t' : 'weren\'t'} beside it. Drop the whole folder to bring everything.`, 8000);
  else toast('Page added.', 2000);
  return it;
}

const baseName = (p) => String(p || '').split(/[\\/]/).pop().replace(/\.(html?|zip)$/i, '');

/** Could this dropped file be a page, a zip or a folder? Folders have no type. */
export const maybeSite = (f) => !!f && (/\.(html?|zip|jsx|tsx)$/i.test(f.name || '') || (!f.type && !/\.[a-z0-9]{1,8}$/i.test(f.name || '')));

/** A new item, or false when the person was told what's wrong. */
export async function importSite(file) {
  const p = window.cn.pathForFile(file);
  const isPage = /\.html?$/i.test(file.name || '');
  // Without a path (dragged out of a browser, say) an HTML file still has its text.
  const r = await busy(`Adding ${file.name}`, p ? window.cn.invoke('x:site:import', p) : isPage ? file.text().then((html) => window.cn.invoke('x:site:html', { html })) : { ok: false, other: true });
  if (r.ok) return makeItem(r, baseName(file.name));
  if (r.other) { toast(`${file.name} isn't something a board can show.`); return false; }
  toast(r.error, 9000);
  return false;
}

async function pick(kind) {
  const r = await busy('Adding a page', window.cn.invoke('x:site:pick', kind));
  if (!r) return null;
  if (!r.ok) { toast(r.error || 'That isn\'t a page.', 9000); return null; }
  return [makeItem(r, baseName(r.path))];
}

const isPageCode = (it) => it.type === 'code' && /^\s*(<!--[\s\S]*?-->\s*)?<(!doctype\s+html|html|head|body)\b/i.test(it.text || '');

/** A code block with a page in it: the page goes right after it. */
async function showCode(it) {
  const r = await busy('Making the page', window.cn.invoke('x:site:html', { html: it.text }));
  if (!live(it)) return;
  if (!r.ok) { toast(r.error, 7000); return; }
  const n = makeItem(r, it.name);
  const items = api.board().items;
  n.x = (it.x || 0) + (it.w || 480) + 40;
  n.y = it.y || 0;
  items.splice(items.indexOf(it) + 1, 0, n);
  api.change();
  api.rerender();
}

export function setup() {
  on('board:opened', () => opened.clear());
  registerInsert({ id: 'site', label: 'HTML page', icon: 'panels-top-left', kw: 'html import page slides artifact website file zip', run: () => pick('file') });
  registerInsert({ id: 'sitefolder', label: 'Web project folder', icon: 'folder-code', kw: 'project folder import react vite build dist website html', run: () => pick('folder') });
  const add = (kind) => async () => { const at = boardRect(); const its = await pick(kind); if (its && api.board()) api.insertItems(its, at.center); };
  registerCommand({ id: 'site.file', label: 'Import an HTML page', icon: 'panels-top-left', run: add('file') });
  registerCommand({ id: 'site.folder', label: 'Import a web project folder', icon: 'folder-code', run: add('folder') });
  registerItemActions((items) => (items.length === 1 && isPageCode(items[0]) ? [
    { heading: 'Page' },
    { label: 'Show as a live page', icon: 'panels-top-left', onClick: () => showCode(items[0]) },
  ] : []));
}
