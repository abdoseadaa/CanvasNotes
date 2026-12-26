// Web page embeds: a live page in a card.
//
// An embed item: { type: 'embed', url, title, height, autoload }. Nothing loads
// until the card's button is pressed, unless `autoload` is set on it. (Not `auto`:
// that means Space may place the card.) On a board others can write on, `autoload`
// does nothing: someone else could make everyone open a page. The page runs
// in a sandboxed frame: it can't move the app window, start downloads or reach
// the app (main/features/embed.js and main.js have the other half of this).
// Export shows a link card in its place.

import { h, iconBtn } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, registerInsert, registerCommand, registerItemActions } from '../api.js';
import { newItem, hostOf } from '../model.js';
import { openMenu, toast } from '../ui.js';
import { embedAddress, parseEmbed, MAPS_HINT } from '../embed-url.js';
import { askWeb, boardRect } from '../web-prompt.js';
import { heightGrip } from '../height-grip.js';
import { othersWrite } from '../shared-boards.js';

const MIN_H = 160;
const heightOf = (it) => Math.max(MIN_H, Math.min(1400, Math.round(+it.height) || 420));

// No allow-top-navigation and no allow-downloads. Popups are always turned down
// by the app, which offers to open the link in the browser instead.
const SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups';

/** Cards loaded since this board was opened, so a redraw doesn't unload them. With the address: another one needs another press. */
const loaded = new Set();
const keyOf = (it) => `${it.id} ${it.url}`;
/** The hidden export page never loads embeds. */
const exporting = () => document.body.classList.contains('xp');

/** The sandboxed frame for an https address. */
export function embedFrame(src, title) {
  if (!/^https:\/\//i.test(src)) throw new Error('Embeds need an https address');
  return h('iframe', { sandbox: SANDBOX, allow: 'fullscreen', referrerpolicy: 'no-referrer', title, src });
}

/** Edits a card's name in place of its title. save(name) runs when it changed. */
export function nameField(title, value, placeholder, save) {
  const input = h('input', { class: 'em-rename', value: value || '', placeholder, maxlength: '160', 'aria-label': 'Card name' });
  let ended = false; // taking the field away also blurs it
  const end = (keep) => {
    if (ended) return;
    ended = true;
    const v = input.value.trim();
    input.replaceWith(title);
    if (keep && v !== (value || '')) save(v);
  };
  input.addEventListener('blur', () => end(true));
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') end(true);
    if (e.key === 'Escape') end(false);
  });
  title.replaceWith(input);
  input.focus();
}

export function embedWidget(it, c) {
  const addr = embedAddress(it.url);
  const host = hostOf(it.url) || String(it.url || '');
  const name = () => String(it.title || '').trim() || (addr && addr.site) || host;
  const open = () => { if (it.url) window.cn.openExternal(it.url); };
  const shared = () => othersWrite(api.openId());
  let turn = 0; // drops answers from an earlier attempt

  const stage = h('div', { class: 'em-stage' });
  const reload = iconBtn('refresh-cw', 'Reload page', () => load());
  const more = iconBtn('ellipsis', 'Page options', () => {
    const r = more.getBoundingClientRect();
    openMenu({ x: r.left, y: r.bottom + 4, flipY: r.top }, [
      ...(shared() ? [] : [{ label: 'Load automatically', icon: it.autoload ? 'square-check' : 'square', onClick: toggleAuto }]),
      { label: 'Rename', icon: 'pencil', onClick: rename },
      { label: 'Copy link', icon: 'copy', onClick: () => navigator.clipboard.writeText(it.url).then(() => toast('Link copied', 1600), () => toast('Couldn\'t copy the link.')) },
      { label: 'Turn into a link card', icon: 'link', onClick: toLink },
    ]);
  });
  const title = h('span', { class: 'em-title', title: it.url }, name());
  const head = h('div', { class: 'em-head' }, icon('globe', 14), title, h('span', { class: 'em-host' }, name() === host ? '' : host),
    reload, iconBtn('external-link', 'Open in browser', open), more);
  const box = h('div', { class: 'card embed' }, head, stage);

  function toggleAuto() {
    if (it.autoload) delete it.autoload; else it.autoload = true;
    c.change();
    if (it.autoload && !stage.querySelector('iframe')) load();
  }

  const rename = () => nameField(title, it.title, name(), (v) => { if (v) it.title = v; else delete it.title; title.textContent = name(); c.change(); });

  function toLink() {
    if (!api.board() || !api.board().items.includes(it)) return;
    loaded.delete(keyOf(it));
    it.type = 'link';
    for (const k of ['height', 'autoload', 'h']) delete it[k];
    c.change();
    api.rerender();
  }

  const msg = (...kids) => stage.replaceChildren(h('div', { class: 'em-msg' }, ...kids));

  function idle() {
    turn++;
    reload.hidden = true;
    msg(h('button', { class: 'btn', onclick: load }, icon('play', 15), 'Load page'), h('div', { class: 'em-sub em-url' }, addr ? addr.src : it.url));
  }

  function failed(text, retry = false) {
    reload.hidden = true;
    msg(h('div', { class: 'em-big' }, text), h('div', { class: 'em-row' },
      retry ? h('button', { class: 'btn', onclick: load }, icon('refresh-cw', 15), 'Try again') : h('button', { class: 'btn', onclick: toLink }, icon('link', 15), 'Use a link card'),
      h('button', { class: 'btn', onclick: open }, icon('external-link', 15), 'Open in browser')));
  }

  async function load() {
    if (!addr) { failed('This address can\'t be shown here.'); return; }
    const mine = ++turn;
    const auto = !!it.autoload && !shared(); // nobody pressed anything (see busy() in sync.js)
    if (!auto) loaded.add(keyOf(it));
    msg(h('div', { class: 'em-sub' }, `Loading ${hostOf(addr.src)}…`));
    let r;
    try { r = await window.cn.invoke('x:embed:check', addr.src); } catch { r = { ok: false, error: 'That page couldn\'t be checked.', why: 'offline' }; }
    if (mine !== turn || !box.isConnected) return;
    if (!r.ok) {
      loaded.delete(keyOf(it));
      failed(/google\.[a-z.]+\/maps/.test(addr.src) && r.why === 'refused' ? `This map can't be shown in a card. ${MAPS_HINT}` : r.error, ['offline', 'timeout'].includes(r.why));
      return;
    }
    reload.hidden = false;
    const f = embedFrame(addr.src, name());
    if (auto) f.dataset.auto = '1';
    stage.replaceChildren(f);
  }

  if (exporting()) {
    // Images and PDFs get a plain link card.
    return h('div', { class: 'card embed em-link' }, icon('globe', 16), h('div', {}, h('div', { class: 'em-title' }, name()), h('div', { class: 'em-sub' }, it.url)));
  }
  box.cnBlocked = (url, error) => {
    const f = stage.querySelector('iframe');
    if (!f || f.src !== url) return;
    turn++;
    loaded.delete(keyOf(it));
    failed(error);
  };
  box.cnLayout = () => { box.style.height = `${heightOf(it)}px`; };
  box.cnLayout();
  if (c.mode === 'tidy') box.append(heightGrip(it, c, { min: MIN_H, onSize: box.cnLayout }));
  idle();
  if ((it.autoload && !shared()) || loaded.has(keyOf(it))) queueMicrotask(() => { if (box.isConnected) load(); });
  box.cnDestroy = () => { turn++; stage.replaceChildren(); };
  return box;
}

