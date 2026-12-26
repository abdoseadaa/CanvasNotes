// Runs inside the hidden export window (src/export.html), not the app.
// It asks main for the job, lays the board out and reports when it's ready:
//   pdf: a clean, light, print-friendly page in Tidy order
//   png: the real Space view, fitted around every card, at 2x
//   web: the pdf's layout as one HTML document, for the page behind a web link

import { stickerStill } from '../stickers.js';
import { siteStill } from './site.js';
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { itemText, mediaUrl, hostOf } from '../model.js';
import { renderSpace } from '../space.js';
import { sanitizedNodes, fmtDuration, videoThumb } from './export-common.js';
import { drawingSvgNode } from '../draw-dom.js';
import { elsOf, isInk } from '../draw-core.js';
import { cardsPrint } from '../cards.js';
import { calcTable, summaryTexts } from '../table-model.js';
import { dueNote } from '../due-core.js';
import { codeForPrint } from './code.js';
import { requestAsCode } from '../code-text.js';
import { mathForPrint, fitMath } from './math.js';
import { chartSvg } from '../chart-draw.js';
import { dbPrint, dbTable } from '../db-print.js';

let web = false; // drawing for a web link: recordings and videos can be played

const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const frames = async (n) => { for (let i = 0; i < n; i++) await raf(); };

async function waitFor(test, ms) {
  const end = Date.now() + ms;
  while (!test() && Date.now() < end) await sleep(16);
}

/** Wait until images (and video first frames) in root have loaded or failed. */
async function mediaSettled(root, ms = 8000) {
  const waits = [];
  root.querySelectorAll('img').forEach((img) => {
    if (img.complete) return;
    waits.push(new Promise((r) => { img.addEventListener('load', r, { once: true }); img.addEventListener('error', r, { once: true }); }));
  });
  root.querySelectorAll('video').forEach((v) => {
    if (v.readyState >= 2) return;
    v.preload = 'auto';
    waits.push(new Promise((r) => { v.addEventListener('loadeddata', r, { once: true }); v.addEventListener('error', r, { once: true }); }));
  });
  // PDF cards draw their page with pdf.js; wait until each one is drawn or failed.
  if (root.querySelector('.pdf-msg')) {
    waits.push(waitFor(() => [...root.querySelectorAll('.pdf-msg')].every((m) => m.hidden || m.classList.contains('err')), ms));
  }
  // Code colors and equations arrive a moment after their blocks.
  if (root.querySelector('[data-pending]')) waits.push(waitFor(() => !root.querySelector('[data-pending]'), ms));
  await Promise.race([Promise.all(waits), sleep(ms)]);
  if (document.fonts && document.fonts.ready) await Promise.race([document.fonts.ready, sleep(2000)]);
}

function cleanBoard(b) {
  const board = b && typeof b === 'object' ? b : {};
  board.items = Array.isArray(board.items) ? board.items.filter((i) => i && i.id && i.type) : [];
  return board;
}

// ---------- PNG: the Space view ----------

/** Use the same stylesheets as the app, so other features' styles apply too. */
async function loadAppStyles() {
  let hrefs = ['styles.css'];
  try {
    const html = await (await fetch('index.html')).text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const found = [...doc.querySelectorAll('link[rel="stylesheet"]')].map((l) => l.getAttribute('href')).filter((x) => x && !/^[a-z]+:/i.test(x));
    if (found.length) hrefs = found;
  } catch { /* the main styles are enough */ }
  await Promise.all(hrefs.map((href) => new Promise((r) => {
    const l = h('link', { rel: 'stylesheet', href });
    l.addEventListener('load', r, { once: true });
    l.addEventListener('error', r, { once: true });
    document.head.append(l);
  })));
}

