// Images and stickers made by AI: the dialog, and where it opens from (the /
// menu, Space's More menu, AI menus, the sticker panel and the cover picker).
//
// There are two ways to make one. A drawing is SVG written by the chosen text
// model (task 'draw', main/ai-tasks/draw.js), cleaned in main/svg-safe.js. A
// picture comes from OpenAI (x:ai:picture, main/ai-pictures.js).
//
// Results stay in memory until they are used, so closing the dialog while one
// is being made, or by mistake, doesn't lose something that was paid for.

import { h, iconBtn } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, settings, registerInsert, registerCommand } from '../api.js';
import { toast } from '../ui.js';
import { newItem, mediaUrl, itemText } from '../model.js';
import { addToVault, itemFrom, stickerFields, ratioOf } from '../stickers.js';
import { drawStill, save, toBlob } from './sticker-maker.js';
import { dialog } from './table-tools.js';
import { aiState, aiReady, refreshAi, aiFeatureOn, aiCall, runAi, openAiSettings, registerAiAction, isTextual, sourceText, holdItems, place, undoToast } from '../ai-core.js';

const KEEP = 12; // results kept per kind
const MAX_PROMPT = 4000;
const STYLES = {
  image: [['', 'Any'], ['photo', 'Photo'], ['illustration', 'Illustration'], ['watercolor', 'Watercolor'], ['3d', '3D'], ['flat', 'Flat'], ['line', 'Line art'], ['pixel', 'Pixel art']],
  sticker: [['', 'Any'], ['cute', 'Cute'], ['cartoon', 'Cartoon'], ['flat', 'Flat'], ['emoji', 'Emoji'], ['3d', '3D'], ['retro', 'Retro'], ['pixel', 'Pixel art']],
};
const SHAPES = [['square', 'Square'], ['wide', 'Wide'], ['tall', 'Tall']];
const QUALITY = [['low', 'Draft'], ['medium', 'Standard'], ['high', 'High']];
const COUNTS = [1, 2, 4];
const EXAMPLES = {
  image: ['A quiet harbor at sunrise with small fishing boats', 'A cozy desk by a rainy window', 'A mountain trail in autumn'],
  sticker: ['A happy coffee cup', 'A sleepy cat in a hoodie', 'A rocket with a big smile'],
};
const NOUN = { image: 'image', sticker: 'sticker' };

// What was asked and made, for each kind.
// about: 'new', 'cover', the note being illustrated or the media file being changed. Only results about the same thing are shown together.
const blank = () => ({ about: 'new', prompt: '', source: null, shape: 'square', results: [], picked: null, job: null, error: null });
const sessions = { image: blank(), sticker: blank() };
let current = null; // the open dialog: { kind, draw, close }

const providerName = () => (aiState() && aiState().config.provider === 'openai' ? 'OpenAI' : 'Claude');
const hasPictures = () => !!(aiState() && aiState().keys.openai.set);

/** Choices that are remembered: { engine, quality, count, style }. */
function choices(kind) {
  const all = settings();
  if (!all.pictures || typeof all.pictures !== 'object') all.pictures = {};
  const c = all.pictures[kind] || {};
  const ok = (list, v, or) => (list.some(([id]) => id === v) ? v : or);
  return {
    engine: ['draw', 'picture'].includes(c.engine) ? c.engine : (kind === 'image' && hasPictures()) || !aiReady() ? 'picture' : 'draw',
    quality: ok(QUALITY, c.quality, 'medium'),
    count: COUNTS.includes(c.count) ? c.count : 1,
    style: ok(STYLES[kind], c.style, ''),
    outline: c.outline !== false,
  };
}
function choose(kind, patch) {
  const c = choices(kind);
  settings().pictures[kind] = { ...c, ...patch };
  api.saveLibrary();
}

const money = (v) => (v < 0.01 ? 'less than $0.01' : `about $${v.toFixed(2)}`);

// ---------- pictures in memory ----------

const canvasOf = (w, hh) => h('canvas', { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(hh)) });

async function decode(blob) {
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.src = url;
  try { await img.decode(); return { img, url }; } catch (err) { URL.revokeObjectURL(url); throw err; }
}

