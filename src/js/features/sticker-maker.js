// Turns files into stickers: importing ready-made ones as they are, and the
// maker for pictures (shape, cut out, outline, text) and videos (part, sound).

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { toast } from '../ui.js';
import { SHAPES, vault, addToVault, countFrames } from '../stickers.js';
import { dialog } from './table-tools.js';

const SIDE = 512; // px, the long side of a sticker made here
export const MAX_SECONDS = 15;
const MAX_BYTES = 80e6;
const IMAGE = /^image\/(png|jpeg|gif|webp|avif|bmp|svg\+xml|apng)$/;
const VIDEO = /^video\/(mp4|webm|quicktime|ogg|x-m4v)$/;
export const ACCEPT = 'image/*,video/*,.webp,.gif,.mp4,.webm';
const EXT = { 'image/jpeg': 'jpg', 'image/svg+xml': 'svg', 'image/apng': 'png', 'video/quicktime': 'mov', 'video/x-m4v': 'mp4', 'video/ogg': 'ogv' };
const extOf = (type) => EXT[type] || type.split('/')[1];

export const save = async (blob, ext) => window.cn.saveMedia(new Uint8Array(await blob.arrayBuffer()), ext);
export const toBlob = (cv, q = 0.92) => new Promise((ok, no) => { cv.toBlob((b) => (b ? ok(b) : no(new Error('No picture'))), 'image/webp', q); });

async function hashOf(bytes) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...d.slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Resolves on an event, rejects on an error or when it takes too long. */
function once(el, name, ms = 15000) {
  return new Promise((ok, no) => {
    const t = setTimeout(() => no(new Error(`No ${name}`)), ms);
    el.addEventListener(name, () => { clearTimeout(t); ok(); }, { once: true });
    el.addEventListener('error', () => { clearTimeout(t); no(new Error('Unreadable file')); }, { once: true });
  });
}

async function seek(video, t) {
  const done = once(video, 'seeked');
  video.currentTime = t;
  await done;
}

async function hasSound(bytes) {
  const ac = new OfflineAudioContext(1, 8000, 8000);
  try { const b = await ac.decodeAudioData(bytes.slice(0)); return b.getChannelData(0).some((v) => Math.abs(v) > 0.003); } catch { return false; }
}

/** What a file is: { kind, iw, ih, seconds, sound, frames, url, blob, type }. Throws when it can't be read. */
async function readFile(blob) {
  const type = blob.type;
  if (blob.size > MAX_BYTES) throw new Error('too big');
  const url = URL.createObjectURL(blob);
  try {
    if (VIDEO.test(type)) {
      const v = h('video', { preload: 'auto', playsinline: true });
      v.muted = true;
      const ready = once(v, 'loadeddata');
      v.src = url;
      await ready;
      if (!Number.isFinite(v.duration)) await seek(v, 1e7).catch(() => {}); // recordings without a length
      const seconds = Number.isFinite(v.duration) ? v.duration : v.currentTime;
      return { kind: 'video', iw: v.videoWidth, ih: v.videoHeight, seconds, sound: await hasSound(await blob.arrayBuffer()), url, blob, type };
    }
    if (!IMAGE.test(type)) throw new Error('not a sticker');
    const img = new Image();
    img.src = url;
    await img.decode();
    const frames = await countFrames(await blob.arrayBuffer(), type === 'image/apng' ? 'image/png' : type);
    return { kind: frames > 1 ? 'anim' : 'still', iw: img.naturalWidth || SIDE, ih: img.naturalHeight || SIDE, url, blob, type };
  } catch (err) { URL.revokeObjectURL(url); throw err; }
}

/** A still of a video, shown before it plays and in exports. */
async function posterOf(url, at = 0) {
  const v = h('video', { preload: 'auto', playsinline: true });
  v.muted = true;
  const ready = once(v, 'loadeddata');
  v.src = url;
  await ready;
  await seek(v, at + 0.05);
  const k = Math.min(1, SIDE / Math.max(v.videoWidth, v.videoHeight));
  const cv = h('canvas', { width: Math.round(v.videoWidth * k), height: Math.round(v.videoHeight * k) });
  cv.getContext('2d').drawImage(v, 0, 0, cv.width, cv.height);
  v.removeAttribute('src');
  v.load();
  return { file: await save(await toBlob(cv, 0.85), 'webp') };
}