/** Bounds of everything on the canvas, in world units (the view is at 0,0 and 100%). */
function worldBounds(world) {
  const wr = world.getBoundingClientRect();
  let x1 = Infinity; let y1 = Infinity; let x2 = -Infinity; let y2 = -Infinity;
  for (const el of world.children) {
    if (el.classList.contains('live-stroke')) continue;
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) continue;
    x1 = Math.min(x1, r.left - wr.left); y1 = Math.min(y1, r.top - wr.top);
    x2 = Math.max(x2, r.right - wr.left); y2 = Math.max(y2, r.bottom - wr.top);
  }
  if (!Number.isFinite(x1)) return { x1: 0, y1: 0, x2: 640, y2: 400 };
  return { x1, y1, x2, y2 };
}

async function renderPng(job) {
  document.documentElement.dataset.theme = job.theme === 'dark' ? 'dark' : 'light';
  document.body.classList.add('xp-png');
  await loadAppStyles();
  const board = cleanBoard(job.board);
  const host = h('div', { id: 'view', class: 'xp-view' });
  document.body.append(host);
  const ctx = { change: () => {} };

  // First pass at 100% to measure real heights.
  board.view = { x: 0, y: 0, z: 1 };
  let view = renderSpace(host, board, ctx);
  await mediaSettled(host);
  await frames(3);
  const b = worldBounds(host.querySelector('.world'));
  view.destroy();
  host.replaceChildren();

  const pad = 56;
  const bw = b.x2 - b.x1 + pad * 2;
  const bh = b.y2 - b.y1 + pad * 2;
  // 2x, unless the image would get too big to make.
  const scale = Math.max(0.25, Math.min(2, 12000 / bw, 12000 / bh, Math.sqrt(80e6 / (bw * bh))));
  const width = Math.ceil(bw * scale);
  const height = Math.ceil(bh * scale);
  // The page itself takes the image's size; the window may be smaller than that.
  host.style.width = `${width}px`;
  host.style.height = `${height}px`;
  await window.cn.invoke('x:export:size', { width, height });
  await waitFor(() => window.innerWidth >= Math.min(width, screen.availWidth) - 2, 1000);

  board.view = { x: -(b.x1 - pad) * scale, y: -(b.y1 - pad) * scale, z: scale };
  view = renderSpace(host, board, ctx);
  await mediaSettled(host);
  // Canvas pixels (PDF pages) come out blank in the capture, so show them as images.
  host.querySelectorAll('canvas').forEach((cv) => {
    try { cv.replaceWith(h('img', { class: cv.className, src: cv.toDataURL('image/png'), alt: '' })); } catch { /* keep the canvas */ }
  });
  await mediaSettled(host);
  await frames(4);
  await sleep(120);
  await window.cn.invoke('x:export:ready', { width, height, scale });
}

// ---------- PDF: print layout in Tidy order ----------

function textBlock(it) {
  const style = it.style || 'p';
  const tag = { h1: 'h2', h2: 'h3', quote: 'blockquote' }[style] || 'p';
  const el = h(tag, { class: `xp-text s-${style}`, dir: 'auto' });
  if (typeof it.html === 'string' && it.html.trim()) el.append(sanitizedNodes(it.html));
  else el.textContent = itemText(it);
  el.append(dueNote(it));
  return el;
}

function richOrPlain(it) {
  const el = h('div', { class: 'xp-rich', dir: 'auto' });
  if (typeof it.html === 'string' && it.html.trim()) el.append(sanitizedNodes(it.html));
  else el.textContent = itemText(it);
  el.append(dueNote(it));
  return el;
}

function svgNode(markup) {
  const doc = new DOMParser().parseFromString(markup, 'image/svg+xml');
  return document.importNode(doc.documentElement, true);
}