/** A canvas cut to what isn't clear, and whether anything was clear at all. */
function trim(cv) {
  const { width: w, height: hh } = cv;
  const { data } = cv.getContext('2d').getImageData(0, 0, w, hh);
  let x0 = w; let y0 = hh; let x1 = -1; let y1 = -1;
  for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) {
    if (data[(y * w + x) * 4 + 3] < 12) continue;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 < 0) return null;
  const clear = data[3] < 12 || data[(w - 1) * 4 + 3] < 12;
  const out = canvasOf(x1 - x0 + 1, y1 - y0 + 1);
  out.getContext('2d').drawImage(cv, -x0, -y0);
  return { cv: out, clear };
}

/** The results to show: the ones about what is being made now. */
const shownOf = (s) => s.results.filter((r) => r.about === s.about);

/** One result: { id, kind, engine, blob, svg, url, iw, ih, name, cut }. cut is a sticker without its outline. */
async function resultFrom(kind, engine, { blob, svg = null, name = '' }) {
  const { img, url } = await decode(blob);
  const r = { id: crypto.randomUUID(), kind, engine, blob, svg, url, name, iw: img.naturalWidth, ih: img.naturalHeight };
  if (kind === 'sticker') {
    const cv = canvasOf(r.iw, r.ih);
    cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
    const t = trim(cv);
    if (!t) { URL.revokeObjectURL(url); throw new Error('Empty picture'); }
    r.cut = t.cv;
    r.clear = t.clear;
  }
  return r;
}

/** A sticker as it will be saved. One that filled its frame gets round corners. */
const stickerCanvas = (r, outline) => drawStill(r.cut, { shape: r.clear ? 'original' : 'rounded', outline, text: '' });

async function toBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(s);
}

/** A picture as OpenAI takes it: WebP, at most 1536 px on the long side. */
async function sourceData(src) {
  const { img, url } = await decode(src.blob);
  try {
    const k = Math.min(1, 1536 / Math.max(img.naturalWidth, img.naturalHeight));
    const cv = canvasOf(img.naturalWidth * k, img.naturalHeight * k);
    cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
    return { mediaType: 'image/webp', data: await toBase64(await toBlob(cv, 0.94)) };
  } finally { URL.revokeObjectURL(url); }
}

const shapeFor = (w, hh) => (w / hh > 1.2 ? 'wide' : w / hh < 0.84 ? 'tall' : 'square');

/** An image or sticker on a board as something to change. Its crop and rotation count. */
async function sourceFrom(it) {
  const res = await fetch(mediaUrl(it.file));
  if (!res.ok) throw new Error(`${it.file}: ${res.status}`);
  let blob = await res.blob();
  const svg = /\.svg$/i.test(it.file) ? await blob.text() : null;
  const turn = ((it.rotate || 0) % 360 + 360) % 360;
  if (!svg && (it.crop || turn)) {
    const { img, url } = await decode(blob);
    const c = it.crop || { x: 0, y: 0, w: img.naturalWidth, h: img.naturalHeight };
    const side = turn % 180 ? [c.h, c.w] : [c.w, c.h];
    const cv = canvasOf(...side);
    const g = cv.getContext('2d');
    g.translate(cv.width / 2, cv.height / 2);
    g.rotate((turn * Math.PI) / 180);
    g.drawImage(img, c.x, c.y, c.w, c.h, -c.w / 2, -c.h / 2, c.w, c.h);
    URL.revokeObjectURL(url);
    blob = await toBlob(cv, 0.94);
  }
  const { img, url } = await decode(blob);
  return { blob, svg: svg && svg.length < 40000 ? svg : null, url, own: true, shape: shapeFor(img.naturalWidth || 1, img.naturalHeight || 1) };
}

function setSource(s, src) {
  if (s.source && s.source.own) URL.revokeObjectURL(s.source.url);
  s.source = src;
  if (src) s.shape = src.shape;
}

function clearSession(kind) {
  const s = sessions[kind];
  if (s.job) s.job.dead = true;
  setSource(s, null);
  s.results.forEach((r) => URL.revokeObjectURL(r.url));
  sessions[kind] = blank();
}

// ---------- making them ----------

const redraw = (kind) => { if (current && current.kind === kind) current.draw(); };