/** Stores a file unchanged as a sticker. */
async function keep(info, shape, to) {
  const file = await save(info.blob, extOf(info.type));
  const s = { file, kind: info.kind, iw: info.iw, ih: info.ih, shape };
  if (info.kind === 'video') { s.sound = info.sound; s.poster = await posterOf(info.url); }
  return addToVault(s, to);
}

// ---------- importing ----------

/**
 * Adds files to the vault. Ready-made stickers go in as they are; a video that
 * is too long opens in the maker first. Resolves with the new stickers.
 */
export async function importStickers(files, group = null) {
  const out = [];
  let same = 0;
  const bad = [];
  for (const f of files) {
    let info = null;
    try {
      const hash = await hashOf(await f.arrayBuffer());
      const had = vault().list.find((s) => s.hash === hash);
      if (had) { same++; continue; }
      info = await readFile(f);
      const name = (f.name || '').replace(/\.[^.]*$/, '').replace(/^(STK|IMG|VID|WhatsApp|sticker)[-_ \d].*|^[\da-f_-]{8,}$/i, '');
      if (info.kind === 'video' && info.seconds > MAX_SECONDS + 0.5) {
        const made = await makeSticker(f, { name, group });
        if (made) out.push(made);
      } else {
        out.push(await keep(info, info.kind === 'video' ? 'rounded' : 'original', { name, group, hash }));
      }
    } catch (err) {
      console.warn('Sticker import', err);
      bad.push(f.name || 'That file');
    } finally { if (info) URL.revokeObjectURL(info.url); }
  }
  if (bad.length) toast(bad.length === 1 ? `${bad[0]} can't be used as a sticker.` : `${bad.length} files can't be used as stickers.`);
  else if (same && !out.length) toast(same === 1 ? 'You already have that sticker.' : 'You already have those stickers.');
  else if (out.length) toast(out.length === 1 ? 'Sticker added' : `${out.length} stickers added`);
  return out;
}

// ---------- drawing a still one ----------

/** The picture with its cut, outline and text, as a canvas. o: { shape, cut, outline, text } */
export function drawStill(img, o) {
  const k = Math.min(1, SIDE / Math.max(img.width, img.height));
  let w = Math.max(1, Math.round(img.width * k));
  let hh = Math.max(1, Math.round(img.height * k));
  const pic = h('canvas', { width: w, height: hh });
  const px = pic.getContext('2d');
  if (o.cut) {
    px.beginPath();
    o.cut.forEach(([x, y], i) => px[i ? 'lineTo' : 'moveTo'](x * w, y * hh));
    px.closePath();
    px.clip();
  }
  px.drawImage(img, 0, 0, w, hh);
  // Trim to what was cut out.
  let sx = 0;
  let sy = 0;
  if (o.cut) {
    const xs = o.cut.map((p) => p[0]);
    const ys = o.cut.map((p) => p[1]);
    const cl = (v) => Math.max(0, Math.min(1, v));
    sx = Math.floor(cl(Math.min(...xs)) * w); sy = Math.floor(cl(Math.min(...ys)) * hh);
    w = Math.max(1, Math.ceil(cl(Math.max(...xs)) * w) - sx); hh = Math.max(1, Math.ceil(cl(Math.max(...ys)) * hh) - sy);
  }
  if (o.shape === 'square' || o.shape === 'circle') {
    const s = Math.min(w, hh);
    sx += (w - s) / 2; sy += (hh - s) / 2;
    w = s; hh = s;
  }
  const shaped = h('canvas', { width: w, height: hh });
  const c1 = shaped.getContext('2d');
  if (o.shape === 'circle' || o.shape === 'rounded') {
    c1.beginPath();
    c1.roundRect(0, 0, w, hh, o.shape === 'circle' ? w / 2 : Math.min(w, hh) * 0.09);
    c1.clip();
  }
  c1.drawImage(pic, -sx, -sy);
  const edge = o.outline ? Math.max(4, Math.round(Math.max(w, hh) * 0.022)) : 0;
  const out = h('canvas', { width: w + edge * 2, height: hh + edge * 2 });
  const c = out.getContext('2d');
  if (edge) {
    // White copies all around, then the picture on top.
    const mask = h('canvas', { width: w, height: hh });
    const m = mask.getContext('2d');
    m.drawImage(shaped, 0, 0);
    m.globalCompositeOperation = 'source-in';
    m.fillStyle = '#fff';
    m.fillRect(0, 0, w, hh);
    for (let a = 0; a < 48; a++) c.drawImage(mask, edge + Math.cos((a / 24) * Math.PI) * edge, edge + Math.sin((a / 24) * Math.PI) * edge);
  }
  c.drawImage(shaped, edge, edge);
  const text = String(o.text || '').trim();
  if (text) {
    let size = Math.round(out.height * 0.16);
    const font = () => { c.font = `800 ${size}px "Segoe UI", system-ui, sans-serif`; };
    font();
    while (size > 14 && c.measureText(text).width > out.width * 0.92) { size -= 2; font(); }
    c.textAlign = 'center';
    c.textBaseline = 'alphabetic';
    c.lineJoin = 'round';
    c.lineWidth = Math.max(4, size * 0.22);
    c.strokeStyle = '#000';
    c.fillStyle = '#fff';
    const y = out.height - Math.round(size * 0.35);
    c.strokeText(text, out.width / 2, y, out.width * 0.96);
    c.fillText(text, out.width / 2, y, out.width * 0.96);
  }
  return out;
}

