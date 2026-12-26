// Sound pins: small round pins on the Space canvas that hold a recording.
//
// Item: { type: 'soundpin', file, duration, label, color, play }, where play is
// 'zoom' (plays when the view zooms in on it), 'hover' or 'click'. A click
// always works. In Tidy a pin is a compact audio row.
//
// Rules for sound:
//   - 'zoom' and 'hover' stay quiet until the user turns autoplay on for the
//     board (board.extra.soundPins.auto holds that board's id, so a copy or a
//     template made from the board starts quiet again). On a board others can
//     write on, that can't be left to the board: each person turns it on for
//     themselves, until the app closes.
//   - Volume falls with distance from the middle of the view and with zoom.
//   - At most two pins play at once. Everything stops when the view, the board
//     or the window changes. Mute (top bar) is remembered on this PC.

import { hushStickers } from '../stickers.js';
import { h, svgEl, iconBtn, fmtTime, clamp } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, registerCommand, registerInsert, registerItemActions } from '../api.js';
import { newItem, mediaUrl, estimateH } from '../model.js';
import { toast, openMenu, pickFiles } from '../ui.js';
import { importFile } from '../media.js';
import { recordVoice } from '../recorder.js';
import { othersWrite } from '../shared-boards.js';

const MAX_PLAYING = 2;
const ZOOM_IN = 1.3; // a 'zoom' pin starts at this zoom, near the middle of the view
const ZOOM_OUT = 1.1; // and stops below this one
const CLICK_FLOOR = 0.35; // a pin you clicked stays audible while it's on screen
const MUTE_KEY = 'cn.pinsMuted';

const MODES = {
  zoom: { label: 'When zoomed in', icon: 'zoom-in', title: 'Plays when you zoom in on it' },
  hover: { label: 'On hover', icon: 'mouse-pointer', title: 'Plays on hover' },
  click: { label: 'On click', icon: 'mouse-pointer-click', title: 'Plays on click' },
};
const modeOf = (it) => (Object.hasOwn(MODES, it.play) ? it.play : 'click');
const nameOf = (it) => String(it.label || '').trim() || 'Sound pin';

// ---------- state ----------

const pins = new Map(); // item id -> pin on screen (see makePin)
let muted = localStorage.getItem(MUTE_KEY) === '1';
let order = 0;
let loopId = 0;
let active = false; // set by setup(); the export window only draws pins
let hinted = null; // board id whose "only on click" hint was shown

const isPin = (it) => it.type === 'soundpin';
const autoHere = new Set(); // shared boards this person turned autoplay on for
const autoOn = (board = api.board()) => !!board && (othersWrite(board.id) ? autoHere.has(board.id) : !!(board.extra && board.extra.soundPins && board.extra.soundPins.auto === board.id));
const playing = () => [...pins.values()].filter((p) => p.on).sort((a, b) => a.order - b.order);

// ---------- playing ----------

/** Where a pin is on screen: distance from the middle (1 = a corner) and zoom. */
function geometry(pin) {
  const space = pin.btn.closest('.space');
  if (!space) return null;
  const r = pin.btn.getBoundingClientRect();
  const v = space.getBoundingClientRect();
  if (!r.width || !v.width) return null;
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const dx = cx - (v.left + v.width / 2);
  const dy = cy - (v.top + v.height / 2);
  return {
    d: Math.hypot(dx, dy) / (Math.hypot(v.width, v.height) / 2),
    z: r.width / pin.btn.offsetWidth,
    seen: cx > v.left && cx < v.right && cy > v.top && cy < v.bottom,
  };
}

function targetVolume(pin) {
  if (pin.mode === 'tidy') return 1;
  const g = geometry(pin);
  if (!g || pin.leaving) return 0;
  const v = clamp(1.15 - g.d, 0, 1) * clamp((g.z - 0.2) / 0.8, 0, 1);
  return pin.by !== 'zoom' && g.seen ? Math.max(CLICK_FLOOR, v) : v;
}