function videoBlock(it) {
  const thumb = videoThumb(it);
  const url = /^https?:\/\//i.test(it.url || '') ? it.url : null;
  const title = it.title || (url ? hostOf(url) : '') || 'Video';
  if (it.kind === 'link') {
    return h('div', { class: 'xp-card xp-link' }, icon('link', 15),
      h('div', { class: 'xp-link-t' }, h('div', { class: 'xp-strong' }, title), url ? h('a', { href: url }, url) : null));
  }
  if (web && it.file) return h('figure', { class: 'xp-img' }, h('video', { src: mediaUrl(it.file), controls: true, preload: 'metadata' }), it.title ? h('figcaption', {}, it.title) : null);
  const parts = [];
  if (thumb) {
    const img = h('img', { src: thumb, alt: '' });
    parts.push(h(url ? 'a' : 'div', { class: 'xp-thumb', href: url || null }, img, h('span', { class: 'xp-play' }, icon('play', 18))));
  }
  parts.push(h('div', { class: 'xp-vmeta' }, icon(it.kind === 'file' ? 'film' : 'circle-play', 15),
    h('div', { class: 'xp-link-t' }, h('div', { class: 'xp-strong' }, title),
      url ? h('a', { href: url }, url) : h('div', { class: 'xp-muted' }, 'Video file in CanvasNotes'))));
  return h('div', { class: 'xp-card xp-video' }, parts);
}

function itemBlock(it) {
  switch (it.type) {
    case 'text': return String(itemText(it)).trim() ? textBlock(it) : null;
    case 'sticky':
      return String(itemText(it)).trim() ? h('div', { class: `xp-sticky c-${it.color || 'yellow'}` }, richOrPlain(it)) : null;
    case 'checklist': {
      const rows = (it.rows || []).filter((r) => r && String(r.text || '').trim());
      if (!rows.length && !String(it.title || '').trim()) return null;
      return h('div', { class: 'xp-check' },
        it.title ? h('div', { class: 'xp-check-t', dir: 'auto' }, it.title) : null,
        rows.map((r) => h('div', { class: `xp-row${r.done ? ' done' : ''}`, dir: 'auto' },
          h('span', { class: 'xp-box' }, r.done ? icon('check', 11) : null), h('span', {}, r.text, dueNote(r)))));
    }
    case 'image':
      if (!it.file) return null;
      return h('figure', { class: 'xp-img' },
        h('img', { src: mediaUrl(it.file), alt: it.caption || '', style: it.iw ? { maxWidth: `${Math.max(120, it.iw)}px` } : null }),
        it.caption ? h('figcaption', {}, it.caption) : null);
    case 'sticker': {
      const el = stickerStill(it);
      return el && h('div', { class: 'xp-img', style: { width: `${Math.min(420, +it.w || 180)}px` } }, el);
    }
    case 'video': return videoBlock(it);
    case 'table': {
      const cols = it.cols || [];
      const rows = it.rows || [];
      if (!cols.length || !rows.length) return null;
      const calc = calcTable(it);
      const read = calc.text;
      const isNum = (r, c) => c.kind === 'number' || (calc.isFormula(r, c) && typeof calc.value(r, c) === 'number');
      const sums = summaryTexts(it);
      const foot = sums ? h('tfoot', { style: { display: 'table-row-group' } }, h('tr', {}, sums.map((s, i) => h('td', { class: isNum(rows[rows.length - 1], cols[i]) ? 'num' : null, dir: 'auto', style: { fontWeight: '600' } }, s)))) : null;
      return h('table', { class: 'xp-table' }, h('tbody', {}, rows.map((r, ri) => h('tr', {}, cols.map((c) => {
        const head = !!it.header && ri === 0;
        return h(head ? 'th' : 'td', { class: !head && isNum(r, c) ? 'num' : null, dir: 'auto' }, read(r, c));
      })))), foot);
    }
    case 'soundpin':
    case 'audio': {
      const d = fmtDuration(it.duration);
      if (web && it.file) return h('figure', { class: 'xp-img' }, h('figcaption', { class: 'xp-over', dir: 'auto' }, itemText(it)), h('audio', { src: mediaUrl(it.file), controls: true, preload: 'none' }));
      return h('div', { class: 'xp-card xp-audio' }, icon(it.type === 'soundpin' ? 'map-pin' : 'mic', 15),
        h('span', { class: 'xp-strong' }, itemText(it)), d ? h('span', { class: 'xp-muted' }, d) : null);
    }
    case 'drawref': return it.snap ? itemBlock(it.snap) : null;
    case 'drawing': {
      if (!elsOf(it).length) return null;
      const svg = drawingSvgNode(it, { live: false });
      const w = +svg.getAttribute('width');
      svg.removeAttribute('height');
      svg.setAttribute('width', '100%');
      return h('div', { class: 'xp-drawing', style: { maxWidth: `${Math.max(60, isInk(it) ? Math.round(+it.w) : Math.min(1000, w))}px` } }, svg);
    }
    case 'db':
    case 'dblist': {
      const p = dbPrint(it);
      return h('div', {}, h('div', { class: 'xp-strong', dir: 'auto' }, p.title),
        p.rows.length ? dbTable(p, { cls: 'xp-table', pictures: true }) : h('div', { class: 'xp-muted' }, 'No rows'),
        p.rows.map((r, i) => (r.note && String(r.note.text || '').trim() ? h('div', { class: 'xp-card', dir: 'auto', style: { display: 'block', padding: '8px 12px', whiteSpace: 'pre-wrap' } }, h('div', { class: 'xp-strong' }, p.body[i][0] || 'Untitled'), r.note.text) : null)));
    }
    case 'cards': return cardsPrint(it);
    case 'chart': return h('div', { class: 'xp-drawing' }, svgNode(chartSvg(it, { width: 660 })));
    case 'embed': return videoBlock({ kind: 'link', url: it.url, title: it.title });
    case 'site': return h('div', { class: 'xp-drawing' }, siteStill(it));
    case 'divider': return h('hr', { class: 'xp-hr' });
    case 'code': return codeForPrint(it);
    case 'request': return codeForPrint(requestAsCode(it));
    case 'math': return mathForPrint(it);
    default: {
      const t = itemText(it);
      return t.trim() ? h('p', { class: 'xp-text s-p', dir: 'auto' }, t) : null;
    }
  }
}

