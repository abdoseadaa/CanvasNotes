// Reactions on shared boards: anyone who has the board can react to anything on
// it, and everyone sees who did. They live on the server and not in the board
// (x:sync:reactions), so people who can only view react too, and no board
// changes because of one.
//
// The pills are the last child of a row in Tidy and of a card in Space. The
// views know nothing of them: this module puts them there whenever a row or a
// card appears.

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, registerItemActions } from '../api.js';
import { flush, isUnsaved } from '../store.js';
import { placeFloating, toast } from '../ui.js';
import { othersWrite } from '../shared-boards.js';
import { KINDS, kindOf, mineOn, namesOf, readReactions, summary, whoReacted, withMine } from '../reactions-core.js';
import { call, problem } from './sync.js';

const EMPTY = readReactions(null);
const known = new Map(); // board id -> its reactions, as far as this PC heard
const sending = new Map(); // board:item -> the last answer on its way
let watching = false;

const $view = () => document.getElementById('view');
const dataOf = (id) => known.get(id) || EMPTY;
/** The board on screen, if there is anyone to react for. */
const shared = () => { const b = api.board(); return b && othersWrite(b.id) ? b : null; };

// ---------- getting them ----------

let asking = null;
let again = false;
async function load() {
  const b = shared();
  if (!b) return;
  if (asking) { again = true; return; }
  asking = b.id;
  const r = await call('reactions', b.id);
  asking = null;
  // Without an answer the last ones stay. While a reaction of one's own is on its way this answer may not have it.
  if (r.ok && !sending.size) { known.set(b.id, readReactions(r.value)); paint(); }
  if (again || (r.ok && sending.size)) { again = false; soon(400); }
}
let timer = null;
const soon = (ms = 150) => { clearTimeout(timer); timer = setTimeout(load, ms); };

/** Reacts, changes the reaction, or takes it back when it's the same one. */
async function react(item, kind) {
  const b = shared();
  if (!b) return;
  const { id } = b;
  const before = dataOf(id);
  if (!before.me) { toast('Reactions need a connection to the server.', 3000); soon(0); return; }
  const next = mineOn(before, item) === kind ? null : kind;
  known.set(id, withMine(before, item, next));
  paint();
  const key = `${id}:${item}`;
  // One after the other, so the last press wins.
  const mine = (sending.get(key) || Promise.resolve()).then(async () => {
    if (isUnsaved(id)) await flush(); // the server has to know what it is about
    return call('react', id, item, next);
  });
  sending.set(key, mine);
  const r = await mine;
  const last = sending.get(key) === mine;
  if (last) sending.delete(key);
  if (r.ok) return;
  if (last) { known.set(id, withMine(dataOf(id), item, mineOn(before, item))); paint(); }
  toast(r.code === 'no-item' ? 'That isn\'t on the board any more.' : problem(r), 4000);
  soon(0);
}

// ---------- pills ----------

const emoji = (kind) => h('span', { class: 'rx-e', 'aria-hidden': 'true' }, kindOf(kind).emoji);
/** Neither a click nor a drag on the pills is one on the item. */
const own = (el) => { for (const t of ['pointerdown', 'mousedown', 'dblclick', 'click']) el.addEventListener(t, (e) => e.stopPropagation()); return el; };

function draw(box, item, data) {
  const list = summary(data, item);
  const key = JSON.stringify(list);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.classList.toggle('has', list.length > 0);
  const had = box.contains(document.activeElement) ? document.activeElement.dataset.kind || 'add' : null;
  hideTip();
  const add = h('button', { class: 'rx-add', 'data-kind': 'add', title: 'React', 'aria-label': 'React', 'aria-haspopup': 'dialog', onclick: () => openPicker(add, item) }, icon('smile-plus', 15));
  box.replaceChildren(...list.map((x) => {
    const pill = h('button', {
      class: `rx-pill${x.mine ? ' mine' : ''}`, 'data-kind': x.kind, 'aria-pressed': String(x.mine),
      'aria-label': `${kindOf(x.kind).label}, ${x.n}: ${namesOf(data, x.who)}`, onclick: () => react(item, x.kind),
    }, emoji(x.kind), h('span', { class: 'rx-n' }, String(x.n)));
    pill.addEventListener('pointerenter', () => tipSoon(pill, x));
    pill.addEventListener('focus', () => { if (pill.matches(':focus-visible')) tipSoon(pill, x); });
    for (const t of ['pointerleave', 'blur']) pill.addEventListener(t, hideTip);
    return pill;
  }), add);
  if (had) (box.querySelector(`[data-kind="${had}"]`) || add).focus();
}

function paint() {
  const b = shared();
  const v = $view();
  if (!b) { v.querySelectorAll('.rx').forEach((x) => x.remove()); closePicker(); return; }
  const data = dataOf(b.id);
  for (const el of v.querySelectorAll('.tidy > .blk[data-id], .sitem[data-id]')) {
    if (el.matches('.t-arrow, .blk-gone')) continue;
    const host = el.classList.contains('blk-free') ? el.querySelector(':scope > .blk-body') : el;
    if (!host) continue;
    let box = host.querySelector(':scope > .rx');
    if (!box) { el.querySelectorAll('.rx').forEach((x) => x.remove()); box = own(h('div', { class: 'rx', contenteditable: null })); host.append(box); }
    draw(box, el.dataset.id, data);
  }
  if (picker) picker.fill();
}

