// Stickers: the vault they are kept in, and the player that shows one.
//
// A sticker is { file, kind: 'still' | 'anim' | 'video', iw, ih, shape, sound,
// poster }. The vault keeps them in library.stickers = { groups: [{ id, name }],
// list: [{ id, name, group, fav, used, added, hash, ...sticker }] }. An item on
// a board (type 'sticker') carries its own copy, so it stays when the vault's
// is removed. library.json names the files, which keeps them from being cleaned
// up as unused (main/board-store.js).
//
// Moving stickers play a few times, stop, and play again on hover. Animated
// ones are decoded frame by frame, because an <img> can't be stopped.

import { h } from './dom.js';
import { icon } from './icons.js';
import { mediaUrl, newItem, uid } from './model.js';
import { api, settings, fileMissing } from './api.js';

export const SHAPES = [['original', 'Original'], ['rounded', 'Rounded'], ['square', 'Square'], ['circle', 'Circle']];
export const DEFAULT_LOOPS = 3;
const MEDIA_NAME = /^[\w-]{1,80}\.[a-z0-9]{1,8}$/i;

/** How often a sticker plays before it stops. 0: it keeps going. */
export const loops = () => { const n = settings().stickerLoops; return [0, 1, 2, 3, 5].includes(n) ? n : DEFAULT_LOOPS; };

// ---------- the vault ----------

export function vault() {
  const lib = api.library();
  if (!lib) return { groups: [], list: [] };
  const v = lib.stickers;
  if (!v || typeof v !== 'object' || !Array.isArray(v.list) || !Array.isArray(v.groups)) lib.stickers = { groups: [], list: [] };
  return lib.stickers;
}

/** The fields an item and a vault entry share, checked. null when it isn't a sticker. */
export function stickerFields(s) {
  if (!s || typeof s.file !== 'string' || !MEDIA_NAME.test(s.file)) return null;
  const n = (v, or) => (Number.isFinite(v) && v > 0 ? Math.min(20000, v) : or);
  return {
    file: s.file,
    kind: ['anim', 'video'].includes(s.kind) ? s.kind : 'still',
    iw: n(s.iw, 512), ih: n(s.ih, 512),
    shape: SHAPES.some(([id]) => id === s.shape) ? s.shape : 'original',
    ...(s.kind === 'video' && s.sound ? { sound: true } : {}),
    ...(s.poster && MEDIA_NAME.test(s.poster.file || '') ? { poster: { file: s.poster.file } } : {}),
  };
}

/** Width over height, as it is shown. */
export const ratioOf = (s) => (s.shape === 'square' || s.shape === 'circle' ? 1 : (s.iw || 1) / (s.ih || 1));

export function addToVault(s, { name = '', group = null, hash = '' } = {}) {
  const rec = { id: uid(), name: String(name).trim().slice(0, 80), group, hash, added: Date.now(), used: 0, ...stickerFields(s) };
  vault().list.push(rec);
  api.saveLibrary();
  return rec;
}

/** A board item for a sticker, 180 px on its long side. */
export function itemFrom(s, size = 180) {
  const f = stickerFields(s);
  const r = ratioOf(f);
  return newItem('sticker', { ...f, name: s.name || '', w: Math.max(40, Math.round(r >= 1 ? size : size * r)) });
}

/** Marks a sticker as used just now, for Recent. */
export function markUsed(rec) {
  rec.used = Date.now();
  api.saveLibrary();
}

export const inVault = (file) => vault().list.some((s) => s.file === file);

// ---------- reading files ----------

const ANIM_TYPES = { webp: 'image/webp', gif: 'image/gif', png: 'image/png', apng: 'image/png', avif: 'image/avif' };
const typeOf = (name) => ANIM_TYPES[String(name).split('.').pop().toLowerCase()] || '';

async function openFrames(data, type) {
  const dec = new ImageDecoder({ data, type });
  await dec.completed;
  await dec.tracks.ready;
  return dec;
}

/** Whether a picture moves: { frames } from its bytes. */
export async function countFrames(bytes, type) {
  if (!Object.values(ANIM_TYPES).includes(type) || !window.ImageDecoder) return 1;
  try {
    const dec = await openFrames(bytes, type);
    const n = dec.tracks.selectedTrack ? dec.tracks.selectedTrack.frameCount : 1;
    dec.close();
    return n;
  } catch { return 1; }
}