async function layOut(job) {
  document.documentElement.dataset.theme = 'light';
  document.body.classList.add('xp-pdf');
  const board = cleanBoard(job.board);
  const doc = h('article', { class: 'xp-doc' });
  const when = new Date(+board.updatedAt || Date.now());
  const title = String(board.title || 'Untitled').replace(/\s+/g, ' ').trim();
  // Skip the board's first heading when it just repeats the title.
  const first = board.items.find((it) => !(it.type === 'text' && !itemText(it).trim()));
  const skip = first && first.type === 'text' && first.style === 'h1'
    && itemText(first).replace(/\s+/g, ' ').trim().toLowerCase() === title.toLowerCase() ? first : null;
  doc.append(
    h('h1', { class: 'xp-title', dir: 'auto' }, title),
    h('div', { class: 'xp-date' }, when.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })));
  let list = null;
  for (const it of board.items) {
    if (it === skip) continue;
    let el = null;
    try { el = itemBlock(it); } catch (err) { console.error(err); }
    if (!el) continue;
    // Bullets in a row become one list.
    if (it.type === 'text' && it.style === 'bullet') {
      if (!list) { list = h('ul', { class: 'xp-ul' }); doc.append(list); }
      if (typeof it.html === 'string' && it.html.trim()) list.append(h('li', { dir: 'auto' }, sanitizedNodes(it.html)));
      else String(itemText(it)).split('\n').filter((l) => l.trim()).forEach((l) => list.append(h('li', { dir: 'auto' }, l)));
      continue;
    }
    list = null;
    doc.append(el);
  }
  document.body.append(doc);
  await mediaSettled(doc, 10000);
  fitMath(doc);
  await frames(2);
  return { doc, title };
}

async function renderPdf(job) {
  await layOut(job);
  await window.cn.invoke('x:export:ready', {});
}

// ---------- web: the same layout as one HTML document ----------

const asData = (blob) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(blob); });

