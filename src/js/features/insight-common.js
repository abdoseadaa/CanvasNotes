// Shared by the features that look across boards (note collision, duplicates,
// weekly recap): a page over the board area, calls to main/features/insights.js,
// and safe edits to boards that may not be open.

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, emit, viewIcon } from '../api.js';
import { isViewOnly } from '../shared-boards.js';
import { sayViewOnly } from '../view-only.js';
import { toast } from '../ui.js';
import { itemText, placeBelow } from '../model.js';
import { flush, scheduleSave } from '../store.js';
import { aiState } from '../ai-core.js';

// ---------- page ----------
// Looks like the AI settings page (css/ai.css). One at a time; opening a
// board, Back or Escape closes it.

let page = null;

export function closePage() {
  emit('page:close'); // Settings, which may hold the page that asks
  if (!page) return;
  const p = page;
  page = null;
  document.removeEventListener('keydown', p.key, true);
  document.removeEventListener('click', p.side, true);
  p.off();
  p.mo.disconnect();
  p.el.remove();
  const v = document.getElementById('view');
  if (v && !document.querySelector('#main > .ai-page')) v.removeAttribute('inert');
  if (p.onClose) p.onClose();
}

/**
 * Opens a page: { name, title, icon, sub, wide, onClose }. Returns its body
 * element, or null when the page `name` is open already.
 */