async function make(kind) {
  const s = sessions[kind];
  const c = choices(kind);
  const text = s.prompt.trim();
  if (s.job || !text) return;
  const engine = s.source && !s.source.svg ? 'picture' : c.engine;
  const job = { left: c.count, count: c.count, engine, started: Date.now(), made: 0 };
  s.job = job;
  s.error = null;
  redraw(kind);
  const fail = (r) => { if (!job.dead) s.error = { text: (r && r.error) || 'Something went wrong.', setup: !!r && ['setup', 'auth', 'limit'].includes(r.code) }; };
  const got = async (parts) => {
    if (job.dead) return;
    try {
      const r = await resultFrom(kind, engine, parts);
      if (job.dead) { URL.revokeObjectURL(r.url); return; }
      r.about = s.about;
      s.results.unshift(r);
      if (!job.made++) s.picked = r.id;
      s.results.splice(KEEP).forEach((x) => { if (!s.source || s.source.url !== x.url) URL.revokeObjectURL(x.url); });
    } catch (err) { console.error('Generated picture', err); fail({ error: 'What came back couldn\'t be shown. Try again.' }); }
  };
  try {
    if (engine === 'draw') {
      const source = s.source && s.source.svg && s.source.svg.replace(/="([^"']*)"/g, "='$1'"); // the quotes it's asked to answer with
      const request = `<request>\n${text}\n</request>${source ? `\n\n<drawing>\n${source}\n</drawing>` : ''}`;
      await Promise.all(Array.from({ length: c.count }, async (_, take) => {
        const r = await runAi('draw', { text: request, options: { kind, shape: s.shape, style: c.style, take, change: !!source }, quiet: true, onError: fail });
        if (r) await got({ blob: new Blob([r.svg], { type: 'image/svg+xml' }), svg: r.svg, name: r.name });
        job.left--;
        if (!job.dead) redraw(kind);
      }));
    } else {
      const source = s.source ? await sourceData(s.source) : null;
      const r = await aiCall('x:ai:picture', { prompt: text, kind, style: c.style, shape: s.shape, quality: c.quality, count: c.count, source }, { quiet: true, onError: fail });
      for (const b64 of (r ? r.images : []).slice().reverse()) await got({ blob: new Blob([Uint8Array.from(atob(b64), (x) => x.charCodeAt(0))], { type: 'image/webp' }), name: text.length <= 60 ? text : '' });
    }
  } catch (err) { console.error(err); fail(null); }
  if (job.dead) return;
  s.job = null;
  if (s.error && job.made) s.error.text = `Not all of them worked out. ${s.error.text}`;
  redraw(kind);
  if (current && current.kind === kind) return;
  const reopen = { label: 'Open', onClick: () => (kind === 'image' ? newImage({ keep: true }) : newSticker({ keep: true })) };
  if (job.made) toast(job.made === 1 ? `Your ${NOUN[kind]} is ready.` : `Your ${NOUN[kind]}s are ready.`, 12000, reopen);
  else if (s.error) toast(s.error.text, 8000, s.error.setup ? { label: 'AI settings', onClick: openAiSettings } : reopen);
}

// ---------- the dialog ----------

/**
 * Opens the dialog. Resolves with { result, action }, or null when it was closed.
 *   uses     buttons for the picked result: [{ action, label }], the main one last
 *   prompt, source, shape   to start with; without them the last request is still there
 *   about    see blank(); keep: true goes on with whatever is there
 */
async function openMaker(kind, title, { uses, prompt = null, source = null, shape = null, about = 'new', keep = false } = {}) {
  if (current) current.close();
  await refreshAi().catch(() => {});
  if (!aiState()) return null;
  if (!aiReady() && !hasPictures()) { openAiSettings(); return null; }
  let s = sessions[kind];
  if (!s.job && !keep) {
    if (about !== s.about) { s.about = about; s.prompt = ''; s.picked = null; setSource(s, null); }
    if (source || (s.source && s.source.own) || prompt != null) setSource(s, source);
    if (prompt != null) s.prompt = prompt;
    if (shape) s.shape = shape;
    s.error = null;
  }
  const noun = NOUN[kind];
  let clock = null;
  const answer = await dialog(title, 'aip', (close) => {
    const input = h('textarea', { class: 'tt-prompt aip-prompt', maxlength: MAX_PROMPT, rows: 3, dir: 'auto', 'aria-label': `Describe the ${noun}` });
    input.value = s.prompt;
    input.addEventListener('input', () => { s.prompt = input.value; paintGo(); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); go(); } });
    const stage = h('div', { class: 'aip-stage' });
    const top = h('div', { class: 'aip-top' });
    const side = h('div', { class: 'aip-options' });
    const err = h('div', { class: 'aip-err', role: 'alert' });
    const cost = h('div', { class: 'aip-cost' });
    const goBtn = h('button', { class: 'btn primary aip-go', onclick: () => go() });
    const foot = h('div', { class: 'aip-foot' });

    const field = (label, ...kids) => h('div', { class: 'stm-field' }, h('span', { class: 'stm-label' }, label), kids);
    const radios = (label, cls, list, value, pick, disabled = () => false) => h('div', { class: cls, role: 'radiogroup', 'aria-label': label }, list.map(([id, text]) => h('button', {
      class: id === value ? 'on' : '', role: 'radio', 'aria-checked': String(id === value), disabled: disabled(id) || null, onclick: () => { pick(id); draw(); },
    }, text)));

    const engineNow = () => (s.source && !s.source.svg ? 'picture' : choices(kind).engine);
    const usable = () => (engineNow() === 'draw' ? aiReady() : hasPictures());

    async function go() {
      if (s.job) return;
      if (!s.prompt.trim()) { input.focus(); s.error = { text: s.source ? 'Say what to change first.' : `Describe the ${noun} first.` }; draw(); return; }
      if (!usable()) return;
      make(kind);
    }

    function estimate() {
      const c = choices(kind);
      const p = aiState().pictures;
      if (engineNow() === 'draw') return p.drawing == null ? null : p.drawing * c.count;
      return (p.costs[c.quality][s.shape] + (s.source ? 0.012 : 0)) * c.count;
    }

    function paintGo() {
      goBtn.disabled = !!s.job || !usable();
      goBtn.classList.toggle('primary', !shownOf(s).length); // one main button at a time
      goBtn.replaceChildren(...(s.job ? [h('span', { class: 'ai-spin', 'aria-hidden': 'true' }), 'Working'] : [icon('sparkles', 15), s.source ? 'Change it' : 'Generate']));
      const v = estimate();
      cost.textContent = !usable() ? '' : v == null ? 'No price is known for this model' : `Costs ${money(v)}`;
    }

    function paintTop() {
      input.placeholder = s.source ? 'What should change? For example: make it blue' : `Describe the ${noun}`;
      top.replaceChildren(...(s.source ? [h('div', { class: 'aip-source' },
        h('img', { src: s.source.url, alt: '' }), h('span', {}, `Changing this ${noun}`),
        iconBtn('x', `Start a new ${noun} instead`, () => { setSource(s, null); draw(); input.focus(); }))] : []));
    }

    function paintOptions() {
      const c = choices(kind);
      const engine = engineNow();
      const locked = !!s.source && !s.source.svg;
      const hint = !usable()
        ? h('div', { class: 'aip-hint' }, engine === 'draw' ? 'Drawings need a key for the chosen AI provider. ' : `${locked ? `Changing this ${noun}` : 'Real pictures'} needs an OpenAI key. Claude can't make pictures, only drawings. `,
          h('button', { class: 'ai-link', onclick: () => { close(); openAiSettings(); } }, 'Add a key'))
        : h('div', { class: 'aip-hint' }, engine === 'draw' ? `Made of simple shapes by ${providerName()}.${kind === 'image' ? ' Stays sharp at any size.' : ''}` : 'A detailed picture by OpenAI. Can take a minute or two.');
      side.replaceChildren(...[
        field('Made as', radios('Made as', 'tt-seg stm-shapes', [['draw', 'Drawing'], ['picture', 'Picture']], engine, (engineId) => { s.error = null; choose(kind, { engine: engineId }); }, (id) => locked && id === 'draw'), hint),
        field('Style', radios('Style', 'aip-styles', STYLES[kind], c.style, (style) => choose(kind, { style }))),
        kind === 'image' ? field('Shape', radios('Shape', 'tt-seg stm-shapes', SHAPES, s.shape, (v) => { s.shape = v; })) : null,
        engine === 'picture' ? field('Quality', radios('Quality', 'tt-seg stm-shapes', QUALITY, c.quality, (quality) => choose(kind, { quality }))) : null,
        field('How many', radios('How many', 'tt-seg stm-shapes', COUNTS.map((n) => [n, String(n)]), c.count, (count) => choose(kind, { count }))),
      ].filter(Boolean));
      err.replaceChildren(...(s.error ? [h('span', {}, s.error.text), s.error.setup ? h('button', { class: 'ai-link', onclick: () => { close(); openAiSettings(); } }, 'AI settings') : ''] : []));
      err.hidden = !s.error;
    }

    function tile(r) {
      const sel = r.id === s.picked;
      const b = h('button', {
        class: `aip-tile${sel ? ' on' : ''}`, type: 'button', 'aria-pressed': String(sel), 'aria-label': r.name || `Result, made as a ${r.engine === 'draw' ? 'drawing' : 'picture'}`, title: r.name || null,
        onclick: () => { s.picked = r.id; draw(); }, ondblclick: () => use(uses[uses.length - 1]),
      }, r.cut ? stickerCanvas(r, choices(kind).outline) : h('img', { src: r.url, alt: '', draggable: 'false' }));
      if (sel) b.append(h('span', { class: 'aip-check', 'aria-hidden': 'true' }, icon('check', 13)));
      return b;
    }

    function paintStage() {
      const wait = s.job ? s.job.left : 0;
      const shape = s.job ? s.shape : null;
      clearInterval(clock);
      const list = shownOf(s);
      const n = list.length + wait;
      stage.classList.toggle('one', n === 1);
      if (!n) {
        stage.replaceChildren(h('div', { class: 'aip-empty' }, icon(kind === 'image' ? 'image-plus' : 'sticker', 26),
          h('div', {}, s.source ? 'The changed version shows up here. The original stays as it is until you decide.' : `Describe ${kind === 'image' ? 'an image' : 'a sticker'}, or start from one of these:`),
          s.source ? '' : h('div', { class: 'gen-chips' }, EXAMPLES[kind].map((t) => h('button', { type: 'button', class: 'gen-chip', onclick: () => { input.value = t; s.prompt = t; s.error = null; draw(); input.focus(); } }, t)))));
        return;
      }
      const secs = h('span', { class: 'aip-secs' });
      const tick = () => { if (s.job) secs.textContent = `${Math.round((Date.now() - s.job.started) / 1000)} s`; };
      stage.replaceChildren(
        ...Array.from({ length: wait }, (_, i) => h('div', { class: `aip-tile aip-wait s-${kind === 'image' ? shape : 'square'}`, role: i ? null : 'status' },
          h('span', { class: 'ai-spin', 'aria-hidden': 'true' }), i ? '' : h('span', {}, s.job.engine === 'draw' ? 'Drawing' : 'Making it'), i ? '' : secs)),
        ...list.map(tile));
      if (wait) { tick(); clock = setInterval(tick, 1000); }
    }

    function paintFoot() {
      const r = shownOf(s).find((x) => x.id === s.picked);
      foot.classList.toggle('off', !r); // keeps its room, so the dialog doesn't jump
      if (!r) { foot.replaceChildren(); return; }
      const kids = [];
      if (kind === 'sticker') {
        const box = h('input', { type: 'checkbox' });
        box.checked = choices(kind).outline;
        box.addEventListener('change', () => { choose(kind, { outline: box.checked }); draw(); });
        kids.push(h('label', { class: 'tt-check' }, box, 'White outline'));
      }
      kids.push(h('span', { class: 'ip-gap' }), h('button', {
        class: 'btn', disabled: !!s.job || null, onclick: () => {
          setSource(s, { blob: r.blob, svg: r.svg && r.svg.length < 40000 ? r.svg : null, url: r.url, own: false, shape: shapeFor(r.iw, r.ih) });
          s.prompt = ''; input.value = ''; s.error = null; draw(); input.focus();
        },
      }, icon('pencil', 14), 'Change this one'));
      uses.forEach((u, i) => kids.push(h('button', { class: `btn${i === uses.length - 1 ? ' primary' : ''}`, onclick: () => use(u) }, u.label)));
      foot.replaceChildren(...kids);
    }

    let busy = false;
    async function use(u) {
      const r = s.results.find((x) => x.id === s.picked);
      if (!r || busy) return;
      busy = true;
      try {
        let out;
        if (kind === 'sticker') {
          const cv = stickerCanvas(r, choices(kind).outline);
          out = { file: await save(await toBlob(cv), 'webp'), kind: 'still', iw: cv.width, ih: cv.height, shape: 'original', name: r.name };
        } else {
          out = { file: await save(r.blob, r.svg ? 'svg' : 'webp'), iw: r.iw, ih: r.ih, name: r.name };
        }
        s.prompt = ''; setSource(s, null); // the next one starts fresh; the other results stay
        close({ result: out, action: u.action });
      } catch (e) { console.error(e); toast(`Couldn't save the ${noun}.`); } finally { busy = false; }
    }

    function draw() {
      if (s !== sessions[kind]) s = sessions[kind];
      const at = document.activeElement;
      const label = at && box.contains(at) && at.closest('[role=radiogroup]') ? [at.closest('[role=radiogroup]').getAttribute('aria-label'), at.textContent] : null;
      const y = stage.scrollTop;
      paintTop(); paintOptions(); paintStage(); paintFoot(); paintGo();
      stage.scrollTop = y;
      // Redrawing the choices must not lose the keyboard's place in them.
      if (label) { const b = [...side.querySelectorAll(`[aria-label="${label[0]}"] button`)].find((x) => x.textContent === label[1]); if (b) b.focus(); }
    }

    const box = h('div', { class: 'aip-cols' }, stage,
      h('div', { class: 'aip-side' }, top, input, side, err, h('div', { class: 'aip-run' }, cost, goBtn)));
    current = { kind, draw, close };
    draw();
    return { nodes: [box, foot], focus: input };
  });
  clearInterval(clock);
  if (current && current.kind === kind) current = null;
  if (sessions[kind].job) toast(`Still working on your ${noun}. You'll be told when it's ready.`);
  return answer;
}