// Files of animated stickers in use, so playing again doesn't read them again.
const files = new Map();
async function bytesOf(file) {
  const hit = files.get(file);
  if (hit) { files.delete(file); files.set(file, hit); return hit; }
  const p = fetch(mediaUrl(file)).then((r) => { if (!r.ok) throw new Error(`${file}: ${r.status}`); return r.arrayBuffer(); });
  files.set(file, p);
  if (files.size > 30) files.delete(files.keys().next().value);
  p.catch(() => files.delete(file));
  return p;
}

// ---------- players ----------

/** Frames on a canvas. onState(playing). */
function framePlayer(s) {
  const canvas = h('canvas', { width: Math.min(s.iw, 1024), height: Math.round(s.ih * Math.min(1, 1024 / s.iw)) });
  const cx = canvas.getContext('2d', { willReadFrequently: false });
  let run = 0; // the playback under way; a new number stops the old one
  let rest = 0; // the frame shown when it stops
  let known = false;
  let playing = false;

  async function show(dec, i) {
    const { image } = await dec.decode({ frameIndex: i });
    const ms = image.duration ? image.duration / 1000 : 100;
    cx.clearRect(0, 0, canvas.width, canvas.height);
    cx.drawImage(image, 0, 0, canvas.width, canvas.height);
    image.close();
    return ms < 11 ? 100 : ms; // browsers do the same with 0
  }

  /** Whether there's anything to see: some stickers start or end on an empty frame. */
  function empty() {
    const t = new OffscreenCanvas(16, 16).getContext('2d');
    t.drawImage(canvas, 0, 0, 16, 16);
    const d = t.getImageData(0, 0, 16, 16).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 40) n++;
    return n < 10;
  }

  const open = async () => openFrames(await bytesOf(s.file), typeOf(s.file));

  async function still(dec, me) {
    if (!known) {
      const n = dec.tracks.selectedTrack.frameCount;
      for (const i of [0, Math.floor(n / 2), n - 1]) {
        await show(dec, i);
        if (me !== run) return;
        rest = i;
        if (!empty()) break;
      }
      known = true;
    } else await show(dec, rest);
  }

  return {
    el: canvas,
    get playing() { return playing; },
    async rest() {
      const me = ++run;
      playing = false;
      let dec = null;
      try { dec = await open(); if (me === run) await still(dec, me); } finally { if (dec) dec.close(); }
    },
    async play(times) {
      const me = ++run;
      playing = true;
      let dec = null;
      try {
        dec = await open();
        if (me === run && !known) await still(dec, me);
        const count = dec.tracks.selectedTrack.frameCount;
        let at = performance.now();
        for (let l = 0; me === run && (!times || l < times); l++) {
          for (let i = 0; i < count && me === run; i++) {
            const ms = await show(dec, i);
            at = Math.max(at + ms, performance.now() - 200); // don't rush to catch up after a pause
            const wait = at - performance.now();
            if (wait > 1) await new Promise((r) => setTimeout(r, wait));
          }
        }
        if (me === run) await still(dec, me);
      } finally {
        if (dec) dec.close();
        if (me === run) playing = false;
      }
    },
    stop() { if (playing) this.rest().catch(() => {}); },
    destroy() { run++; playing = false; },
  };
}

let loud = null; // the video sticker with its sound on; only one at a time

/** Called before a sticker plays with sound, so other sounds can stop. */
export const beforeSound = [];

/** Turns off the sound of a playing sticker, before something else plays or records. */
export function hushStickers() { if (loud) loud.mute(); }

function videoPlayer(s, onSound) {
  const video = h('video', { src: mediaUrl(s.file), playsinline: true, preload: s.poster ? 'metadata' : 'auto', poster: s.poster ? mediaUrl(s.poster.file) : null });
  video.muted = true;
  video.disablePictureInPicture = true;
  let left = 0; // times still to play; Infinity keeps going
  let playing = false;
  const me = {
    el: video,
    get playing() { return playing; },
    get sound() { return !video.muted; },
    async rest() { /* the poster or the first frame */ },
    async play(times) {
      left = times || Infinity;
      playing = true;
      try { video.currentTime = 0; await video.play(); } catch (err) { playing = false; if (err.name !== 'AbortError') throw err; }
    },
    stop() {
      left = 0;
      playing = false;
      video.pause();
      me.mute();
      if (s.poster) video.load(); else video.currentTime = 0; // load() brings the poster back
    },
    mute() {
      if (loud === me) loud = null;
      if (!video.muted) { video.muted = true; onSound(false); }
    },
    unmute() {
      beforeSound.forEach((fn) => fn());
      if (loud && loud !== me) loud.mute();
      loud = me;
      video.muted = false;
      onSound(true);
    },
    destroy() { playing = false; video.pause(); me.mute(); video.removeAttribute('src'); video.load(); },
  };
  video.addEventListener('pause', () => { if (!video.ended) playing = false; }); // e.g. when its row moves
  video.addEventListener('ended', () => {
    left--;
    if (left > 0) { video.currentTime = 0; video.play().catch(() => {}); } else me.stop();
  });
  return me;
}