// ---------- cutting a video ----------

/** Records part of a video as WebM, in real time. */
async function cutVideo(url, from, seconds, sound, onProgress, stopped) {
  const v = h('video', { preload: 'auto', playsinline: true });
  const ready = once(v, 'loadeddata');
  v.src = url;
  await ready;
  const k = Math.min(1, SIDE / Math.max(v.videoWidth, v.videoHeight));
  const even = (n) => Math.max(2, Math.round((n * k) / 2) * 2);
  const cv = h('canvas', { width: even(v.videoWidth), height: even(v.videoHeight) });
  const cx = cv.getContext('2d');
  await seek(v, from);
  cx.drawImage(v, 0, 0, cv.width, cv.height);
  const stream = cv.captureStream(30);
  const ac = new AudioContext();
  // Through Web Audio the sound goes to the recording and not to the speakers.
  const src = ac.createMediaElementSource(v);
  if (sound) { const dest = ac.createMediaStreamDestination(); src.connect(dest); stream.addTrack(dest.stream.getAudioTracks()[0]); }
  const rec = new MediaRecorder(stream, { mimeType: `video/webm;codecs=vp9${sound ? ',opus' : ''}`, videoBitsPerSecond: 1.8e6 });
  const parts = [];
  rec.addEventListener('dataavailable', (e) => { if (e.data.size) parts.push(e.data); });
  const done = once(rec, 'stop', (seconds + 30) * 1000);
  try {
    await ac.resume();
    rec.start();
    await v.play();
    await new Promise((ok) => {
      const tick = () => {
        cx.drawImage(v, 0, 0, cv.width, cv.height);
        const t = v.currentTime - from;
        onProgress(Math.min(1, t / seconds));
        if (t >= seconds || v.ended || stopped()) { ok(); return; }
        setTimeout(tick, 1000 / 30);
      };
      tick();
    });
    v.pause();
    rec.stop();
    await done;
    return stopped() ? null : { blob: new Blob(parts, { type: 'video/webm' }), iw: cv.width, ih: cv.height };
  } finally {
    stream.getTracks().forEach((t) => t.stop());
    ac.close();
    v.removeAttribute('src');
    v.load();
  }
}

// ---------- the maker ----------