// ---------- putting them to use ----------

const allowed = () => {
  if (aiFeatureOn('draw')) return true;
  toast('Generating images is turned off in AI settings.', 6000, { label: 'AI settings', onClick: openAiSettings });
  return false;
};

const imageItem = (r) => newItem('image', { file: r.file, iw: r.iw, ih: r.ih, w: Math.min(r.iw, r.ih > r.iw ? 320 : 420) });
const toVault = (r) => addToVault(r, { name: r.name });

/** Puts items on the open board: after the line that was being edited, or in the middle of the canvas. */
function drop(items, line) {
  if (!api.board()) return;
  if (line && line.isConnected) line.focus({ preventScroll: true });
  const v = document.getElementById('view').getBoundingClientRect();
  api.insertItems(items, api.mode() === 'space' ? { x: v.left + v.width / 2, y: v.top + v.height / 2 - 120 } : undefined);
}

const lineNow = () => { const a = document.activeElement; return a && a.closest('.tidy .blk') ? a : null; };

async function newImage({ keep = false } = {}) {
  if (!allowed() || !api.board()) return;
  const line = lineNow();
  const a = await openMaker('image', 'Generate an image', { keep, uses: [{ action: 'add', label: 'Add to board' }] });
  if (a) drop([imageItem(a.result)], line);
}