// ---------- who it was ----------

let tip = null;
let tipTimer = null;
function hideTip() { clearTimeout(tipTimer); if (tip) tip.remove(); tip = null; }
function tipSoon(pill, x) {
  hideTip();
  tipTimer = setTimeout(() => {
    const b = shared();
    if (!b || !pill.isConnected) return;
    tip = h('div', { class: 'rx-tip', role: 'tooltip' }, emoji(x.kind), h('span', { dir: 'auto' }, namesOf(dataOf(b.id), x.who, 12)));
    document.body.append(tip);
    const r = pill.getBoundingClientRect();
    placeFloating(tip, { x: r.left, y: r.bottom + 6, flipY: r.top - 2 });
  }, 250);
}

// ---------- choosing one ----------

let picker = null;
function closePicker(back = false) {
  if (!picker) return;
  const p = picker;
  picker = null;
  p.el.remove();
  window.removeEventListener('pointerdown', p.away, true);
  window.removeEventListener('keydown', p.key, true);
  window.removeEventListener('wheel', p.away, true);
  if (back && p.from.isConnected) p.from.focus();
}

function openPicker(from, item) {
  const same = picker && picker.item === item;
  closePicker();
  hideTip();
  if (same) return;
  const row = h('div', { class: 'rx-row', role: 'group', 'aria-label': 'Reactions' });
  const list = h('div', { class: 'rx-list' });
  const el = h('div', { class: 'popover rx-pop', role: 'dialog', 'aria-label': 'React' }, row, list);
  const fill = () => {
    const b = shared();
    if (!b) { closePicker(); return; }
    const data = dataOf(b.id);
    const mine = mineOn(data, item);
    const at = row.contains(document.activeElement) ? document.activeElement.dataset.kind : null;
    row.replaceChildren(...KINDS.map((k) => h('button', {
      class: `rx-pick${mine === k.id ? ' mine' : ''}`, 'data-kind': k.id, title: k.label, 'aria-label': k.label, 'aria-pressed': String(mine === k.id),
      onclick: () => { react(item, k.id); closePicker(true); },
    }, k.emoji)));
    if (at) row.querySelector(`[data-kind="${at}"]`).focus();
    const who = whoReacted(data, item);
    list.hidden = !who.length;
    list.replaceChildren(...who.map((p) => h('div', { class: 'rx-who' }, emoji(p.kind), h('span', { class: 'rx-mail', dir: 'auto', title: p.mail }, p.me ? 'You' : p.mail || 'Someone'))));
  };
  const away = (e) => { if (!el.contains(e.target) && !from.contains(e.target)) closePicker(); };
  const key = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePicker(true); return; }
    if (!el.contains(document.activeElement)) return;
    e.stopPropagation(); // these keys aren't for the board
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const all = [...row.children];
    const i = all.indexOf(document.activeElement);
    all[(i + step + all.length) % all.length].focus();
  };
  picker = { el, from, item, fill, away, key };
  fill();
  document.body.append(el);
  const r = from.getBoundingClientRect();
  placeFloating(el, { x: r.left - 8, y: r.bottom + 6, flipY: r.top - 2 });
  window.addEventListener('pointerdown', away, true);
  window.addEventListener('keydown', key, true);
  window.addEventListener('wheel', away, true);
  (row.querySelector('.mine') || row.firstChild).focus();
}

// ---------- keeping up ----------

const watch = new MutationObserver((list) => {
  if (list.some((m) => [...m.addedNodes].some((n) => n.nodeType === 1 && (n.matches('.blk, .sitem') || n.querySelector('.blk, .sitem'))))) schedule();
});
let frame = 0;
function schedule() { if (!frame) frame = requestAnimationFrame(() => { frame = 0; paint(); }); }

function look() {
  const yes = !!shared();
  if (yes !== watching) { watching = yes; if (yes) watch.observe($view(), { childList: true, subtree: true }); else watch.disconnect(); }
  paint();
  if (yes) soon();
}

export function setup() {
  on('board:opened', () => { closePicker(); look(); });
  on('sharing:changed', look);
  on('board:locked', () => { closePicker(); hideTip(); look(); });
  on('view:rendered', () => { closePicker(); schedule(); });
  window.cn.on('x:sync:reacted', (id) => { if (!id) { look(); return; } const b = shared(); if (b && b.id === id) soon(); else known.delete(id); });
  // In a block's menu too, for the keyboard. In Space the button on the card does it.
  registerItemActions((items, { mode } = {}) => {
    if (mode !== 'tidy' || items.length !== 1 || !shared()) return [];
    const { id } = items[0];
    return [{ label: 'React', icon: 'smile-plus', children: () => KINDS.map((k) => ({ label: k.label, picture: emoji(k.id), active: mineOn(dataOf(shared()?.id), id) === k.id, onClick: () => react(id, k.id) })) }];
  });
}
