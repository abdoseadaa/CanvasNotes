// PDF cards: the file is saved to the media folder and the card shows one page
// at a time with pdf.js (served from /vendor/, see main.js).
//
// A pdf item: { type: 'pdf', file, name, page (1-based), pages, ar (page height / width) }

import { h, iconBtn, clamp } from '../dom.js';
import { icon } from '../icons.js';
import { newItem, mediaUrl } from '../model.js';
import { toast } from '../ui.js';

const abs = (p) => new URL(p, location.href).href;

let libP = null;
function pdfjs() {
  if (!libP) {
    libP = import('/vendor/pdf.mjs').then((m) => {
      m.GlobalWorkerOptions.workerSrc = abs('/vendor/pdf.worker.mjs');
      return m;
    });
    libP.catch(() => { libP = null; });
  }
  return libP;
}

// Open documents, most recently used last.
const docs = new Map();
const MAX_DOCS = 8;

function loadDoc(file) {
  if (docs.has(file)) {
    const p = docs.get(file);
    docs.delete(file);
    docs.set(file, p);
    return p;
  }
  const p = (async () => {
    const lib = await pdfjs();
    const res = await fetch(mediaUrl(file));
    if (!res.ok) throw Object.assign(new Error('File not found'), { missing: true });
    const data = new Uint8Array(await res.arrayBuffer());
    return lib.getDocument({
      data,
      isEvalSupported: false,
      enableXfa: false,
      useWorkerFetch: false,
      standardFontDataUrl: abs('/vendor/pdfjs-fonts/'),
      cMapUrl: abs('/vendor/pdfjs-cmaps/'),
      cMapPacked: true,
      wasmUrl: abs('/vendor/pdfjs-wasm/'),
      iccUrl: abs('/vendor/pdfjs-iccs/'),
    }).promise;
  })();
  p.catch(() => { if (docs.get(file) === p) docs.delete(file); });
  docs.set(file, p);
  while (docs.size > MAX_DOCS) {
    const [k, old] = docs.entries().next().value;
    docs.delete(k);
    old.then((d) => d.destroy()).catch(() => {});
  }
  return p;
}

export const isPdf = (f) => !!f && (f.type === 'application/pdf' || /\.pdf$/i.test(f.name || ''));

/** Saves a PDF file into the library and returns a new pdf item. */
export async function importPdf(file) {
  const buf = await file.arrayBuffer();
  const name = await window.cn.saveMedia(new Uint8Array(buf), 'pdf');
  return newItem('pdf', { file: name, name: file.name || 'Document.pdf', page: 1 });
}

export function openPdf(it) {
  window.cn.invoke('x:media:open', it.file).then((err) => {
    if (err) toast(`Couldn't open the PDF. ${err}`);
  }, () => toast('Couldn\'t open the PDF.'));
}

export function pdfWidget(it, c) {
  const box = h('div', { class: 'card pdfc' });
  const pageLbl = h('span', { class: 'pdf-pages' });
  const prev = iconBtn('chevron-left', 'Previous page', () => go(-1));
  const next = iconBtn('chevron-right', 'Next page', () => go(1));
  const head = h('div', { class: 'pdf-head' },
    h('span', { class: 'pdf-ic' }, icon('file-text', 15)),
    h('span', { class: 'pdf-name', title: it.name || 'PDF' }, it.name || 'PDF'),
    pageLbl, prev, next,
    iconBtn('external-link', 'Open in your PDF viewer', () => openPdf(it)));
  const sheet = h('div', { class: 'pdf-sheet', title: 'Double-click to open' });
  sheet.style.aspectRatio = `1 / ${it.ar || 1.4142}`;
  let canvas = h('canvas', { class: 'pdf-canvas' });
  const msg = h('div', { class: 'pdf-msg' }, 'Loading…');
  sheet.append(canvas, msg);
  box.append(head, sheet);
  sheet.addEventListener('dblclick', () => openPdf(it));

  let token = 0;
  let task = null;
  let drawnW = 0;
  let pages = it.pages || 0;

  function label() {
    const p = clamp(it.page || 1, 1, Math.max(1, pages));
    pageLbl.textContent = pages ? `${p} / ${pages}` : '';
    prev.disabled = !pages || p <= 1;
    next.disabled = !pages || p >= pages;
  }

  function go(d) {
    if (!pages) return;
    const p = clamp((it.page || 1) + d, 1, pages);
    if (p === (it.page || 1)) return;
    // The page you're on is remembered with the board, but isn't an undo step.
    it.page = p;
    label();
    render();
  }

  async function render() {
    const my = ++token;
    try {
      const doc = await loadDoc(it.file);
      if (my !== token) return;
      pages = doc.numPages;
      if (it.pages !== pages) it.pages = pages;
      const p = clamp(it.page || 1, 1, pages);
      label();
      const page = await doc.getPage(p);
      if (my !== token) return;
      const vp1 = page.getViewport({ scale: 1 });
      const ar = Math.round((vp1.height / vp1.width) * 10000) / 10000;
      sheet.style.aspectRatio = `${vp1.width} / ${vp1.height}`;
      if (p === 1 && it.ar !== ar) it.ar = ar;
      const cssW = sheet.clientWidth || it.w || 400;
      // Render sharp for the screen, including Space zoom (up to 2x).
      const zoom = box.offsetWidth ? clamp(box.getBoundingClientRect().width / box.offsetWidth, 1, 2) : 1;
      let scale = (cssW * (window.devicePixelRatio || 1) * zoom) / vp1.width;
      const maxPx = 10e6;
      if (vp1.width * vp1.height * scale * scale > maxPx) scale = Math.sqrt(maxPx / (vp1.width * vp1.height));
      const vp = page.getViewport({ scale });
      const cv = h('canvas', { class: 'pdf-canvas' });
      cv.width = Math.max(1, Math.floor(vp.width));
      cv.height = Math.max(1, Math.floor(vp.height));
      if (task) task.cancel();
      task = page.render({ canvasContext: cv.getContext('2d'), viewport: vp });
      await task.promise;
      task = null;
      if (my !== token) return;
      canvas.replaceWith(cv);
      canvas = cv;
      msg.hidden = true;
      drawnW = cssW;
      // The card may have been resized while this page was drawing.
      if (sheet.isConnected && sheet.clientWidth && Math.abs(sheet.clientWidth - drawnW) >= 48) { clearTimeout(rt); rt = setTimeout(render, 180); }
    } catch (err) {
      if (err && err.name === 'RenderingCancelledException') return;
      if (my !== token) return;
      console.error('PDF render failed', err);
      msg.hidden = false;
      msg.replaceChildren(icon('file-x', 18), h('span', {}, err && err.missing ? 'PDF file not found' : 'This PDF couldn\'t be shown'));
      msg.classList.add('err');
    }
  }

  // Draw again when the card gets noticeably wider or narrower.
  let rt = null;
  const ro = new ResizeObserver(() => {
    const w = sheet.clientWidth;
    if (!w || !drawnW || Math.abs(w - drawnW) < 48) return;
    clearTimeout(rt);
    rt = setTimeout(render, 180);
  });
  ro.observe(sheet);

  label();
  setTimeout(render, 0);
  box.cnDestroy = () => { ro.disconnect(); clearTimeout(rt); token++; if (task) task.cancel(); };
  return box;
}