/** The style rules something on the page uses, with the fonts in them that were loaded. */
async function usedStyles() {
  const matches = (sel) => { try { return !!document.querySelector(sel.replace(/::?(before|after|hover|focus|empty|marker|placeholder)\b/g, '')); } catch { return true; } };
  const fonts = new Set([...document.fonts].filter((f) => f.status === 'loaded').map((f) => [f.family.replace(/["']/g, ''), f.weight, f.style].join()));
  const out = [];
  for (const sheet of document.styleSheets) {
    for (const r of sheet.cssRules) {
      if (r instanceof CSSStyleRule) { if (matches(r.selectorText)) out.push(r.cssText); } else if (r instanceof CSSFontFaceRule) {
        const s = r.style;
        const get = (k, d) => s.getPropertyValue(k).replace(/["']/g, '').trim() || d;
        if (!fonts.has([get('font-family'), get('font-weight', 'normal'), get('font-style', 'normal')].join())) continue;
        const url = (s.getPropertyValue('src').match(/url\("?([^")]+\.woff2)"?\)/) || [])[1];
        if (!url) continue;
        const data = await asData(await (await fetch(new URL(url, sheet.href))).blob());
        out.push(`@font-face{font-family:${s.getPropertyValue('font-family')};font-weight:${get('font-weight', 'normal')};font-style:${get('font-style', 'normal')};src:url(${data.replace(/^data:[^;]*/, 'data:font/woff2')}) format("woff2")}`);
      }
    }
  }
  return out.join('\n');
}

const MEDIA = mediaUrl('');
async function renderWeb(job) {
  web = true;
  document.body.classList.add('xp-web');
  const { doc, title } = await layOut(job);
  doc.querySelectorAll('canvas').forEach((cv) => { try { cv.replaceWith(h('img', { class: cv.className, src: cv.toDataURL('image/webp', 0.9), alt: '' })); } catch { cv.remove(); } });
  for (const el of doc.querySelectorAll('[src]')) {
    const src = el.getAttribute('src');
    if (src.startsWith(MEDIA)) el.setAttribute('src', `f/${decodeURIComponent(src.slice(MEDIA.length))}`);
    else if (src.startsWith('blob:')) el.setAttribute('src', await asData(await (await fetch(src)).blob()));
    else if (!/^(data:image\/|https:\/\/i\.(ytimg|vimeocdn)\.com\/)/.test(src)) el.removeAttribute('src');
    if (el.tagName === 'IMG') { el.setAttribute('loading', 'lazy'); el.setAttribute('referrerpolicy', 'no-referrer'); }
  }
  for (const a of doc.querySelectorAll('a')) {
    if (!/^(https?:|mailto:)/i.test(a.getAttribute('href') || '')) a.removeAttribute('href');
    else { a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener noreferrer nofollow'); }
  }
  const page = document.implementation.createHTMLDocument(title);
  page.documentElement.dataset.theme = 'light';
  page.head.prepend(Object.assign(page.createElement('meta'), { httpEquiv: 'Content-Type', content: 'text/html; charset=utf-8' }), Object.assign(page.createElement('meta'), { name: 'viewport', content: 'width=device-width, initial-scale=1' }));
  page.head.append(Object.assign(page.createElement('style'), { textContent: await usedStyles() }));
  page.body.className = document.body.className;
  page.body.append(page.importNode(doc, true));
  await window.cn.invoke('x:export:ready', { html: `<!DOCTYPE html>\n${page.documentElement.outerHTML}` });
}

// ---------- start ----------

(async () => {
  try {
    const job = await window.cn.invoke('x:export:job');
    if (!job) throw new Error('No export job');
    if (job.kind === 'png') await renderPng(job);
    else if (job.kind === 'web') await renderWeb(job);
    else await renderPdf(job);
  } catch (err) {
    console.error(err);
    window.cn.invoke('x:export:fail', String(err && err.message ? err.message : err));
  }
})();
