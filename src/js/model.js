// Data model shared by both views.
//
// A board holds one ordered list of items. Tidy shows them top to bottom in
// that order; Space shows the same items at their x/y positions. Every item
// therefore always has an order (its index) and a position.

import { newTable, tableText, tableHeight } from './table-model.js';
import { newDeck, cardsText, cardsHeight } from './cards-model.js';
import { newDb, newDbList, dbText, dbHeight } from './db-model.js';
import { cardHeight, drawingText, CARD_H } from './draw-core.js';
import { newRequest, requestText } from './request-core.js';
import { replaceTags } from './html-text.js';

export const uid = () => crypto.randomUUID();

export const STICKY_COLORS = ['yellow', 'pink', 'blue', 'green', 'purple'];
export const PEN_COLORS = ['ink', 'red', 'blue', 'green', 'orange'];
export const PEN_SIZES = [2, 4, 8];

/** The pen used by both the Space draw tool and Tidy drawing pads. */
export const pen = { color: 'ink', size: 4, tool: 'pen' }; // tool: 'pen' | 'highlighter' | 'eraser'
export const penVar = (c) => `var(--pen-${PEN_COLORS.includes(c) ? c : 'ink'})`;

export const DEFAULT_W = {
  text: 300, sticky: 220, checklist: 260, image: 360, video: 400, audio: 320, drawing: 640, divider: 320, link: 360, pdf: 400,
  shape: 160, frame: 480, arrow: 120, soundpin: 44,
};
DEFAULT_W.table = 480;
DEFAULT_W.cards = 420;
DEFAULT_W.code = 480;
DEFAULT_W.sticker = 180;
DEFAULT_W.math = 340;
DEFAULT_W.drawref = 640;
DEFAULT_W.request = 560;
Object.assign(DEFAULT_W, { chart: 560, embed: 560, site: 640, db: 760, dblist: 760 });

export function newItem(type, props = {}) {
  const base = { id: uid(), type, x: 0, y: 0, w: DEFAULT_W[type] || 300, createdAt: Date.now() };
  switch (type) {
    case 'text': Object.assign(base, { text: '', style: 'p' }); break;
    case 'sticky': Object.assign(base, { text: '', color: 'yellow' }); break;
    case 'checklist': Object.assign(base, { title: '', rows: [{ id: uid(), text: '', done: false }] }); break;
    case 'drawing': Object.assign(base, { els: [], height: CARD_H }); break; // draw-core.js. Ink from the Space pen has vw, vh and strokes instead.
    case 'drawref': Object.assign(base, { board: '', item: '', height: CARD_H }); break; // shows a drawing from this or another board
    // Shapes and frames keep the height you give them in `height` (`h` is measured).
    case 'shape': Object.assign(base, { kind: 'rounded', text: '', height: 100, fill: 'white', stroke: 'ink' }); break;
    case 'frame': Object.assign(base, { title: '', height: 320 }); break;
    case 'arrow': Object.assign(base, { from: { x: 0, y: 0 }, to: { x: 120, y: 0 }, text: '', style: { line: 'curved', dash: 'solid', head: 'end', color: 'ink' } }); break;
    case 'table': Object.assign(base, newTable()); break;
    case 'cards': Object.assign(base, newDeck()); break;
    case 'db': Object.assign(base, newDb()); break;
    case 'dblist': Object.assign(base, newDbList()); break; // rows from databases on all boards
    // Code: lang is a highlight.js name, or '' to detect it. Optional: nums (line numbers), full (long code opened).
    case 'code': Object.assign(base, { text: '', lang: '', wrap: false, name: '' }); break;
    case 'math': Object.assign(base, { tex: '' }); break; // LaTeX
    // A sound on the canvas (features/sound-pins.js). play: 'zoom' | 'hover' | 'click'.
    case 'soundpin': Object.assign(base, { file: '', duration: 0, label: '', play: 'zoom', color: 'blue' }); break;
    case 'chart': Object.assign(base, { table: null, kind: 'bar', labelCol: null, ys: [], group: null, agg: 'none', height: 320 }); break;
    case 'embed': Object.assign(base, { url: '', height: 420 }); break;
    case 'request': Object.assign(base, newRequest()); break; // request-core.js
    case 'site': Object.assign(base, { file: null, entry: 'index.html', title: '', text: '', height: 440 }); break;
    // kind: 'still' | 'anim' | 'video' (stickers.js). poster: { file }, a still of a video.
    case 'sticker': Object.assign(base, { file: '', kind: 'still', iw: 512, ih: 512, shape: 'original', name: '' }); break;
    default: break;
  }
  return Object.assign(base, props);
}

