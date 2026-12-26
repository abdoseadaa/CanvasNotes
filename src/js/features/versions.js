// Version history: a page over the board area with the versions of the open
// board, a read-only preview, and Restore and Copy as new board. The versions
// are made and stored in the main process (main/board-store.js).
//
// The preview draws items itself instead of using the widgets, because those
// save, play and fetch things. It only ever loads media files from the library.

import { mathForPrint } from './math.js';
import { stickerStill } from '../stickers.js';
import { siteStill } from './site.js';
import { h, svgEl, fmtTime } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, registerBoardMenu, registerCommand } from '../api.js';
import { toast } from '../ui.js';
import { flush } from '../store.js';
import { itemText, estimateH, hostOf, mediaUrl, STICKY_COLORS } from '../model.js';
import { drawingSvgNode } from '../draw-dom.js';
import { drawingName, elsOf } from '../draw-core.js';
import { tableReader } from '../table-model.js';
import { drawChart } from '../chart-draw.js';
import { dbPrint, dbTable } from '../db-print.js';
import { sanitizedNodes } from './export-common.js';
import { boardIconEl } from './boardlook.js';
import { noteUnlocked } from './lock.js';

// ---------- preview ----------

const arr = (v) => (Array.isArray(v) ? v : []);

function rich(o) {
  const html = typeof o.html === 'string' ? o.html.trim() : '';
  const el = h('div', { class: 'ver-rich' });
  if (html) el.append(sanitizedNodes(html)); else el.textContent = o.text || '';
  return el;
}

const fileCard = (ic, name, sub) => h('div', { class: 'ver-card ver-file' }, icon(ic, 16),
  h('div', { class: 'ver-file-text' }, h('div', { class: 'ver-file-name' }, name), sub ? h('div', { class: 'ver-file-sub' }, sub) : null));