/**
 * A sticker that never moves, for exports and version previews: a video's
 * poster, or the first frame with something on it. data-pending marks it until
 * it is drawn.
 */
export function stickerStill(it) {
  const s = stickerFields(it);
  const el = h('div', { class: 'stk' });
  if (!s || (s.kind === 'video' && !s.poster)) return null;
  el.className = `stk k-${s.kind} f-${s.shape}`;
  el.style.aspectRatio = String(ratioOf(s));
  if (s.kind !== 'anim') {
    el.append(h('img', { src: mediaUrl(s.poster ? s.poster.file : s.file), alt: it.name || 'Sticker', draggable: 'false' }));
    return el;
  }
  const p = framePlayer(s);
  el.append(p.el);
  el.dataset.pending = '';
  p.rest().catch((err) => console.error(err)).finally(() => { delete el.dataset.pending; });
  return el;
}

const calm = window.matchMedia('(prefers-reduced-motion: reduce)');

/**
 * A sticker on screen. opts:
 *   auto   play when it comes into view (unless Windows asks for less motion)
 *   hover  the element whose hover plays it; the sticker itself by default
 *   sound  show the sound button of a video sticker
 * The element has cnPlay() and cnDestroy().
 */
export function stickerView(s, { auto = false, hover = null, sound = true } = {}) {
  const el = h('div', { class: `stk k-${s.kind} f-${s.shape}` });
  el.style.aspectRatio = String(ratioOf(s));
  const missing = () => { el.replaceChildren(h('div', { class: 'stk-missing' }, icon('image-off', 18), h('span', {}, fileMissing('Sticker')))); };
  if (s.kind === 'still') {
    el.append(h('img', { src: mediaUrl(s.file), alt: s.name || '', draggable: 'false', onerror: missing }));
    el.cnPlay = () => {};
    el.cnDestroy = () => {};
    return el;
  }
  let btn = null;
  const paintSound = (on) => {
    if (!btn) return;
    btn.replaceChildren(icon(on ? 'volume-2' : 'volume-x', 16));
    btn.title = on ? 'Turn the sound off' : 'Play with sound';
    btn.setAttribute('aria-label', btn.title);
    btn.setAttribute('aria-pressed', String(on));
  };
  const p = s.kind === 'video' ? videoPlayer(s, paintSound) : framePlayer(s);
  if (s.kind === 'video') p.el.addEventListener('error', () => { if (p.el.getAttribute('src')) missing(); });
  el.append(p.el);
  if (s.kind === 'video' && s.sound && sound) {
    btn = h('button', {
      class: 'stk-sound', type: 'button',
      onclick: (e) => {
        e.stopPropagation();
        if (p.sound) { p.mute(); return; }
        p.unmute();
        p.play(1).catch((err) => console.error(err)); // from the start, once, with sound
      },
    });
    paintSound(false);
    el.append(btn);
  }
  const play = () => { if (!p.playing) p.play(loops()).catch((err) => { console.error(err); missing(); }); };
  let started = false;
  const seen = new IntersectionObserver((list) => {
    const on = list[list.length - 1].isIntersecting;
    if (!on) { if (p.playing) p.stop(); started = false; return; }
    if (started) return;
    started = true;
    if (auto && !calm.matches) play(); else if (!p.playing) p.rest().catch((err) => { console.error(err); missing(); });
  }, { threshold: 0.2 });
  seen.observe(el);
  (hover || el).addEventListener('pointerenter', play);
  el.cnPlay = play;
  el.cnDestroy = () => { seen.disconnect(); p.destroy(); };
  return el;
}