export function newBoard(title = 'Untitled') {
  const now = Date.now();
  return { id: uid(), title, mode: 'tidy', createdAt: now, updatedAt: now, items: [] };
}

/** Rough height of an item on the canvas, for placing new things below it. */
export function estimateH(it) {
  // Others may write on a shared board, so an item can hold anything.
  try { const n = roughH(it); return Number.isFinite(n) ? n : 40; } catch { return 40; }
}

function roughH(it) {
  if (it.h) return it.h;
  const lines = (text, width, charW) => String(text || '').split('\n')
    .reduce((n, p) => n + Math.max(1, Math.ceil((p.length * charW) / Math.max(40, width))), 0);
  switch (it.type) {
    case 'text': {
      const big = it.style === 'h1' ? [17, 38, 20] : it.style === 'h2' ? [12, 28, 14] : [8, 24, 0];
      return big[2] + lines(it.text, it.w, big[0]) * big[1] + 6;
    }
    case 'sticky': return Math.max(96, 34 + lines(it.text, it.w - 28, 7.6) * 23);
    case 'checklist': return 70 + (it.rows || []).reduce((n, r) => n + lines(r.text, it.w - 50, 7.6) * 23 + 5, 0);
    case 'sticker': return it.shape === 'square' || it.shape === 'circle' || !it.iw ? it.w : (it.w * it.ih) / it.iw;
    case 'image': {
      const g = imageGeom(it);
      return (g.ew ? (it.w * g.eh) / g.ew : 240) + (it.caption ? 30 : 0);
    }
    case 'link': return it.layout === 'compact' || !it.file ? 82 : (it.w * 10) / 19 + 104;
    case 'pdf': return 46 + it.w * (it.ar || 1.414);
    case 'video': return (it.w * 9) / 16 + 44;
    case 'audio': return 84;
    case 'soundpin': return it.label ? 66 : 44;
    case 'drawing': return cardHeight(it);
    case 'drawref': return it.height || CARD_H;
    case 'shape': case 'frame': return it.height || 100;
    case 'chart': return it.height || 320;
    case 'embed': return it.height || 420;
    case 'request': return 120 + (it.bodyKind && it.bodyKind !== 'none' ? 70 + Math.min(30, String(it.body || '').split('\n').length) * 20 : 0);
    case 'site': return it.height || 440;
    case 'table': return tableHeight(it);
    case 'cards': return cardsHeight(it);
    case 'db': case 'dblist': return dbHeight(it);
    case 'code': {
      const n = it.wrap ? lines(it.text, it.w - 30, 7.6) : String(it.text || '').split('\n').length;
      return 58 + (it.full ? n : Math.min(n, 30)) * 20;
    }
    case 'math': return 58 + (String(it.tex || '').split('\\\\').length - 1) * 28;
    default: return 40;
  }
}

/**
 * Where to put an item added from Tidy so it lands under everything in Space.
 * `auto` marks it as placed for you: Space may nudge it down once it knows
 * real heights, until you move it yourself.
 */
export function placeBelow(board) {
  if (!board.items.length) return { x: 80, y: 60, auto: true };
  let maxY = 0;
  let minX = Infinity;
  for (const it of board.items) {
    maxY = Math.max(maxY, (it.y || 0) + estimateH(it));
    minX = Math.min(minX, it.x || 0);
  }
  return { x: Number.isFinite(minX) ? Math.round(minX) : 80, y: Math.round(maxY + 24), auto: true };
}

