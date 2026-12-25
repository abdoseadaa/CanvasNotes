// "Linked from" under a page: boards that link to this one, and boards that
// mention its title without a link. Tidy shows it below the page, Space behind
// a button in the top bar. main/features/backlinks.js keeps the index.

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, registerCommand, viewIcon } from '../api.js';
import { toast, closeMenu } from '../ui.js';
import { flush } from '../store.js';
import { contentSegs, toStored, setRich } from '../rich.js';
import { editBoard } from '../other-board.js';
import { boardIconEl } from './boardlook.js';

const OPEN_KEY = 'cn.backlinks.open';
let data = { board: null, links: [], mentions: [] };
let section = null; // the element under the Tidy page
let topBtn = null;
let pop = null;
let showMentions = false;
let asked = 0;

const isOpen = () => localStorage.getItem(OPEN_KEY) !== '0';
const total = () => data.links.length + data.mentions.length;
const meta = (id) => api.library().boards.find((b) => b.id === id);

// ---------- data ----------

async function refresh() {
  const b = api.board();
  if (!b) return;
  const token = ++asked;
  let r;
  try { r = await window.cn.invoke('x:backlinks:get', { id: b.id, title: b.title || '' }); } catch (err) { console.error(err); return; }
  const now = api.board();
  if (token !== asked || !now || now.id !== b.id) return;
  // The index can be a moment behind the library (e.g. a board just moved to the trash).
  data = { board: b.id, links: r.links.filter((x) => meta(x.id)), mentions: r.mentions.filter((x) => meta(x.id)) };
  paint();
}

let timer = null;
function refreshSoon(ms = 400) {
  clearTimeout(timer);
  timer = setTimeout(refresh, ms);
}

// ---------- linking a mention ----------

const MARKS = /\p{M}/gu;
/** Lower-case, accent-free copy of s with a map back to its positions, as the search index does. */
function norm(s) {
  let n = '';
  const map = [];
  for (let i = 0; i < s.length;) {
    const ch = String.fromCodePoint(s.codePointAt(i));
    const out = ch.normalize('NFD').replace(MARKS, '').toLowerCase();
    for (let k = 0; k < out.length; k++) map.push(i);
    n += out;
    i += ch.length;
  }
  map.push(s.length);
  return { n, map };
}

const WORD = /[\p{L}\p{N}]/u;
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

/** Turns the first mention of `title` in a rich-text field into a board link. Returns true if it did. */
function linkIn(field, id, title) {
  const t = norm(title.trim()).n;
  const segs = contentSegs(field.html, field.text);
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (s.t !== 'text') continue;
    const { n, map } = norm(s.text);
    for (let at = n.indexOf(t); at >= 0; at = n.indexOf(t, at + 1)) {
      const free = (edge, next) => !WORD.test(edge) || !WORD.test(next || ' ') || NO_SPACES.test(edge);
      if (!free(t[0], n[at - 1]) || !free(t[t.length - 1], n[at + t.length])) continue;
      const a = map[at];
      const b = map[at + t.length];
      segs.splice(i, 1, { ...s, text: s.text.slice(0, a) }, { t: 'board', id, title: title.trim() }, { ...s, text: s.text.slice(b) });
      setRich(field, toStored(segs.filter((x) => x.t !== 'text' || x.text)));
      return true;
    }
  }
  return false;
}

const fieldsOf = (it) => (it.type === 'checklist' ? it.rows || [] : [it]);

async function linkMention(m) {
  const target = api.board();
  if (!target) return;
  const { id } = target;
  const title = target.title || '';
  let undo = null;
  const done = await editBoard(m.id, (b) => {
    for (const hit of m.items) {
      const it = b.items.find((x) => x.id === hit.id);
      for (const [k, f] of (it ? fieldsOf(it) : []).entries()) {
        const old = { text: f.text, html: f.html };
        if (!linkIn(f, id, title)) continue;
        undo = { item: it.id, k, old, now: f.html };
        return true;
      }
    }
    return false;
  });
  if (!done) { toast('That mention couldn\'t be linked. Open it to add the link yourself.'); refreshSoon(0); return; }
  toast(`Linked from "${m.title || 'Untitled'}"`, 6000, {
    label: 'Undo',
    onClick: async () => {
      const back = await editBoard(m.id, (b) => {
        const it = b.items.find((x) => x.id === undo.item);
        const f = it && fieldsOf(it)[undo.k];
        if (!f || f.html !== undo.now) return false;
        setRich(f, undo.old);
        return true;
      });
      if (!back) toast('That note has changed since, so the link was left in place.');
      refreshSoon(0);
    },
  });
  refresh();
}

// ---------- drawing ----------

