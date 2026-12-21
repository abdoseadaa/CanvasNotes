// Media features: link cards, PDFs, screen snips and image tools.
// This module wires them into the app: paste and drop, the "/" menu and Space
// toolbar entries, and commands. The cards themselves are in links.js,
// pdf.js and images.js (widgets.js renders them).

import { api, registerCommand, registerInsert, on } from '../api.js';
import { newItem, parseVideo } from '../model.js';
import { pickFiles, promptLink, toast } from '../ui.js';
import { importFile } from '../media.js';
import { newLink } from './links.js';
import { isPdf } from './pdf.js';
import { snipScreen, snipItem } from './snip.js';
import { closeLightbox } from './images.js';

const isTextField = (el) => !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable);

/** A web page link (not a video) from pasted or dropped text, or null. */
function webLink(text) {
  const v = parseVideo(String(text || '').trim());
  return v && v.kind === 'link' ? v.url : null;
}

/** Middle of the board area, in client pixels. */
function viewCenter() {
  const el = document.getElementById('view');
  const r = el ? el.getBoundingClientRect() : { left: 0, top: 0, width: innerWidth, height: innerHeight };
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

async function filesToItems(files) {
  const items = [];
  for (const f of files) {
    try {
      const it = await importFile(f);
      if (it) items.push(it);
    } catch (err) {
      console.error(err);
      toast(`Couldn't add ${f.name}.`);
    }
  }
  return items;
}

async function askLink(rect, side) {
  const url = await promptLink(rect, side, {
    title: 'Paste a web link',
    placeholder: 'https://…',
    button: 'Add',
    hint: 'Shows the page\'s title, description and preview image. Video links become a player.',
  });
  const v = url && parseVideo(url);
  if (!v) return null;
  return [v.kind === 'link' ? newLink(v.url) : newItem('video', v)];
}

// ---------- paste and drop ----------

// Runs before the app's own paste handler (capture phase) and only takes over
// for PDFs and plain web links; everything else falls through.
function onPaste(e) {
  if (e.defaultPrevented || !api.board()) return;
  const ae = document.activeElement;
  if (ae && (ae.id === 'board-title' || (ae.closest && ae.closest('.popover, .modal, .palette, .lb')))) return;
  if (document.querySelector('.lb')) return;
  const dt = e.clipboardData;
  if (!dt) return;
  const files = [...dt.files];
  if (files.some(isPdf)) {
    e.preventDefault();
    filesToItems(files).then((items) => { if (items.length) api.insertItems(items); });
    return;
  }
  if (files.length) return;
  const url = webLink(dt.getData('text/plain'));
  if (!url) return;
  if (api.mode() === 'tidy') {
    // Only on an empty line, like video links; elsewhere it's just text.
    const line = ae && ae.closest && ae.closest('.b-text');
    if (!line || String(ae.value ?? ae.textContent ?? '').trim()) return;
  } else if (isTextField(ae)) {
    return;
  }
  e.preventDefault();
  api.insertItems([newLink(url)]);
}

function onDrop(e) {
  if (e.defaultPrevented || !api.board() || !e.dataTransfer) return;
  if (e.dataTransfer.files && e.dataTransfer.files.length) return; // the app imports files (PDFs too)
  if (isTextField(e.target)) return;
  const raw = (e.dataTransfer.getData('text/uri-list') || '').split(/\r?\n/).find((l) => l && !l.startsWith('#'))
    || e.dataTransfer.getData('text/plain');
  const url = webLink(raw);
  if (!url) return;
  e.preventDefault();
  api.insertItems([newLink(url)], { x: e.clientX, y: e.clientY });
}

// ---------- setup ----------

export function setup() {
  document.addEventListener('paste', onPaste, true);
  const view = document.getElementById('view');
  if (view) view.addEventListener('drop', onDrop, true);

  registerInsert({
    id: 'link', label: 'Web link', icon: 'link', kw: 'url website bookmark page preview card',
    run: ({ rect, mode }) => askLink(rect, mode === 'space' ? 'right' : 'below'),
  });
  registerInsert({
    id: 'pdf', label: 'PDF', icon: 'file-text', kw: 'pdf document file attach',
    run: async () => filesToItems(await pickFiles('application/pdf,.pdf', true)),
  });
  registerInsert({
    id: 'snip', label: 'Screen snip', icon: 'scissors', kw: 'screenshot capture screen snip clip',
    run: async () => { const it = await snipScreen(); return it ? [it] : null; },
  });

  const topRect = () => {
    const c = viewCenter();
    return { left: c.x - 170, right: c.x + 170, top: c.y - 160, bottom: c.y - 120 };
  };
  registerCommand({
    id: 'media.snip', label: 'Snip the screen', icon: 'scissors', keys: 'Ctrl+Alt+S',
    run: async () => { const it = await snipScreen(); if (it) api.insertItems([it], viewCenter()); },
  });
  registerCommand({
    id: 'media.link', label: 'Add a web link', icon: 'link',
    run: async () => { const items = await askLink(topRect(), 'below'); if (items) api.insertItems(items, viewCenter()); },
  });
  registerCommand({
    id: 'media.pdf', label: 'Add a PDF', icon: 'file-text',
    run: async () => { const items = await filesToItems(await pickFiles('application/pdf,.pdf', true)); if (items.length) api.insertItems(items, viewCenter()); },
  });

  // A snip taken with the global hotkey lands on the open board.
  window.cn.on('x:snip:done', (r) => {
    if (r && r.error) { toast(r.error); return; }
    const it = snipItem(r);
    if (it && api.board()) api.insertItems([it], viewCenter());
  });

  // The viewer shows the open board's images; close it when that changes.
  on('board:opened', () => closeLightbox());
}