export function openPage({ name, title, icon: ic, sub, wide = false, onClose = null }) {
  if (page && page.name === name) return null;
  closePage();
  const main = document.getElementById('main');
  if (!main) return null;
  const b = api.board();
  const body = h('div', { class: 'ai-body' });
  const back = h('button', { class: 'ai-back', onclick: closePage, title: 'Back (Esc)' }, icon('arrow-left', 16),
    h('span', {}, b ? `Back to ${b.title || 'Untitled'}` : 'Back'));
  const el = h('section', { class: `ai-page in-page in-${name}`, 'aria-label': title },
    h('header', { class: 'ai-page-bar' }, back),
    h('div', { class: 'ai-scroll' },
      h('div', { class: `ai-col${wide ? ' wide' : ''}` },
        h('div', { class: 'ai-page-head' },
          h('div', { class: 'ai-page-icon' }, icon(ic, 22)),
          h('div', {}, h('h1', { class: 'ai-page-title' }, title), h('p', { class: 'ai-page-sub' }, sub))),
        body)));
  const onTop = () => [...document.querySelectorAll('#main > .ai-page')].pop() === el;
  const key = (e) => {
    if (e.key !== 'Escape' || !onTop() || document.querySelector('.menu, .popover, .palette')) return;
    if (e.target.closest && e.target.closest('input, select, textarea')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    closePage();
  };
  // Clicking the open board in the sidebar doesn't reopen it, so close on any board click.
  const side = (e) => { if (e.target.closest('#board-list [data-id], #new-board')) closePage(); };
  document.addEventListener('keydown', key, true);
  document.addEventListener('click', side, true);
  main.append(el);
  // The board underneath can't be reached while the page covers it, also
  // after AI settings was opened on top and closed again.
  const view = document.getElementById('view');
  const cover = () => { if (view && !view.hasAttribute('inert')) view.setAttribute('inert', ''); };
  cover();
  const mo = new MutationObserver(cover);
  if (view) mo.observe(view, { attributes: true, attributeFilter: ['inert'] });
  page = { name, el, key, side, mo, onClose, off: ((offs) => () => offs.forEach((f) => f()))([on('board:opened', closePage), on('board:locked', closePage)]) };
  back.focus({ preventScroll: true });
  return body;
}

// ---------- calls ----------

/** Calls x:insights:<name> after saving. Resolves with the answer, or null (error shown). */
export async function insights(name, req = {}) {
  let r;
  try {
    await flush();
    r = await window.cn.invoke(`x:insights:${name}`, req);
  } catch (err) { r = { ok: false, error: String((err && err.message) || err) }; }
  if (!r || !r.ok) { toast((r && r.error) || 'Couldn\'t read your boards.'); return null; }
  return r;
}

/** Name of the AI provider that text will be sent to. */
export const providerName = () => (aiState() && aiState().config.provider === 'openai' ? 'OpenAI' : 'Anthropic');

/** "about 12,400 characters" */
export const aboutChars = (n) => `about ${(n < 1000 ? n : Math.round(n / 100) * 100).toLocaleString()} characters`;

export const count = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

// ---------- boards ----------

/** Re-renders the open board, keeping the scroll position in Tidy. */
export function rerenderInPlace() {
  const top = document.querySelector('.tidy-scroll')?.scrollTop || 0;
  api.rerender();
  const sc = document.querySelector('.tidy-scroll');
  if (sc && top) { sc.scrollTop = top; requestAnimationFrame(() => { sc.scrollTop = top; }); }
}

/**
 * Changes a board, open or not, with fn(board): a truthy result means it
 * changed. fn may run twice (if the board is opened meanwhile), so it must
 * check that its work isn't done already. Resolves with fn's result, or null.
 */
export async function editBoard(id, fn) {
  if (isViewOnly(id)) { sayViewOnly(true); return null; }
  const live = () => {
    const b = api.board();
    if (!b || b.id !== id) return undefined;
    const r = fn(b);
    if (r) { api.change(); rerenderInPlace(); }
    return r || null;
  };
  let r = live();
  if (r !== undefined) return r;
  await flush();
  r = live();
  if (r !== undefined) return r;
  const b = await window.cn.loadBoard(id);
  if (!b || b.locked || !Array.isArray(b.items)) return null;
  r = fn(b);
  if (!r) return null;
  scheduleSave(b);
  await flush();
  live(); // opened while saving: that copy may be older
  return r;
}

export const boardTitle = (id, fallback = 'Untitled') => {
  const m = ((api.library() && api.library().boards) || []).find((b) => b.id === id);
  return (m && m.title) || fallback;
};

/**
 * Deletes a note ({ board, id, text }) on any board, with the arrows on it.
 * Resolves with a function that puts it back, or null (reason shown).
 */
export async function deleteNote(note) {
  let why = 'That note is gone already.';
  const cut = await editBoard(note.board, (b) => {
    const it = b.items.find((x) => x.id === note.id);
    if (!it) return null;
    if (it.locked) { why = 'That card is locked. Unlock it first.'; return null; }
    if (!itemText(it).startsWith(note.text)) { why = 'That note changed, so it was kept. Scan again.'; return null; }
    const hit = (x) => x === it || (x.type === 'arrow' && [x.from, x.to].some((e) => e && e.id === it.id));
    const out = b.items.map((x, i) => ({ x, i })).filter((o) => hit(o.x));
    b.items = b.items.filter((x) => !hit(x));
    return out;
  });
  if (!cut) { toast(why); return null; }
  return () => editBoard(note.board, (b) => {
    const back = cut.filter((o) => !b.items.some((x) => x.id === o.x.id));
    for (const o of back) b.items.splice(Math.min(o.i, b.items.length), 0, structuredClone(o.x));
    return back.length;
  });
}

/** Adds an item to a board: in view on the open one, else at its end. Resolves with true. */
export async function addToBoard(id, it) {
  const open = api.board();
  if (open && open.id === id) { api.insertItems([it]); return true; }
  return !!(await editBoard(id, (b) => {
    if (b.items.some((x) => x.id === it.id)) return null;
    b.items.push({ ...it, ...placeBelow(b) });
    return true;
  }));
}

/** A button with a board's name that opens it, at a note if `item` is given. */
export function boardLink(id, title, item = null) {
  return h('button', {
    class: 'in-board', title: `Open "${title}"`, onclick: () => { closePage(); api.openBoard(id, item ? { reveal: item } : {}); },
  }, icon(viewIcon((api.library()?.boards.find((b) => b.id === id) || {}).mode), 13), h('span', {}, title));
}

export const escapeHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Stored form of a link to a board, for an item's html. */
export const boardHtml = (id, title) => `<a data-board="${escapeHtml(id)}">${escapeHtml(title)}</a>`;

/** "3 Mar", or "3 Mar 2024" in another year. */
export function shortDate(t) {
  const d = new Date(t);
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
}

/** A short plain-text view of a note: { text, type, cut }. */
export function noteText(n) {
  const text = n.type === 'table' ? n.text.replace(/\t/g, '  ·  ') : n.text;
  return h('div', { class: 'in-note-text' }, n.cut ? `${text}…` : text);
}