function drawItem(it, missing) {
  const gone = typeof it.file === 'string' && missing.has(it.file);
  const sub = (s) => (gone ? 'File missing' : s);
  switch (it.type) {
    case 'text': return h('div', { class: `ver-text s-${it.style || 'p'}` }, it.style === 'bullet' ? h('span', { class: 'ver-dot' }, '•') : null, rich(it));
    case 'sticky': {
      const c = STICKY_COLORS.includes(it.color) ? it.color : 'yellow';
      return h('div', { class: 'ver-sticky', style: { background: `var(--st-${c})`, color: `var(--st-${c}-t)` } }, rich(it));
    }
    case 'checklist': return h('div', { class: 'ver-card' },
      it.title ? h('div', { class: 'ver-cl-title' }, it.title) : null,
      arr(it.rows).filter(Boolean).map((r) => h('div', { class: `ver-cl-row${r.done ? ' done' : ''}` }, icon(r.done ? 'square-check' : 'square', 16), rich(r))));
    case 'image':
      if (gone) return fileCard('image', it.caption || 'Image', 'File missing');
      return h('div', {}, h('img', { class: 'ver-img', src: mediaUrl(it.file), alt: it.caption || '', draggable: 'false' }), it.caption ? h('div', { class: 'ver-file-sub' }, it.caption) : null);
    case 'sticker': {
      const el = gone ? null : stickerStill(it);
      return el ? h('div', { style: { width: `${Math.min(280, +it.w || 180)}px`, maxWidth: '100%' } }, el) : fileCard('sticker', it.name || 'Sticker', gone ? 'File missing' : '');
    }
    case 'audio': return fileCard('mic', it.name || 'Voice note', sub(fmtTime(it.duration)));
    case 'video': return fileCard(it.kind === 'link' ? 'link' : 'film', it.title || hostOf(it.url) || 'Video', sub(it.url));
    case 'link': return fileCard('link', it.title || it.url || 'Link', it.url);
    case 'pdf': return fileCard('file-text', it.name || 'PDF', sub('PDF'));
    case 'drawing': {
      if (!elsOf(it).length) return h('div', { class: 'ver-card' }, `${drawingName(it)} (empty)`);
      const s = drawingSvgNode(it);
      s.classList.add('ver-draw');
      s.style.maxWidth = `${s.getAttribute('width')}px`;
      return h('div', {}, it.title ? h('div', { class: 'ver-cl-title', dir: 'auto' }, String(it.title)) : null, s);
    }
    case 'table': {
      const t = { ...it, rows: arr(it.rows).filter(Boolean), cols: arr(it.cols).filter(Boolean) };
      const read = tableReader(t);
      return h('div', { class: 'ver-table' }, h('table', {}, t.rows.map((r, i) => h('tr', {},
        t.cols.map((c) => h(it.header && i === 0 ? 'th' : 'td', { dir: 'auto' }, read(r, c)))))));
    }
    case 'db': {
      const p = dbPrint(it);
      return h('div', {}, h('div', { class: 'ver-cl-title', dir: 'auto' }, p.title), h('div', { class: 'ver-table' }, dbTable(p)));
    }
    case 'dblist': return h('div', { class: 'ver-card' }, h('div', { class: 'ver-cl-title', dir: 'auto' }, String(it.title || 'Live list')), 'A live list. Its rows are on the boards they come from.');
    case 'code': return h('div', { class: 'ver-card' }, it.name ? h('div', { class: 'ver-cl-title' }, it.name) : null, h('pre', { class: 'ver-code', dir: 'ltr' }, String(it.text || '')));
    case 'drawref': return fileCard('pencil', 'Linked drawing', 'It is kept where it was drawn.');
    case 'math': return mathForPrint(it) || h('div', { class: 'ver-card' }, 'Empty equation');
    case 'soundpin': return fileCard('map-pin', it.label || 'Sound pin', sub(fmtTime(it.duration)));
    case 'chart': return h('div', { class: 'ver-card' }, drawChart(it, { width: 480, height: Math.max(200, Math.min(600, +it.height || 320)) }).svg);
    case 'cards': return h('div', { class: 'ver-card' }, itemText(it).trim() || 'No cards yet');
    case 'request': return h('div', { class: 'ver-card' }, h('pre', { class: 'ver-code', dir: 'ltr' }, itemText(it) || 'Empty request'));
    case 'embed': return fileCard('app-window', it.title || it.url || 'Web page', it.title ? String(it.url || '') : 'Web page');
    case 'site': return siteStill(it);
    case 'divider': return h('div', { class: 'ver-line' });
    case 'frame': return h('div', { class: 'ver-frame', style: { minHeight: `${+it.height || 0}px` } }, it.title || 'Frame');
    case 'shape': return h('div', { class: 'ver-card ver-shape', style: { minHeight: `${+it.height || 0}px` } }, rich(it));
    default: return h('div', { class: 'ver-card' }, itemText(it) || it.type);
  }
}

function safeItem(it, missing) {
  try { return drawItem(it, missing); } catch (err) { console.error(err); return h('div', { class: 'ver-card' }, 'This item can\'t be shown here.'); }
}

/** Tidy: in order. Space: where the cards were, scaled to fit. */
function preview(board, missing) {
  const items = arr(board.items).filter((it) => it && it.id && it.type && it.type !== 'arrow');
  if (!items.length) return h('div', { class: 'ver-none' }, 'This version is empty.');
  if (board.mode !== 'space') return h('div', { class: 'ver-tidy' }, items.map((it) => h('div', { class: 'ver-row' }, safeItem(it, missing))));
  const box = items.map((it) => ({ it, x: +it.x || 0, y: +it.y || 0, w: +it.w || 300, h: estimateH(it) || 40 }));
  const x0 = Math.min(...box.map((b) => b.x));
  const y0 = Math.min(...box.map((b) => b.y));
  const w = Math.max(...box.map((b) => b.x + b.w)) - x0;
  const height = Math.max(...box.map((b) => b.y + b.h)) - y0;
  box.sort((a, b) => (b.it.type === 'frame') - (a.it.type === 'frame') || (a.it.z || 0) - (b.it.z || 0));
  const world = h('div', { class: 'ver-world', style: { width: `${w}px`, height: `${height}px` } },
    box.map((b) => h('div', { class: 'ver-at', style: { left: `${b.x - x0}px`, top: `${b.y - y0}px`, width: `${b.w}px` } }, safeItem(b.it, missing))));
  const el = h('div', { class: 'ver-space' }, world);
  const fit = () => {
    const k = Math.min(1, (el.clientWidth || w) / w);
    world.style.transform = `scale(${k})`;
    el.style.height = `${Math.ceil(height * k) + 8}px`;
  };
  new ResizeObserver(() => requestAnimationFrame(fit)).observe(el);
  return el;
}