/** Opens the maker for a picture or video (a File or Blob). Resolves with the new sticker, or null. */
export async function makeSticker(blob, { name = '', group = null } = {}) {
  let info = null;
  try { info = await readFile(blob); } catch (err) {
    console.warn('Sticker maker', err);
    toast(err.message === 'too big' ? 'That file is too big for a sticker.' : 'That file can\'t be used as a sticker.');
    return null;
  }
  const o = { shape: info.kind === 'anim' ? 'original' : 'rounded', cut: null, outline: false, text: '', from: 0, len: Math.min(info.seconds || 0, MAX_SECONDS), sound: !!info.sound };
  let gone = false;
  const made = await dialog('Make a sticker', 'stm', (close) => {
    const stage = h('div', { class: 'stm-stage' });
    const side = h('div', { class: 'stm-side' });
    let img = null; // the picture as a bitmap
    let lasso = null; // points while drawing around something
    let cutting = false;
    let redraw = () => {};

    // ---------- preview ----------
    if (info.kind === 'still') {
      const cv = h('canvas', { class: 'stm-pic' });
      stage.append(cv);
      const full = () => { // the whole picture, to draw on
        const k = Math.min(1, SIDE / Math.max(img.width, img.height));
        cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
        const c = cv.getContext('2d');
        c.drawImage(img, 0, 0, cv.width, cv.height);
        if (!lasso || lasso.length < 2) return;
        c.beginPath();
        lasso.forEach(([x, y], i) => c[i ? 'lineTo' : 'moveTo'](x * cv.width, y * cv.height));
        c.lineWidth = 5; c.strokeStyle = 'rgba(0,0,0,.6)'; c.stroke();
        c.lineWidth = 2.5; c.strokeStyle = '#fff'; c.setLineDash([9, 6]); c.stroke();
      };
      redraw = () => {
        if (!img) return;
        stage.classList.toggle('cutting', cutting);
        if (cutting) { full(); return; }
        const r = drawStill(img, o);
        cv.width = r.width; cv.height = r.height;
        cv.getContext('2d').drawImage(r, 0, 0);
      };
      const at = (e) => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };
      stage.addEventListener('pointerdown', (e) => {
        if (!cutting || e.button !== 0) return;
        e.preventDefault();
        lasso = [at(e)];
        const move = (ev) => { const p = at(ev); const l = lasso[lasso.length - 1]; if (Math.hypot(p[0] - l[0], p[1] - l[1]) > 0.006) { lasso.push(p); full(); } };
        const up = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          const area = Math.abs(lasso.reduce((n, p, i) => { const q = lasso[(i + 1) % lasso.length]; return n + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
          if (lasso.length > 5 && area > 0.005) { o.cut = lasso; o.shape = 'original'; o.outline = true; cutting = false; }
          lasso = null;
          panel();
          redraw();
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      });
      createImageBitmap(info.blob).catch(async () => { const x = new Image(); x.src = info.url; await x.decode(); return x; })
        .then((b) => { img = b; redraw(); }).catch((err) => { console.error(err); close(); });
    } else {
      const el = info.kind === 'video' ? h('video', { class: 'stm-pic', src: info.url, playsinline: true, autoplay: true }) : h('img', { class: 'stm-pic', src: info.url, alt: '' });
      if (info.kind === 'video') {
        el.muted = true;
        el.addEventListener('timeupdate', () => { if (el.currentTime > o.from + o.len || el.currentTime < o.from - 0.3) { el.currentTime = o.from; el.play().catch(() => {}); } });
        el.addEventListener('ended', () => { el.currentTime = o.from; el.play().catch(() => {}); });
        el.addEventListener('click', () => { el.muted = !el.muted; });
      }
      stage.append(el);
      redraw = () => {
        el.className = `stm-pic f-${o.shape}`;
        el.style.aspectRatio = o.shape === 'square' || o.shape === 'circle' ? '1' : `${info.iw} / ${info.ih}`;
      };
      redraw();
    }

    // ---------- choices ----------
    const nameIn = h('input', { class: 'pop-input', type: 'text', value: name, maxlength: 80, placeholder: 'Helps you find it', 'aria-label': 'Name' });
    const textIn = h('input', { class: 'pop-input', type: 'text', maxlength: 60, placeholder: 'Written on the sticker', 'aria-label': 'Text' });
    textIn.addEventListener('input', () => { o.text = textIn.value; redraw(); });
    const groups = vault().groups;
    const groupIn = h('select', { class: 'ai-select', 'aria-label': 'Group' }, h('option', { value: '' }, 'No group'), groups.map((g) => h('option', { value: g.id, selected: g.id === group || null }, g.name)));
    const field = (label, ...kids) => h('div', { class: 'stm-field' }, h('span', { class: 'stm-label' }, label), kids);
    const saveBtn = h('button', { class: 'btn primary', onclick: finish }, 'Save sticker');
    const bar = h('div', { class: 'stm-bar', hidden: true }, h('i'));
    const secs = (n) => `${n.toFixed(1)} s`;
    const video = () => stage.querySelector('video');

    function check(label, key) {
      const b = h('input', { type: 'checkbox' });
      b.checked = o[key];
      b.addEventListener('change', () => { o[key] = b.checked; redraw(); });
      return h('label', { class: 'tt-check' }, b, label);
    }
    function range(label, key, min, max) {
      const out = h('span', { class: 'stm-secs' }, secs(o[key]));
      const r = h('input', { class: 'bgp-range', type: 'range', min, max, step: 0.1, value: o[key], 'aria-label': label });
      r.addEventListener('input', () => {
        o[key] = Number(r.value);
        o.from = Math.min(o.from, Math.max(0, info.seconds - o.len));
        out.textContent = secs(o[key]);
        if (video()) video().currentTime = o.from;
      });
      r.addEventListener('change', panel);
      return field(label, h('div', { class: 'stm-range' }, r, out));
    }
    function panel() {
      side.replaceChildren(...[
        field('Shape', h('div', { class: 'tt-seg stm-shapes', role: 'radiogroup', 'aria-label': 'Shape' }, SHAPES.map(([id, label]) => h('button', {
          class: o.shape === id ? 'on' : '', role: 'radio', 'aria-checked': String(o.shape === id), onclick: () => { o.shape = id; cutting = false; panel(); redraw(); },
        }, label)))),
        info.kind === 'still' ? field('Cut out', h('div', { class: 'stm-row' },
          h('button', { class: `btn${cutting ? ' primary' : ''}`, onclick: () => { cutting = !cutting; panel(); redraw(); } }, icon('lasso', 15), cutting ? 'Draw around it' : o.cut ? 'Draw again' : 'Draw around something'),
          o.cut ? h('button', { class: 'btn', onclick: () => { o.cut = null; o.outline = false; cutting = false; panel(); redraw(); } }, 'Undo cut') : null)) : null,
        info.kind === 'still' ? check('White outline', 'outline') : null,
        info.kind === 'still' ? field('Text', textIn) : null,
        info.kind === 'video' && info.seconds > 1.2 ? range('Length', 'len', 1, Math.min(MAX_SECONDS, info.seconds)) : null,
        info.kind === 'video' && info.seconds > o.len + 0.2 ? range('Starts at', 'from', 0, Math.max(0, info.seconds - o.len)) : null,
        info.kind === 'video' && info.sound ? check('Keep the sound', 'sound') : null,
        field('Name', nameIn),
        groups.length ? field('Group', groupIn) : null,
        bar, saveBtn,
      ].filter(Boolean));
    }

    async function finish() {
      if (saveBtn.disabled) return;
      saveBtn.disabled = true;
      const to = { name: nameIn.value, group: groupIn.value || null };
      try {
        let rec = null;
        if (info.kind === 'still') {
          if (!img) throw new Error('Not ready');
          const cv = drawStill(img, o);
          rec = addToVault({ file: await save(await toBlob(cv), 'webp'), kind: 'still', iw: cv.width, ih: cv.height, shape: 'original' }, to);
        } else if (info.kind === 'anim' || (o.len >= info.seconds - 0.15 && o.sound === !!info.sound && info.blob.size < 12e6)) {
          rec = await keep(info, o.shape, to); // nothing to cut
        } else {
          saveBtn.textContent = 'Making the sticker…';
          bar.hidden = false;
          if (video()) video().pause();
          const r = await cutVideo(info.url, o.from, o.len, o.sound, (p) => { bar.firstChild.style.width = `${Math.round(p * 100)}%`; }, () => gone);
          if (!r) return;
          rec = addToVault({ file: await save(r.blob, 'webm'), kind: 'video', iw: r.iw, ih: r.ih, shape: o.shape, sound: o.sound, poster: await posterOf(info.url, o.from) }, to);
        }
        if (!gone) toast('Sticker saved');
        close(rec);
      } catch (err) {
        console.error(err);
        toast('Couldn\'t make the sticker.');
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save sticker';
        bar.hidden = true;
      }
    }

    panel();
    return {
      nodes: [h('div', { class: 'stm-cols' }, stage, side)],
      focus: nameIn,
    };
  });
  gone = true;
  URL.revokeObjectURL(info.url);
  return made;
}