/** by: 'click' | 'hover' | 'zoom'. */
function start(pin, by) {
  if (!active || !pin.it.file) return;
  if (muted) {
    if (by === 'click') toast('Sound pins are muted.', 5000, { label: 'Unmute', onClick: () => { setMuted(false); if (pins.get(pin.it.id) === pin) start(pin, 'click'); } });
    return;
  }
  pin.leaving = false;
  if (pin.on) { if (by === 'click') pin.by = by; return; }
  const now = playing();
  if (now.length >= MAX_PLAYING) {
    if (by === 'zoom') return;
    stop(now.find((p) => p.by !== 'click') || now[0]);
  }
  if (!pin.audio) {
    const a = new Audio(mediaUrl(pin.it.file));
    a.addEventListener('ended', () => stop(pin));
    a.addEventListener('error', () => { if (pin.audio === a) { stop(pin); pin.missing = true; pin.paint(); } });
    pin.audio = a;
  }
  pin.by = by;
  pin.order = ++order;
  pin.on = true;
  // Sound you asked for starts right away; the rest fades in.
  pin.level = by === 'click' ? targetVolume(pin) : 0;
  pin.audio.volume = pin.level;
  hushStickers();
  pin.audio.play().catch((err) => {
    if (err && err.name === 'AbortError') return;
    if (pin.on) stop(pin);
    if (by === 'click') toast('This sound couldn\'t be played.');
  });
  pin.paint();
  if (!loopId) loopId = requestAnimationFrame(loop);
}

/** Stops a pin. keep: stay at this point, so the next click carries on. */
function stop(pin, keep = false) {
  pin.on = false;
  pin.leaving = false;
  if (pin.audio) {
    pin.audio.pause();
    if (!keep && pin.audio.currentTime) pin.audio.currentTime = 0;
  }
  pin.paint();
}

export function stopAll() {
  hushStickers();
  for (const p of playing()) stop(p);
}

function loop() {
  loopId = 0;
  const now = playing();
  for (const pin of now) {
    const want = targetVolume(pin);
    pin.level += (want - pin.level) * 0.14;
    if (want === 0 && pin.level < 0.015) { stop(pin); continue; }
    pin.audio.volume = clamp(pin.level, 0, 1);
    pin.paint();
  }
  if (playing().length) loopId = requestAnimationFrame(loop);
}

// ---------- zooming in on a pin ----------

/** Starts 'zoom' pins the view has just come close to, and fades out the ones it left. */
function checkZoom({ prime = false } = {}) {
  const near = [];
  for (const pin of pins.values()) {
    if (pin.mode !== 'space' || modeOf(pin.it) !== 'zoom') { pin.inside = false; continue; }
    const g = geometry(pin);
    const was = pin.inside;
    pin.inside = !!g && (was ? g.z >= ZOOM_OUT && g.d < 0.5 : g.z >= ZOOM_IN && g.d < 0.32);
    if (pin.on && pin.by === 'zoom') pin.leaving = !pin.inside;
    if (pin.inside && !was && !pin.on) near.push({ pin, d: g.d });
  }
  if (prime || !near.length) return; // already zoomed in when the board opened
  if (!autoOn()) { hintAutoplay(); return; }
  near.sort((a, b) => a.d - b.d).forEach(({ pin }) => start(pin, 'zoom'));
}

/** Once per opened board: why a pin that could play by itself didn't. */
function hintAutoplay() {
  const b = api.board();
  if (muted || !b || hinted === b.id) return;
  hinted = b.id;
  toast('Pins on this board only play when you click them.', 7000, { label: 'Turn on autoplay', onClick: () => { if (api.board() === b) setAuto(true); } });
}