const newEmbed = (url, props = {}) => newItem('embed', { url, ...props });

/** Asks for an address; resolves with the new item, or null. */
async function askEmbed(rect, side) {
  const r = await askWeb(rect, {
    side, title: 'Embed a web page', button: 'Embed', parse: parseEmbed,
    hint: 'A page address, a share link from Figma, Google Docs, CodePen, Spotify or Loom, or a site\'s embed code. Many sites don\'t allow embedding.',
  });
  if (!r) return null;
  if (r.video) return newItem('video', r.video);
  const it = newEmbed(r.url);
  loaded.add(keyOf(it)); // you just asked for this page, so it loads right away
  return it;
}

/** A link card becomes an embed in the same place. */
function linkToEmbed(it) {
  const r = parseEmbed(it.url);
  if (r.error) { toast(r.error, 7000); return; }
  if (r.video || !api.board() || !api.board().items.includes(it)) return;
  it.type = 'embed';
  it.url = r.url;
  it.w = Math.max(it.w || 0, 480);
  it.height = 420;
  for (const k of ['kind', 'desc', 'site', 'icon', 'file', 'iw', 'ih', 'layout', 'fetched', 'h']) delete it[k];
  loaded.add(keyOf(it));
  api.change();
  api.rerender();
}

export const isLinkCard = (it) => (it.type === 'link' || (it.type === 'video' && it.kind === 'link')) && /^https?:/i.test(it.url || '');

/** A framed page wants a new window. Asked at most every few seconds, so a page can't flood the app. */
let asked = 0;
function popup(url) {
  if (Date.now() - asked < 3000 || typeof url !== 'string' || !/^https?:\/\//i.test(url)) return;
  asked = Date.now();
  toast(`Open ${hostOf(url)} in your browser?`, 7000, { label: 'Open', onClick: () => window.cn.openExternal(url) });
}

/** Frames would swallow what is dropped on them, so they step aside while anything is dragged. */
function letDropsThrough() {
  let timer = 0;
  const end = () => { clearTimeout(timer); document.body.classList.remove('drag-over'); };
  const on = () => { document.body.classList.add('drag-over'); clearTimeout(timer); timer = setTimeout(end, 700); }; // dragover repeats while it lasts
  document.addEventListener('dragenter', on, true);
  document.addEventListener('dragover', on, true);
  for (const t of ['drop', 'dragend']) document.addEventListener(t, end, true);
}

export function setup() {
  letDropsThrough();
  window.cn.on('x:embed:popup', popup);
  window.cn.on('x:embed:blocked', ({ url, error }) => {
    for (const el of document.querySelectorAll('.embed')) if (el.cnBlocked) el.cnBlocked(url, error);
  });
  // A middle click on one of the app's own links goes straight to the browser.
  document.addEventListener('auxclick', (e) => {
    const a = e.button === 1 && e.target.closest && e.target.closest('a[href]');
    if (a && /^https?:/i.test(a.href)) { e.preventDefault(); window.cn.openExternal(a.href); }
  });
  // Reopening a board starts with nothing loaded.
  on('board:opened', () => loaded.clear());
  registerInsert({
    id: 'embed', label: 'Embed a web page', icon: 'app-window', kw: 'embed iframe live website figma google docs codepen spotify loom map',
    run: async ({ rect, mode }) => { const it = await askEmbed(rect, mode === 'space' ? 'right' : 'below'); return it ? [it] : null; },
  });
  registerCommand({
    id: 'embed.add', label: 'Embed a web page', icon: 'app-window',
    run: async () => { const at = boardRect(); const it = await askEmbed(at); if (it) api.insertItems([it], at.center); },
  });
  // Shown under the clipper's "Web page" heading (features/clipper.js registers first).
  registerItemActions((items) => (items.length === 1 && isLinkCard(items[0]) && !parseEmbed(items[0].url).video ? [
    { label: 'Show the live page', icon: 'app-window', onClick: () => linkToEmbed(items[0]) },
  ] : []));
}