// ---------- images ----------

/**
 * Shown size of an image after its non-destructive edits. `crop` is in the
 * image's natural pixels; `rotate` is 0, 90, 180 or 270 (clockwise).
 * ew/eh: width and height as shown.
 */
export function imageGeom(it) {
  const iw = it.iw || 0;
  const ih = it.ih || 0;
  const cr = it.crop;
  const ok = cr && iw && ih && cr.w > 0 && cr.h > 0 && cr.x >= 0 && cr.y >= 0 && cr.x + cr.w <= iw + 0.5 && cr.y + cr.h <= ih + 0.5;
  const c = ok ? cr : { x: 0, y: 0, w: iw, h: ih };
  const rot = ((Math.round((it.rotate || 0) / 90) * 90) % 360 + 360) % 360;
  const side = rot === 90 || rot === 270;
  return { iw, ih, c, cropped: !!ok, rot, ew: side ? c.h : c.w, eh: side ? c.w : c.h };
}

// ---------- text of any item (search, export, previews) ----------

/**
 * Plain text of a text field. Rich text keeps `text` in sync with `html`
 * (see rich.js), so `text` wins; html is only read if text is missing.
 */
export function plainOf(o) {
  if (!o) return '';
  if (typeof o.text === 'string') return o.text;
  if (typeof o.html === 'string') {
    return replaceTags(o.html.replace(/<br\s*\/?>/gi, '\n'), () => '')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
  }
  return '';
}

/**
 * Plain text of an item, for search, export and previews.
 * Text, sticky and checklist rows may also have `html` (rich text); their
 * `text` is always its plain-text version. An item that isn't put together
 * right has none.
 */
export function itemText(it) {
  try { return textOf(it); } catch { return ''; }
}

function textOf(it) {
  if (!it) return '';
  switch (it.type) {
    case 'text':
    case 'sticky':
      return plainOf(it);
    case 'checklist':
      return [it.title || '', ...(it.rows || []).map(plainOf)].filter(Boolean).join('\n');
    case 'video':
      return [it.title || '', it.url || ''].filter(Boolean).join('\n');
    case 'audio':
      return String(it.name || 'Voice note');
    case 'sticker':
      return String(it.name || '');
    case 'soundpin':
      return String(it.label || 'Sound pin');
    case 'image':
      return String(it.caption || '');
    case 'link':
      return [it.title || '', it.desc || '', it.url || ''].filter(Boolean).join('\n');
    case 'pdf':
      return String(it.name || 'PDF');
    case 'table':
      return tableText(it);
    case 'cards':
      return cardsText(it);
    case 'db': case 'dblist':
      return dbText(it);
    case 'code':
      return [it.name || '', it.text || ''].filter(Boolean).join('\n');
    case 'math':
      return String(it.tex || '');
    case 'drawing':
      return drawingText(it);
    case 'chart':
      return String(it.title || 'Chart');
    case 'site':
      return [it.title || '', it.text || ''].filter(Boolean).join('\n');
    case 'embed':
      return [it.title || '', it.url || ''].filter(Boolean).join('\n');
    case 'request':
      return requestText(it);
    default:
      return String(it.text || it.title || '');
  }
}