function setAuto(v) {
  const board = api.board();
  if (!board) return;
  if (othersWrite(board.id)) { if (v) autoHere.add(board.id); else autoHere.delete(board.id); } else {
    board.extra = board.extra || {};
    if (v) board.extra.soundPins = { ...(board.extra.soundPins || {}), auto: board.id };
    else delete board.extra.soundPins;
    api.change();
  }
  if (!v) playing().filter((p) => p.by !== 'click').forEach((p) => stop(p));
  refreshControls();
  if (v) { for (const p of pins.values()) p.inside = false; checkZoom(); }
}

function setMuted(v) {
  muted = v;
  if (v) { localStorage.setItem(MUTE_KEY, '1'); stopAll(); } else localStorage.removeItem(MUTE_KEY);
  refreshControls();
}

// ---------- mute button and autoplay switch ----------

let muteBtn = null; // in the top bar, while the board has pins
let autoBtn = null; // on the canvas

function refreshControls() {
  const board = api.board();
  const list = board ? board.items.filter(isPin) : [];
  if (muteBtn) {
    const label = muted ? 'Unmute sound pins' : 'Mute sound pins';
    muteBtn.hidden = !list.length;
    muteBtn.classList.toggle('on', muted);
    muteBtn.title = label;
    muteBtn.setAttribute('aria-label', label);
    muteBtn.setAttribute('aria-pressed', String(muted));
    muteBtn.replaceChildren(icon(muted ? 'volume-x' : 'volume-2', 16));
  }
  const space = document.querySelector('#view .space');
  const want = !!space && list.some((it) => modeOf(it) !== 'click');
  if (!want) { if (autoBtn) autoBtn.remove(); autoBtn = null; return; }
  if (!autoBtn || autoBtn.parentElement !== space) {
    if (autoBtn) autoBtn.remove();
    autoBtn = h('button', { class: 'spin-auto', onclick: () => setAuto(!autoOn()) });
    space.append(autoBtn);
  }
  const allowed = autoOn(board);
  autoBtn.classList.toggle('on', allowed);
  autoBtn.setAttribute('aria-pressed', String(allowed));
  autoBtn.title = allowed ? 'Sound pins play when you zoom in on them or hover. Click to turn this off.' : 'Sound pins only play on click. Turn this on to let them play when you zoom in or hover.';
  autoBtn.replaceChildren(icon('map-pin', 14), h('span', {}, allowed ? 'Pin autoplay on' : 'Pin autoplay off'));
}

// ---------- the pin itself ----------

const R = 20;

function makePin(it, c, btn) {
  const bar = svgEl('circle', { class: 'spin-bar', cx: 22, cy: 22, r: R, pathLength: 1, 'stroke-dasharray': '1 2', 'stroke-dashoffset': 1 });
  const ring = svgEl('svg', { class: 'spin-ring', viewBox: '0 0 44 44', 'aria-hidden': 'true' });
  ring.append(svgEl('circle', { class: 'spin-track', cx: 22, cy: 22, r: R }), bar);
  const face = h('span', { class: 'spin-face' });
  btn.append(ring, face);
  const pin = { it, mode: c.mode, btn, audio: null, on: false, by: '', level: 0, inside: false, leaving: false, missing: false, onPaint: null };
  let shown = '';
  pin.duration = () => (pin.audio && Number.isFinite(pin.audio.duration) && pin.audio.duration > 0 ? pin.audio.duration : it.duration || 0);
  pin.paint = () => {
    const d = pin.duration();
    const at = pin.audio ? pin.audio.currentTime : 0;
    bar.setAttribute('stroke-dashoffset', String(1 - (d ? clamp(at / d, 0, 1) : 0)));
    const state = pin.missing ? 'triangle-alert' : pin.on ? 'pause' : 'audio-lines';
    if (state !== shown) {
      shown = state;
      face.replaceChildren(icon(state, 18));
      btn.classList.toggle('playing', pin.on);
      btn.classList.toggle('missing', pin.missing);
    }
    btn.setAttribute('aria-label', pin.missing ? `${nameOf(it)}: file missing` : `${pin.on ? 'Pause' : 'Play'} ${nameOf(it)}`);
    btn.title = pin.missing ? 'File missing' : `${nameOf(it)}${d ? ` (${fmtTime(d)})` : ''}. ${MODES[modeOf(it)].title}`;
    if (pin.onPaint) pin.onPaint(at, d);
  };
  pin.toggle = () => { if (pin.on && !pin.leaving) stop(pin, true); else start(pin, 'click'); };
  return pin;
}