const stickerUses = () => [{ action: 'save', label: 'Save to stickers' }, ...(api.board() ? [{ action: 'add', label: 'Save and add to board' }] : [])];

async function newSticker({ keep = false } = {}) {
  if (!allowed()) return;
  const line = lineNow();
  const a = await openMaker('sticker', 'Generate a sticker', { keep, uses: stickerUses() });
  if (!a) return;
  const s = toVault(a.result);
  if (a.action === 'add') drop([itemFrom(s)], line); else toast('Sticker saved');
}

/** For the sticker panel. Resolves with { sticker, add }, or null. */
export async function stickerForVault(group) {
  if (!allowed()) return null;
  const a = await openMaker('sticker', 'Generate a sticker', { uses: stickerUses() });
  if (!a) return null;
  return { sticker: addToVault(a.result, { name: a.result.name, group }), add: a.action === 'add' };
}

/** For the cover picker. Resolves with the name of a media file, or null. */
export async function imageForCover() {
  if (!allowed()) return null;
  const a = await openMaker('image', 'Generate a cover', { shape: 'wide', about: 'cover', uses: [{ action: 'cover', label: 'Use as cover' }] });
  return a ? a.result.file : null;
}

export const picturesOn = () => !!aiState() && aiFeatureOn('draw');

/** An image for some notes, placed after them. */
async function illustrate(items, info) {
  const text = (info.part ? info.part.mid.text : sourceText(items)).replace(/\s+/g, ' ').trim().slice(0, 1500);
  const held = holdItems(items);
  const a = await openMaker('image', 'Illustrate this note', { prompt: `An image that goes with this note: ${text}`, about: items[0].id, uses: [{ action: 'add', label: 'Add to board' }] });
  const now = a && held();
  if (!now) return;
  const order = now.items.slice().sort((x, y) => now.board.items.indexOf(x) - now.board.items.indexOf(y));
  const last = api.mode() === 'space' ? order.reduce((x, y) => ((y.y || 0) + (y.h || 0) > (x.y || 0) + (x.h || 0) ? y : x)) : order[order.length - 1];
  place(now.board, [imageItem(a.result)], { after: last });
  api.change();
  api.rerender();
  undoToast('Added the image');
}