/** #tags in an item's text, lower-cased, without the '#'. */
export function itemTags(it) {
  const out = new Set();
  if (it && (it.type === 'code' || it.type === 'math' || it.type === 'site' || it.type === 'request')) return []; // #include and #fff aren't tags
  const re = /(^|[\s(])#([\p{L}\p{N}_-]{1,40})/gu;
  let m;
  const text = itemText(it);
  while ((m = re.exec(text))) out.add(m[2].toLowerCase());
  return [...out];
}

// ---------- video links ----------

function parseStart(t) {
  if (!t) return 0;
  if (/^\d+$/.test(t)) return +t;
  const m = t.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  return m ? (+(m[1] || 0)) * 3600 + (+(m[2] || 0)) * 60 + (+(m[3] || 0)) : 0;
}

/**
 * Turns a pasted link into video data:
 * { kind: 'youtube' | 'vimeo' | 'remote' | 'link', url, vid?, start? } or null.
 */
export function parseVideo(raw) {
  let s = String(raw || '').trim();
  if (!s || /\s/.test(s)) return null;
  if (!/^https?:\/\//i.test(s)) {
    if (/^(www\.|m\.)?(youtube\.com|youtu\.be|vimeo\.com)\//i.test(s)) s = `https://${s}`;
    else return null;
  }
  let u;
  try { u = new URL(s); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.replace(/^(www\.|m\.|music\.)/, '');
  let id = null;
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (u.pathname === '/watch') id = u.searchParams.get('v');
    else {
      const m = u.pathname.match(/^\/(shorts|embed|live|v)\/([\w-]{6,})/);
      if (m) id = m[2];
    }
  }
  if (id && /^[\w-]{6,20}$/.test(id)) {
    return { kind: 'youtube', vid: id, url: u.href, start: parseStart(u.searchParams.get('t') || u.searchParams.get('start')) };
  }
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const m = u.pathname.match(/\/(?:video\/)?(\d{5,})/);
    if (m) return { kind: 'vimeo', vid: m[1], url: u.href };
  }
  if (/\.(mp4|webm|mov|m4v|ogv)$/i.test(u.pathname)) return { kind: 'remote', url: u.href };
  return { kind: 'link', url: u.href };
}

export function embedUrl(it) {
  if (it.kind === 'youtube') return `https://www.youtube-nocookie.com/embed/${it.vid}?autoplay=1&rel=0${it.start ? `&start=${it.start}` : ''}`;
  if (it.kind === 'vimeo') return `https://player.vimeo.com/video/${it.vid}?autoplay=1`;
  return null;
}

export function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

export const mediaUrl = (file) => `app://canvasnotes/media/${encodeURIComponent(file || '')}`;

// ---------- drawing ----------

/** Smooth SVG path through the points of a stroke. */
export function strokePath(pts) {
  if (!pts.length) return '';
  if (pts.length === 1) { const [x, y] = pts[0]; return `M${x} ${y} L${x + 0.1} ${y + 0.1}`; }
  let d = `M${pts[0][0]} ${pts[0][1]}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2;
    const my = (pts[i][1] + pts[i + 1][1]) / 2;
    d += ` Q${pts[i][0]} ${pts[i][1]} ${mx.toFixed(1)} ${my.toFixed(1)}`;
  }
  const l = pts[pts.length - 1];
  d += ` L${l[0]} ${l[1]}`;
  return d;
}

// ---------- first run ----------

export function welcomeBoard() {
  const b = newBoard('Welcome');
  b.welcome = true; // not synced while it's untouched
  b.items = [
    newItem('text', { text: 'Welcome to CanvasNotes', style: 'h1', x: 80, y: 60, w: 460 }),
    newItem('text', {
      text: 'Every board has two views. Tidy (where you are now) keeps everything in neat rows like a page. Space puts the same things on a free canvas where you can place anything anywhere. Switch at the top right.',
      x: 80, y: 130, w: 460,
    }),
    newItem('checklist', {
      title: 'Try it out',
      x: 80, y: 260, w: 400,
      rows: [
        'Click the empty space below and type / to insert something',
        'Paste an image with Ctrl+V',
        'Paste a YouTube link into an empty line',
        'Record a voice note',
        'Switch to Space and click anywhere to type',
        'Draw something in Space with the pencil',
      ].map((text) => ({ id: uid(), text, done: false })),
    }),
    newItem('sticky', {
      text: 'Everything saves on its own. Your boards live in Documents\\CanvasNotes Library.',
      x: 600, y: 70, w: 230, color: 'yellow',
    }),
  ];
  return b;
}