// ---------- words ----------

const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const fullFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function dayName(t) {
  const d = new Date(t).toDateString();
  const now = new Date();
  if (d === now.toDateString()) return 'Today';
  now.setDate(now.getDate() - 1);
  return d === now.toDateString() ? 'Yesterday' : dayFmt.format(t);
}

/** "2 items added, 1 edited", or '' when nothing changed. */
function changeText(d) {
  const parts = [];
  for (const [k, word] of [['added', 'added'], ['removed', 'removed'], ['edited', 'edited']]) {
    if (d[k]) parts.push(`${d[k]} ${parts.length ? '' : d[k] === 1 ? 'item ' : 'items '}${word}`);
  }
  if (d.moved) parts.push('items moved');
  if (d.title) parts.push('title changed');
  if (d.look) parts.push('icon, cover or page settings changed');
  const s = parts.join(', ');
  return s[0] ? s[0].toUpperCase() + s.slice(1) : '';
}

// ---------- page ----------

let page = null;

function closePage() {
  if (!page) return;
  document.removeEventListener('keydown', page.key, true);
  page.off.forEach((fn) => fn());
  page.el.remove();
  page = null;
  const v = document.getElementById('view');
  if (v) v.removeAttribute('inert');
}

export async function openVersions(id = api.openId()) {
  if (!id) return;
  if (!api.board() || api.board().id !== id) await api.openBoard(id);
  const board = api.board();
  if (!board || board.id !== id) { if (api.openId() === id) toast('Unlock the board to see its versions.'); return; }
  closePage();
  await flush();
  const r = await window.cn.invoke('x:versions:list', id);
  if (!r || !r.ok) { toast((r && r.error) || 'The versions couldn\'t be read.'); return; }
  if (api.board() !== board || page) return;

  const list = h('nav', { class: 'ver-list', 'aria-label': 'Versions' });
  const pane = h('div', { class: 'ver-pane' });
  const el = h('section', { class: 'ai-page ver-page modal', tabindex: '-1', 'aria-label': 'Version history' },
    h('header', { class: 'ai-page-bar' },
      h('button', { class: 'ai-back', onclick: closePage, title: 'Back (Esc)' }, icon('arrow-left', 16), h('span', {}, `Back to ${board.title || 'Untitled'}`)),
      h('span', { class: 'ver-head' }, 'Version history')),
    h('div', { class: 'ver-cols' }, list, pane));
  // Links in an old version don't open anything.
  pane.addEventListener('click', (e) => { if (e.target.closest('a')) e.preventDefault(); }, true);

  let seq = 0;
  const rows = new Map();
  const mark = (t) => rows.forEach((b, k) => { b.classList.toggle('on', k === t); b.setAttribute('aria-current', String(k === t)); });
  const show = (title, notes, buttons, body) => {
    pane.replaceChildren(
      h('div', { class: 'ver-top' }, h('div', { class: 'ver-top-text' }, h('div', { class: 'ver-when' }, title), notes.filter(Boolean).map((n) => h('div', { class: 'ver-note' }, n))), h('div', { class: 'ver-btns' }, buttons)),
      h('div', { class: 'ver-scroll' }, body));
  };
  const paper = (b, missing) => h('div', { class: 'ver-paper' },
    h('div', { class: 'ver-title' }, b.extra && b.extra.icon ? boardIconEl(b.extra.icon, 24) : null, h('span', {}, b.title || 'Untitled')), preview(b, missing));

  function pickNow() {
    seq++;
    mark('now');
    show('Now', ['The board as it is.'], [], paper(board, new Set()));
  }

  async function pick(t) {
    const my = ++seq;
    mark(t);
    const got = await window.cn.invoke('x:versions:get', id, t);
    if (my !== seq || !page) return;
    if (!got || !got.ok) { show(fullFmt.format(t), [(got && got.error) || 'That version couldn\'t be read.'], [], h('div')); return; }
    const v = got.version;
    const since = v.fromNow ? changeText(v.fromNow) : '';
    const n = v.missing.length;
    let busy = false;
    const once = (fn) => async () => { if (busy) return; busy = true; try { await fn(); } finally { busy = false; } };
    show(fullFmt.format(t), [
      v.changes ? `In this version: ${(changeText(v.changes) || 'No visible changes').replace(/^./, (c) => c.toLowerCase())}` : 'The oldest version kept',
      since ? `Since then: ${since.replace(/^./, (c) => c.toLowerCase())}` : 'The same as the board now',
      n ? h('span', { class: 'ver-warn' }, `${n} ${n === 1 ? 'file' : 'files'} in this version ${n === 1 ? 'is' : 'are'} missing and can't be restored`) : null,
    ], [
      h('button', { class: 'btn', onclick: once(() => copy(t)) }, 'Copy as new board'),
      h('button', { class: 'btn primary', onclick: once(() => restore(t)) }, 'Restore'),
    ], paper(v.board, new Set(v.missing)));
  }

  async function restore(t) {
    await flush();
    const got = await window.cn.invoke('x:versions:restore', id, t);
    if (!got || !got.ok) { toast((got && got.error) || 'That version couldn\'t be restored.'); return; }
    if (api.board() !== board) return;
    closePage();
    api.replaceContent(got.content);
    toast(`Restored the version from ${fullFmt.format(t)}`, 8000, { label: 'Undo', onClick: () => { if (api.board() === board) api.undo(); } });
  }

  async function copy(t) {
    const got = await window.cn.invoke('x:versions:copy', id, t);
    if (!got || !got.ok) { toast((got && got.error) || 'That version couldn\'t be copied.'); return; }
    const { locked, icon: ic, ...meta } = got.meta;
    if (locked) { meta.locked = true; noteUnlocked(meta.id); }
    if (typeof ic === 'string') meta.icon = ic;
    const lib = api.library();
    const src = lib.boards.find((b) => b.id === id);
    if (src && src.folder) meta.folder = src.folder;
    lib.boards.unshift(meta);
    await api.saveLibrary();
    await api.openBoard(meta.id);
    toast(`Made "${meta.title}"`);
  }

  const row = (t, label, sub, onclick) => {
    const b = h('button', { class: 'ver-item', onclick }, h('span', {}, label), sub ? h('span', { class: 'ver-sub' }, sub) : null);
    rows.set(t, b);
    return b;
  };
  const WHY = { restore: 'Before a restore', sync: 'Before syncing' };
  list.append(row('now', 'Now', null, pickNow));
  let day = '';
  for (const v of r.list) {
    const d = dayName(v.t);
    if (d !== day) { list.append(h('div', { class: 'ver-day' }, d)); day = d; }
    list.append(row(v.t, timeFmt.format(v.t), WHY[v.why], () => pick(v.t)));
  }
  list.append(h('div', { class: 'ver-foot' }, r.list.length
    ? 'Versions get fewer as they age and are deleted after 90 days.'
    : 'No versions yet. One is kept every 10 minutes while you edit.'));

  const key = (e) => {
    if (e.target !== document.body && !el.contains(e.target)) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePage(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') return;
    e.stopPropagation(); // shortcuts would change the board behind this page
  };
  document.addEventListener('keydown', key, true);
  const side = (e) => { if (e.target.closest('#board-list [data-id], #new-board')) closePage(); };
  document.addEventListener('click', side, true);
  document.getElementById('main').append(el);
  const view = document.getElementById('view');
  if (view) view.setAttribute('inert', '');
  page = { el, key, off: [on('board:opened', closePage), on('board:locked', closePage), () => document.removeEventListener('click', side, true)] };
  el.focus();
  if (r.list.length) pick(r.list[0].t); else pickNow();
}

export function setup() {
  registerBoardMenu((meta) => [{ label: 'Version history', icon: 'history', onClick: () => openVersions(meta.id) }]);
  registerCommand({ id: 'board.versions', label: 'Version history', icon: 'history', run: () => openVersions() });
  on('board:opened', (b) => { window.cn.invoke('x:versions:opened', b.id).catch(() => {}); });
}