function modeMenu(pin, btn, done) {
  const { it } = pin;
  const r = btn.getBoundingClientRect();
  const allowed = autoOn();
  openMenu({ x: r.left, y: r.bottom + 6, flipY: r.top }, [
    { heading: 'Play this pin' },
    ...Object.entries(MODES).map(([k, m]) => ({
      label: m.label, icon: m.icon, active: modeOf(it) === k,
      onClick: () => { it.play = k; pin.inside = false; done(); },
    })),
    'sep',
    { label: allowed ? 'Turn off autoplay on this board' : 'Turn on autoplay on this board', icon: allowed ? 'volume-x' : 'volume-2', onClick: () => setAuto(!allowed) },
  ]);
}

/** A one-line prompt for the label, next to `rect`. */
function askLabel(rect, value, onSave) {
  const input = h('input', { class: 'pop-input', type: 'text', value, maxlength: '80', placeholder: 'Label', 'aria-label': 'Label' });
  const save = () => { close(); onSave(input.value.trim()); };
  const pop = h('div', { class: 'popover spin-pop', role: 'dialog', 'aria-label': 'Sound pin label' },
    h('div', { class: 'pop-row' }, input, h('button', { class: 'btn primary', onclick: save }, 'Save')));
  const off = (e) => { if (!pop.contains(e.target)) close(); };
  function close() { document.removeEventListener('pointerdown', off, true); pop.remove(); }
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); save(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  });
  document.body.append(pop);
  pop.style.left = `${Math.round(clamp(rect.left, 8, innerWidth - pop.offsetWidth - 8))}px`;
  pop.style.top = `${Math.round(rect.bottom + 6 + pop.offsetHeight > innerHeight - 8 ? rect.top - pop.offsetHeight - 6 : rect.bottom + 6)}px`;
  setTimeout(() => document.addEventListener('pointerdown', off, true));
  input.focus();
  input.select();
}

export function soundPinWidget(it, c) {
  const el = c.mode === 'tidy' ? tidyRow(it, c) : spacePin(it, c);
  const { pin } = el;
  pins.set(it.id, pin);
  pin.paint();
  el.cnDestroy = () => {
    stop(pin);
    if (pins.get(it.id) === pin) pins.delete(it.id);
    if (pin.audio) { const a = pin.audio; pin.audio = null; a.removeAttribute('src'); a.load(); }
  };
  return el;
}