function group(b, mention) {
  const m = meta(b.id);
  const title = (m && m.title) || b.title || 'Untitled';
  const go = (item) => { closePop(); api.openBoard(b.id, { reveal: item }); };
  return h('div', { class: 'bl-group' },
    h('div', { class: 'bl-head' },
      h('button', { class: 'bl-title', onclick: () => go(b.items[0].id) }, boardIconEl(m && m.icon, 15, viewIcon(m && m.mode)), h('span', {}, title)),
      mention ? h('button', { class: 'bl-link', title: 'Turn the mention into a link to this board', onclick: () => linkMention(b) }, icon('link-2', 13), 'Link') : null),
    b.items.map((it) => h('button', { class: 'bl-line', onclick: () => go(it.id) }, it.context || 'Link')));
}

function lists() {
  const kids = [];
  if (data.links.length) kids.push(...data.links.map((b) => group(b, false)));
  if (data.mentions.length) {
    const n = data.mentions.length;
    const open = showMentions || !data.links.length;
    if (data.links.length) {
      kids.push(h('button', { class: `bl-toggle bl-sub${open ? ' open' : ''}`, 'aria-expanded': String(open), onclick: () => { showMentions = !showMentions; paint(); } },
        icon('chevron-right', 13), 'Mentioned but not linked', h('span', { class: 'bl-count' }, String(n))));
    }
    if (open) kids.push(...data.mentions.map((b) => group(b, true)));
  }
  return kids;
}

function paint() {
  const b = api.board();
  const fresh = !!b && data.board === b.id;
  const n = fresh ? total() : 0;
  if (topBtn) {
    topBtn.hidden = !n || api.mode() === 'tidy';
    topBtn.querySelector('span').textContent = String(n);
  }
  if (pop) { if (n) pop.body.replaceChildren(...lists()); else closePop(); }
  if (!section) return;
  section.hidden = !n;
  if (!n) { section.replaceChildren(); return; }
  const open = isOpen();
  section.replaceChildren(h('div', { class: 'bl-in' },
    h('button', {
      class: `bl-toggle${open ? ' open' : ''}`, 'aria-expanded': String(open),
      onclick: () => { localStorage.setItem(OPEN_KEY, open ? '0' : '1'); paint(); },
    }, icon('chevron-right', 13), data.links.length ? 'Linked from' : 'Mentioned but not linked', h('span', { class: 'bl-count' }, String(data.links.length || data.mentions.length))),
    open ? h('div', { class: 'bl-list' }, lists()) : null));
}

function closePop() {
  if (!pop) return;
  document.removeEventListener('pointerdown', pop.off, true);
  document.removeEventListener('keydown', pop.key, true);
  pop.el.remove();
  pop = null;
}

function openPop(anchor) {
  closeMenu();
  if (pop) { closePop(); return; }
  const body = h('div', { class: 'bl-list' });
  const el = h('div', { class: 'popover bl-pop', role: 'dialog', 'aria-label': 'Boards that link here' },
    h('div', { class: 'pop-title' }, data.links.length ? 'Linked from' : 'Mentioned but not linked'), body);
  document.body.append(el);
  const off = (e) => { if (!el.contains(e.target) && !anchor.contains(e.target)) closePop(); };
  const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePop(); } };
  setTimeout(() => document.addEventListener('pointerdown', off, true));
  document.addEventListener('keydown', key, true);
  pop = { el, body, off, key };
  paint();
  const r = anchor.getBoundingClientRect();
  el.style.left = `${Math.round(Math.max(8, Math.min(r.right - el.offsetWidth, innerWidth - el.offsetWidth - 8)))}px`;
  el.style.top = `${Math.round(r.bottom + 6)}px`;
}

async function show() {
  await flush();
  await refresh();
  if (!total()) { toast('No other board links here or mentions this title.'); return; }
  if (api.mode() !== 'tidy') { if (!pop) openPop(topBtn); return; }
  localStorage.setItem(OPEN_KEY, '1');
  paint();
  if (section) section.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

// ---------- setup ----------

export function setup() {
  const tools = document.querySelector('#topbar-tools');
  if (tools) {
    topBtn = h('button', { class: 'ibtn bl-top', id: 'backlinks-btn', title: 'Boards that link here', 'aria-label': 'Boards that link here', hidden: true, onclick: () => openPop(topBtn) }, icon('link-2', 16), h('span', {}));
    tools.append(topBtn);
  }
  on('view:rendered', ({ mode, board }) => {
    closePop();
    section = null;
    if (mode === 'tidy') {
      const scroller = document.querySelector('#view .tidy-scroll');
      if (scroller) { section = h('section', { class: 'backlinks', 'aria-label': 'Linked from', hidden: true }); scroller.append(section); }
    }
    if (data.board !== board.id) showMentions = false;
    paint();
  });
  let title = null;
  on('board:opened', (b) => { title = b.title; refreshSoon(0); });
  on('board:changed', (b) => { if (b.title !== title) { title = b.title; refreshSoon(700); } });
  on('board:trashed', () => refreshSoon());
  on('board:locked', () => { closePop(); section = null; paint(); });
  window.cn.on('x:backlinks:changed', (ids) => {
    const b = api.board();
    if (b && Array.isArray(ids) && ids.some((id) => id !== b.id)) refreshSoon();
  });
  registerCommand({ id: 'backlinks.show', label: 'Show links to this board', icon: 'link-2', run: show });
}
