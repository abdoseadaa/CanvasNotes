import { h } from './dom.js';
import { icon } from './icons.js';
import { parseVideo } from './model.js';

// ---------- toasts ----------

let toastBox = null;
/** action (optional): { label, onClick } shows a button, e.g. Undo. Returns a function that takes it away early. */
export function toast(msg, ms = 4200, action = null) {
  if (!toastBox) { toastBox = h('div', { class: 'toasts', role: 'status' }); document.body.append(toastBox); }
  const t = h('div', { class: `toast${action ? ' has-action' : ''}` }, action ? h('span', {}, msg) : msg);
  if (action) {
    t.append(h('button', {
      class: 'toast-btn',
      onclick: () => { t.remove(); try { action.onClick(); } catch (err) { console.error(err); } },
    }, action.label));
  }
  toastBox.append(t);
  setTimeout(() => t.remove(), ms);
  return () => t.remove();
}

// ---------- floating menu ----------

let openM = null;

/**
 * at: { x, y, flipY, fit }. Opens below y, or above flipY when there's no room.
 * fit is for menus that open from a floating bar: they get shorter and scroll
 * when neither side has room, so they never end up behind the bar.
 */
export function placeFloating(el, at) {
  if (at.fit) {
    const below = innerHeight - 8 - at.y;
    const above = at.flipY - 4 - 8;
    const need = el.getBoundingClientRect().height;
    if (need > below && need > above) el.style.maxHeight = `${Math.max(120, Math.floor(Math.max(below, above)))}px`;
  }
  const r = el.getBoundingClientRect();
  let x = at.x;
  let y = at.y;
  if (x + r.width > innerWidth - 8) x = Math.max(8, innerWidth - r.width - 8);
  if (y + r.height > innerHeight - 8) y = Math.max(8, (at.flipY ?? y) - r.height - 4);
  el.style.left = `${Math.round(x)}px`;
  el.style.top = `${Math.round(y)}px`;
}

/**
 * entries: [{ label, icon, danger, onClick } | 'sep' | { heading }]. keys shows a
 * shortcut at the end; picture is an element used instead of an icon.
 * An entry with children: () => entries opens those in the menu's place, with
 * a way back.
 */
export function openMenu(at, entries) {
  closeMenu();
  const m = h('div', { class: 'menu', role: 'menu' });
  for (const en of entries) {
    if (en === 'sep') { m.append(h('div', { class: 'menu-sep' })); continue; }
    if (en.heading) { m.append(h('div', { class: 'menu-label' }, en.heading)); continue; }
    m.append(h('button', {
      class: `menu-item${en.danger ? ' danger' : ''}${en.active ? ' on' : ''}`,
      role: 'menuitem',
      onclick: () => {
        if (!en.children) { closeMenu(); en.onClick(); return; }
        openMenu(at, [{ label: en.label, icon: 'arrow-left', onClick: () => openMenu(at, entries) }, 'sep', ...en.children()]);
      },
    }, en.picture || (en.icon ? icon(en.icon, 16) : null), h('span', {}, en.label), en.keys ? h('span', { class: 'menu-keys' }, en.keys) : null, en.children ? h('span', { class: 'menu-more' }, icon('chevron-right', 14)) : null));
  }
  document.body.append(m);
  placeFloating(m, at);
  const off = (e) => { if (!m.contains(e.target)) closeMenu(); };
  const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); } };
  setTimeout(() => document.addEventListener('pointerdown', off, true));
  document.addEventListener('keydown', key, true);
  openM = { m, off, key };
}

export function closeMenu() {
  if (!openM) return;
  document.removeEventListener('pointerdown', openM.off, true);
  document.removeEventListener('keydown', openM.key, true);
  openM.m.remove();
  openM = null;
}

export const isMenuOpen = () => !!openM || !!document.querySelector('.popover, .recorder, .slash');

// ---------- link prompt ----------

/**
 * Asks for a link next to `rect`. Resolves with the link, or null.
 * opts changes the wording: { title, placeholder, button, hint }.
 */
export function promptLink(rect, side = 'below', opts = {}) {
  return new Promise((resolve) => {
    closeMenu();
    const input = h('input', { class: 'pop-input', type: 'url', placeholder: opts.placeholder || 'https://youtube.com/watch?v=…', spellcheck: 'false' });
    const err = h('div', { class: 'pop-err', role: 'alert' });
    const btn = h('button', { class: 'btn primary' }, opts.button || 'Embed');
    const pop = h('div', { class: 'popover', role: 'dialog', 'aria-label': opts.title || 'Add a video link' },
      h('div', { class: 'pop-title' }, opts.title || 'Paste a video link'),
      h('div', { class: 'pop-row' }, input, btn),
      err,
      h('div', { class: 'pop-hint' }, opts.hint || 'YouTube, Vimeo, or a link to a video file. Other links become a link card.'));
    document.body.append(pop);
    const at = side === 'right' ? { x: rect.right + 10, y: rect.top } : { x: rect.left, y: rect.bottom + 6, flipY: rect.top };
    placeFloating(pop, at);

    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      document.removeEventListener('pointerdown', off, true);
      pop.remove();
      resolve(v);
    };
    const submit = () => {
      const v = input.value.trim();
      if (!v) { err.textContent = 'Paste a link first.'; input.focus(); return; }
      if (!parseVideo(v)) { err.textContent = 'That isn\'t a link. Use a full address that starts with https://'; input.focus(); return; }
      finish(v);
    };
    btn.addEventListener('click', submit);
    input.addEventListener('input', () => { err.textContent = ''; });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null); }
    });
    const off = (e) => { if (!pop.contains(e.target)) finish(null); };
    setTimeout(() => document.addEventListener('pointerdown', off, true));
    input.focus();
  });
}

// ---------- file picker ----------

export function pickFiles(accept, multiple = true) {
  return new Promise((resolve) => {
    const inp = h('input', { type: 'file', accept, multiple: multiple || null, style: { display: 'none' } });
    let settled = false;
    const done = (files) => { if (settled) return; settled = true; inp.remove(); resolve(files); };
    inp.addEventListener('change', () => done([...inp.files]));
    inp.addEventListener('cancel', () => done([]));
    document.body.append(inp);
    inp.click();
  });
}