function spacePin(it, c) {
  // Not a <button>: the canvas doesn't start a drag on those.
  const btn = h('div', { class: 'spin-btn', role: 'button', tabindex: '0' });
  const label = h('div', { class: 'spin-label' });
  const el = h('div', { class: 'soundpin' }, btn, label);
  const pin = makePin(it, c, btn);
  el.pin = pin;

  const paintLabel = () => { label.textContent = it.label || ''; label.hidden = !it.label; pin.paint(); };
  paintLabel();

  let down = null;
  btn.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
  btn.addEventListener('click', (e) => {
    const moved = down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 3;
    down = null;
    if (moved || e.shiftKey || e.ctrlKey || e.metaKey || !btn.closest('.space.tool-select')) return;
    pin.toggle();
  });
  btn.addEventListener('keydown', (e) => {
    if ((e.key !== 'Enter' && e.key !== ' ') || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    if (!e.repeat) pin.toggle();
  });
  // Tabbing to a pin selects it, so the arrow keys and Delete work on it.
  btn.addEventListener('focus', () => {
    const f = btn.closest('.sitem');
    if (f && f.cnSelect && btn.matches(':focus-visible')) f.cnSelect();
  });

  let timer = null;
  btn.addEventListener('pointerenter', () => {
    if (modeOf(it) !== 'hover' || !active) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (pin.on || !btn.matches(':hover') || document.body.classList.contains('grabbing')) return;
      if (autoOn()) start(pin, 'hover'); else hintAutoplay();
    }, 160);
  });
  btn.addEventListener('pointerleave', () => { clearTimeout(timer); if (pin.on && pin.by === 'hover') pin.leaving = true; });

  const modeBtn = iconBtn(MODES[modeOf(it)].icon, 'When it plays', () => modeMenu(pin, modeBtn, () => {
    modeBtn.replaceChildren(icon(MODES[modeOf(it)].icon, 16));
    pin.paint();
    c.change();
    refreshControls();
  }));
  const labelBtn = iconBtn('tag', 'Label', () => askLabel(labelBtn.getBoundingClientRect(), it.label || '', (v) => {
    if (v === (it.label || '')) return;
    it.label = v;
    paintLabel();
    c.change();
  }));
  el.cnSelTools = [modeBtn, labelBtn, h('div', { class: 'so-bar-sep' })];
  el.cnFocus = () => btn.focus({ preventScroll: true });
  return el;
}

function tidyRow(it, c) {
  const btn = h('button', { class: 'spin-btn small' });
  const pin = makePin(it, c, btn);
  btn.addEventListener('click', () => pin.toggle());
  const name = h('input', { class: 'spin-name', type: 'text', value: it.label || '', placeholder: 'Sound pin', maxlength: '80', 'aria-label': 'Label' });
  name.addEventListener('input', () => { it.label = name.value.trim(); c.change(); });
  name.addEventListener('blur', () => pin.paint());
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); name.blur(); } });
  const time = h('span', { class: 'a-time' });
  const modeBtn = iconBtn(MODES[modeOf(it)].icon, 'When it plays in Space', () => modeMenu(pin, modeBtn, () => {
    modeBtn.replaceChildren(icon(MODES[modeOf(it)].icon, 16));
    pin.paint();
    c.change();
  }));
  pin.onPaint = (at, d) => { time.textContent = pin.missing ? 'File missing' : at > 0 ? `${fmtTime(at)} / ${fmtTime(d)}` : fmtTime(d); };
  const el = h('div', { class: 'card soundpin spin-row' }, btn, name, time, modeBtn);
  el.pin = pin;
  el.cnFocus = () => name.focus();
  return el;
}

// ---------- adding pins ----------

const toPin = (audio, label = '') => newItem('soundpin', { file: audio.file, duration: audio.duration || 0, label: label.slice(0, 80) });

async function recordPin() {
  stopAll();
  const it = await recordVoice();
  return it ? [toPin(it)] : null;
}

async function filePins() {
  const made = [];
  for (const f of await pickFiles('audio/*', true)) {
    try {
      const it = await importFile(f);
      if (it && it.type === 'audio') made.push(toPin(it, f.name.replace(/\.[^.]+$/, '')));
      else toast(`${f.name} isn't an audio file.`);
    } catch (err) { console.error(err); toast(`Couldn't add ${f.name}.`); }
  }
  return made.length ? made : null;
}