/** Changes an image or sticker on the board, in its place or as a new one. */
async function change(it) {
  const kind = it.type === 'sticker' ? 'sticker' : 'image';
  const held = holdItems([it]);
  let source;
  try { source = await sourceFrom(it); } catch (err) { console.error(err); toast(`This ${kind} couldn't be read.`); return; }
  const a = await openMaker(kind, `Change this ${kind}`, { prompt: '', source, about: it.file, uses: [{ action: 'add', label: 'Add as a new one' }, { action: 'replace', label: 'Replace' }] });
  const now = a && held();
  if (!now) return;
  const [live] = now.items;
  const { result: r } = a;
  if (a.action === 'add') {
    place(now.board, [kind === 'sticker' ? itemFrom(r) : imageItem(r)], { after: live });
  } else if (kind === 'sticker') {
    const long = Math.max(live.w || 180, (live.w || 180) / ratioOf(live));
    for (const k of ['poster', 'sound']) delete live[k];
    Object.assign(live, stickerFields(r), { w: Math.round(r.iw >= r.ih ? long : (long * r.iw) / r.ih) });
  } else {
    for (const k of ['crop', 'rotate', 'dpr']) delete live[k];
    Object.assign(live, { file: r.file, iw: r.iw, ih: r.ih });
  }
  delete live.h;
  api.change();
  api.rerender();
  undoToast(a.action === 'add' ? 'Added the new one' : 'Replaced');
}

