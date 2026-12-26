// Link cards: a web link shown with the site's icon, title, description and
// preview image. The main process fetches the page (main/features/linkpreview.js)
// and saves the image into the media folder, so cards work offline.
//
// A link item: { type: 'link', url, title, desc, site, icon (data: URL), file
// (preview image), iw, ih, layout: 'large' | 'compact' (unset = automatic), fetched }
// Older `video` items of kind 'link' render here too and become link items once
// their preview arrives.

import { h, iconBtn } from '../dom.js';
import { icon } from '../icons.js';
import { newItem, hostOf, mediaUrl } from '../model.js';
import { api } from '../api.js';
import { toast } from '../ui.js';
import { othersWrite } from '../shared-boards.js';

const inflight = new Map(); // url -> Promise<preview | null>
const failed = new Set(); // urls that failed this session (no automatic retry)
const added = new Set(); // ids of links added here since the app started

function fetchPreview(url) {
  if (!inflight.has(url)) {
    const p = window.cn.invoke('x:link:preview', url).catch(() => null);
    inflight.set(url, p);
    p.then(() => setTimeout(() => inflight.delete(url), 2000));
  }
  return inflight.get(url);
}

export function newLink(url) {
  const it = newItem('link', { url });
  added.add(it.id);
  return it;
}

const shortUrl = (u) => String(u || '').replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');

const layoutOf = (it) => (it.layout === 'compact' || it.layout === 'large' ? it.layout : it.file ? 'large' : 'compact');

function applyPreview(it, info) {
  if (it.type === 'video') {
    it.type = 'link';
    delete it.kind;
    delete it.vid;
    delete it.start;
    delete it.thumb;
  }
  it.title = info.title || it.title || '';
  it.desc = info.desc || '';
  it.site = info.site || '';
  if (info.icon) it.icon = info.icon; else delete it.icon;
  if (info.file) { it.file = info.file; it.iw = info.iw || 0; it.ih = info.ih || 0; } else { delete it.file; delete it.iw; delete it.ih; }
  it.fetched = Date.now();
}

export function linkWidget(it, c) {
  const box = h('div', { class: 'card lcard' });
  const open = () => { if (it.url) window.cn.openExternal(it.url); };
  // On a board others can write on, looking at a card must not tell its site that someone did.
  const quiet = () => othersWrite(api.openId()) && !added.has(it.id);

  function load(force) {
    if (!it.url || (!force && (it.fetched || failed.has(it.url) || quiet() || document.body.classList.contains('xp')))) return;
    paint(true);
    fetchPreview(it.url).then((info) => {
      const board = api.board();
      if (!info) {
        failed.add(it.url);
        if (force) toast('Couldn\'t load a preview for that link.');
        if (box.isConnected) paint(false);
        return;
      }
      failed.delete(it.url);
      // The card may have been undone or deleted while we waited.
      if (!board || !board.items.includes(it)) return;
      applyPreview(it, info);
      if (box.isConnected) paint(false);
      c.change();
    });
  }

  function paint(loading) {
    const large = layoutOf(it) === 'large';
    box.className = `card lcard ${large ? 'l-large' : 'l-compact'}${loading ? ' loading' : ''}${it.file ? ' has-img' : ''}`;
    const host = hostOf(it.url) || it.url || '';
    const blankFav = () => h('span', { class: 'l-fav blank' }, icon('globe', 12));
    let fav = blankFav();
    if (it.icon && /^data:image\//.test(it.icon)) {
      fav = h('img', { class: 'l-fav', src: it.icon, alt: '', draggable: 'false' });
      fav.addEventListener('error', () => fav.replaceWith(blankFav()));
    }
    const siteName = it.site && it.site.toLowerCase().replace(/^www\./, '') !== host.toLowerCase() ? it.site : '';
    const site = h('div', { class: 'l-site' }, fav, h('span', { class: 'l-host' }, siteName ? `${siteName} · ${host}` : host));
    const title = h('a', { class: 'l-title', href: it.url, draggable: 'false', title: it.url }, it.title || shortUrl(it.url));
    const desc = it.desc
      ? h('div', { class: 'l-desc' }, it.desc)
      : loading ? h('div', { class: 'l-desc l-wait' }, 'Loading preview…')
        : !it.fetched && quiet() ? h('button', { class: 'l-desc', onclick: (e) => { e.stopPropagation(); load(true); } }, 'Load preview') : null;

    let pic = null;
    if (it.file) {
      const img = h('img', { src: mediaUrl(it.file), alt: '', draggable: 'false' });
      img.addEventListener('load', () => { if (!it.iw && img.naturalWidth) { it.iw = img.naturalWidth; it.ih = img.naturalHeight; } });
      img.addEventListener('error', () => { if (pic) pic.remove(); box.classList.remove('has-img'); });
      pic = h('div', { class: 'l-img' }, img);
    }
    const tools = h('div', { class: 'l-tools' },
      iconBtn(large ? 'layout-list' : 'layout-panel-top', large ? 'Compact card' : 'Large card', () => {
        it.layout = large ? 'compact' : 'large';
        paint(false);
        c.change();
      }),
      iconBtn('refresh-cw', 'Refresh preview', () => load(true)),
      iconBtn('copy', 'Copy link', () => {
        navigator.clipboard.writeText(it.url).then(() => toast('Link copied', 1600), () => toast('Couldn\'t copy the link.'));
      }),
      iconBtn('external-link', 'Open in browser', open));
    const body = h('div', { class: 'l-body' }, title, desc, site);
    if (large) box.replaceChildren(pic || '', body, tools);
    else box.replaceChildren(body, pic || '', tools);
  }

  // Tidy: a click anywhere opens the link. Space: a click selects or moves
  // the card, so the title or a double-click opens it.
  let down = null;
  box.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
  box.addEventListener('click', (e) => {
    const a = e.target.closest('a');
    if (a) e.preventDefault();
    if (e.target.closest('.l-tools')) return;
    const moved = down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4;
    if (moved) return;
    if (c.mode === 'tidy' || a) open();
  });
  box.addEventListener('auxclick', (e) => {
    if (e.button !== 1) return;
    e.preventDefault();
    open();
  });
  if (c.mode !== 'tidy') box.addEventListener('dblclick', (e) => { if (!e.target.closest('.l-tools')) open(); });

  paint(false);
  load(false);
  return box;
}