/** Asks where the sound comes from. Resolves with new pins, or null. */
function choosePin(at) {
  return new Promise((resolve) => {
    let picked = false;
    const pick = (fn) => () => { picked = true; mo.disconnect(); Promise.resolve(fn()).then(resolve, (err) => { console.error(err); resolve(null); }); };
    // The menu has no close event, so notice when it's gone.
    const mo = new MutationObserver(() => setTimeout(() => {
      if (picked || document.querySelector('.menu')) return;
      mo.disconnect();
      resolve(null);
    }));
    const board = api.board();
    const notes = (board ? board.items : []).filter((i) => i.type === 'audio' && i.file).slice(0, 30);
    const entries = [
      { heading: 'Sound pin' },
      { label: 'Record a sound', icon: 'mic', onClick: pick(recordPin) },
      { label: 'Choose an audio file', icon: 'file-music', onClick: pick(filePins) },
    ];
    if (notes.length) {
      entries.push({
        label: 'Use a voice note', icon: 'audio-lines',
        children: () => notes.map((n, i) => ({
          label: `${n.name || `Voice note ${i + 1}`} (${fmtTime(n.duration)})`, icon: 'mic',
          onClick: pick(() => [toPin(n, String(n.name || '').replace(/\.[^.]+$/, ''))]),
        })),
      });
    }
    openMenu(at, entries);
    mo.observe(document.body, { childList: true });
  });
}

/** Puts a pin next to a voice note; both use the same recording. */
function pinFromNote(note) {
  const board = api.board();
  const i = board ? board.items.indexOf(note) : -1;
  if (i < 0) return;
  const it = toPin(note, String(note.name || '').replace(/\.[^.]+$/, ''));
  it.x = (note.x || 0) + (note.w || 320) + 28;
  it.y = Math.round((note.y || 0) + estimateH(note) / 2 - 22);
  board.items.splice(i + 1, 0, it);
  api.change();
  api.rerender();
  toast('Added a sound pin', 6000, { label: 'Undo', onClick: () => api.undo() });
}

// ---------- setup ----------

export function setup() {
  active = true;

  registerInsert({
    id: 'soundpin', label: 'Sound pin', icon: 'map-pin', kw: 'audio sound pin record music ambience voice',
    run: ({ rect, mode }) => choosePin(mode === 'space' ? { x: rect.right + 8, y: rect.top, flipY: rect.bottom } : { x: rect.left, y: rect.bottom + 4, flipY: rect.top }),
  });
  registerCommand({
    id: 'soundpin.add', label: 'Add a sound pin', icon: 'map-pin',
    run: async () => {
      const board = api.board();
      const r = document.getElementById('view').getBoundingClientRect();
      const mid = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      const items = await choosePin({ x: mid.x - 105, y: mid.y - 60 });
      if (!items || api.board() !== board) return;
      // Beside a pin that's already in the middle, not on top of it.
      const taken = [...document.querySelectorAll('#view .space .spin-btn')].map((b) => b.getBoundingClientRect());
      while (taken.some((b) => Math.abs(b.left + b.width / 2 - mid.x) < 60 && Math.abs(b.top + b.height / 2 - mid.y) < 60)) mid.x += 90;
      api.insertItems(items, mid);
    },
  });
  registerCommand({ id: 'soundpin.mute', label: 'Mute or unmute sound pins', icon: 'volume-x', run: () => setMuted(!muted) });
  registerItemActions((items) => (items.length === 1 && items[0].type === 'audio' && items[0].file
    ? [{ heading: 'Sound' }, { label: 'Make a sound pin', icon: 'map-pin', onClick: () => pinFromNote(items[0]) }] : []));

  const tools = document.querySelector('#topbar-tools');
  if (tools) {
    muteBtn = h('button', { class: 'ibtn spin-mute', hidden: true, onclick: () => setMuted(!muted) });
    tools.prepend(muteBtn);
  }

  // The canvas has no "view moved" event; its transform is a style on .world.
  let raf = 0;
  const mo = new MutationObserver(() => {
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; checkZoom(); });
  });
  on('view:rendered', ({ mode }) => {
    stopAll();
    mo.disconnect();
    refreshControls();
    if (mode !== 'space') return;
    const world = document.querySelector('#view .space .world');
    if (!world) return;
    checkZoom({ prime: true });
    mo.observe(world, { attributes: true, attributeFilter: ['style'] });
  });
  on('board:opened', () => { stopAll(); hinted = null; refreshControls(); });
  on('board:changed', refreshControls);
  on('voice:listening', stopAll);
  window.addEventListener('blur', stopAll);
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopAll(); });
}