// ---------- setup ----------

export function setup() {
  const entry = (id, label, ic, kw, kind) => registerInsert({
    id, label, icon: ic, kw,
    get slash() { return picturesOn(); },
    get toolbar() { return picturesOn(); },
    run: async () => {
      const a = await (kind === 'image'
        ? openMaker('image', 'Generate an image', { uses: [{ action: 'add', label: 'Add to board' }] })
        : openMaker('sticker', 'Generate a sticker', { uses: [{ action: 'add', label: 'Save and add to board' }] }));
      if (!a) return [];
      return [kind === 'image' ? imageItem(a.result) : itemFrom(toVault(a.result))];
    },
  });
  entry('ai-image', 'Generate image', 'image-plus', 'imagine picture photo art illustration draw create', 'image');
  entry('ai-sticker', 'Generate sticker', 'sticker', 'stickerize emoji draw create make', 'sticker');
  registerCommand({ id: 'ai.image', label: 'Generate an image', icon: 'image-plus', run: () => newImage() });
  registerCommand({ id: 'ai.sticker', label: 'Generate a sticker', icon: 'sticker', run: () => newSticker() });
  registerAiAction({ key: 'draw', label: 'Illustrate', icon: 'image-plus', order: 28, when: (items) => isTextual(items) && items.some((it) => itemText(it).trim()), run: illustrate });
  registerAiAction({
    key: 'draw', label: 'Change with AI', icon: 'wand-sparkles', order: 89, parts: false, run: (items) => change(items[0]),
    when: (items) => items.length === 1 && !!items[0].file && (items[0].type === 'image' || (items[0].type === 'sticker' && (items[0].kind || 'still') === 'still')),
  });
  // Requests can hold text from a board that was just put away.
  on('board:locked', () => { if (current) current.close(); Object.keys(sessions).forEach(clearSession); });
}
