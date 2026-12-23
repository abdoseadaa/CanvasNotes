// Pieces shared by the database views (db.js) and the row dialog (db-record.js):
// showing a value, changing it in a popover, and dragging.

import { h, clamp } from './dom.js';
import { icon } from './icons.js';
import { api } from './api.js';
import { openMenu, pickFiles, toast } from './ui.js';
import { mediaUrl } from './model.js';
import { importFile } from './media.js';
import { openLightbox } from './features/images.js';
import { popover, openDuePicker } from './due.js';
import { parseDue } from './due-core.js';
import { OPTION_COLORS, isEmpty, optionNamed, optionOf, removeOption, safeUrl, valueText } from './db-model.js';

export const stop = (e) => e.stopPropagation();

export const chip = (o, cls = '') => h('span', { class: `db-chip c-${o.color}${cls ? ` ${cls}` : ''}`, dir: 'auto' }, o.name);

export const openUrl = (v) => { const u = safeUrl(v); if (u) window.cn.openExternal(u); else toast('That isn\'t a link that can be opened.'); };

/** What a value looks like. Returns nodes. `big` is for the row dialog. */
export function valueView(f, v, { big = false } = {}) {
  if (f.kind === 'check') return [h('span', { class: `tbl-check db-check${v === true ? ' on' : ''}` }, icon('check', 12))];
  if (isEmpty(f, v)) return [];
  switch (f.kind) {
    case 'select': { const o = optionOf(f, v); return o ? [chip(o)] : []; }
    case 'tags': return v.map((id) => optionOf(f, id)).filter(Boolean).map((o) => chip(o));
    case 'url': return [
      h('span', { class: 'db-link', dir: 'auto' }, String(v).replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '')),
      h('button', { class: 'ibtn db-go', title: 'Open link', 'aria-label': 'Open link', onclick: (e) => { e.stopPropagation(); openUrl(v); } }, icon('external-link', 13)),
    ];
    case 'image': return [h('img', { class: big ? 'db-pic big' : 'db-pic', src: mediaUrl(v.file), alt: v.name || '', draggable: 'false', loading: 'lazy' })];
    case 'date': return [h('span', { title: valueText(f, v, true) }, valueText(f, v))];
    default: return [h('span', { class: 'db-tx', dir: 'auto' }, valueText(f, v))];
  }
}

// ---------- status and tags ----------

const MAX_NAME = 80;

/** A popover to choose options. onPick(value) runs on every change; tags stay open for more. */
export function openOptions(rect, src, f, value, onPick) {
  const multi = f.kind === 'tags';
  let picked = multi ? [...(value || [])] : value || null;
  let at = 0;
  const input = h('input', { class: 'pop-input', placeholder: src.readOptions ? 'Find an option' : 'Find or add an option', maxlength: MAX_NAME, spellcheck: 'false', 'aria-label': 'Find or add an option' });
  const list = h('div', { class: 'db-opts', role: 'listbox', 'aria-multiselectable': String(multi) });
  const box = h('div', { class: 'popover db-pop db-optpop', role: 'dialog', 'aria-label': f.name || 'Options' });
  let close = () => {};

  const isOn = (o) => (multi ? picked.includes(o.id) : picked === o.id);
  const choose = (o) => {
    if (multi) { picked = isOn(o) ? picked.filter((x) => x !== o.id) : [...picked, o.id]; onPick([...picked]); input.value = ''; draw(); input.focus(); return; }
    onPick(isOn(o) ? null : o.id);
    close();
  };
  const make = () => {
    const name = input.value.trim();
    if (!name) return;
    const o = src.option(f, name);
    if (o) choose(o);
  };
  function rows() {
    const q = input.value.trim().toLowerCase();
    const found = f.options.filter((o) => !q || o.name.toLowerCase().includes(q));
    const canMake = q && !optionNamed(f, q);
    return [...found.map((o) => ({ o })), ...(canMake ? [{ make: true }] : [])];
  }
  function draw() {
    const all = rows();
    at = clamp(at, 0, Math.max(0, all.length - 1));
    list.replaceChildren(...all.map((x, i) => (x.make
      ? h('button', { class: `db-opt${i === at ? ' at' : ''}`, tabindex: '-1', onclick: make }, icon('plus', 14), h('span', {}, 'Add'), h('span', { class: 'db-chip c-gray', dir: 'auto' }, input.value.trim()))
      : h('div', { class: `db-optrow${i === at ? ' at' : ''}` },
        h('button', { class: 'db-opt', role: 'option', tabindex: '-1', 'aria-selected': String(isOn(x.o)), onclick: () => choose(x.o) }, chip(x.o), isOn(x.o) ? h('span', { class: 'db-on' }, icon('check', 14)) : null),
        src.own ? h('button', { class: 'ibtn', tabindex: '-1', title: 'Edit option', 'aria-label': `Edit ${x.o.name}`, onclick: () => editPage(x.o) }, icon('ellipsis', 14)) : null))));
    if (!all.length) list.append(h('div', { class: 'db-none' }, f.options.length ? 'Nothing found' : 'No options yet. Type one and press Enter.'));
    const el = list.children[at];
    if (el) el.scrollIntoView({ block: 'nearest' });
  }
  function editPage(o) {
    const name = h('input', { class: 'pop-input', value: o.name, maxlength: MAX_NAME, 'aria-label': 'Option name' });
    const save = () => { const n = name.value.trim(); if (n && n !== o.name) { o.name = n; src.changed(); } };
    name.addEventListener('change', save);
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); main(); } });
    box.replaceChildren(
      h('div', { class: 'db-back' }, h('button', { class: 'ibtn', title: 'Back', 'aria-label': 'Back', onclick: () => { save(); main(); } }, icon('arrow-left', 15)), h('span', {}, 'Edit option')),
      name, colorDots(o, () => src.changed()),
      h('button', { class: 'menu-item danger', onclick: () => {
        removeOption(src.it, f, o.id);
        if (multi) picked = picked.filter((x) => x !== o.id); else if (picked === o.id) picked = null;
        src.changed();
        main();
      } }, icon('trash-2', 15), h('span', {}, 'Delete option')));
    name.focus();
    name.select();
  }
  function main() { box.replaceChildren(input, list); draw(); input.focus({ preventScroll: true }); }

  input.addEventListener('input', () => { at = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    const all = rows();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); at = (at + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % (all.length || 1); draw(); }
    else if (e.key === 'Enter') { e.preventDefault(); const x = all[at]; if (x && x.make) make(); else if (x) choose(x.o); else close(); }
    else if (e.key === 'Backspace' && !input.value && multi && picked.length) { picked.pop(); onPick([...picked]); draw(); }
  });
  box.addEventListener('keydown', stop);
  box.append(input, list);
  draw();
  close = popover(rect, box);
  input.focus({ preventScroll: true });
}

/** The six colors, for an option. */
export function colorDots(o, onChange) {
  const el = h('div', { class: 'db-dots', role: 'group', 'aria-label': 'Color' });
  const draw = () => el.replaceChildren(...OPTION_COLORS.map((c) => h('button', {
    class: `db-dot c-${c}${o.color === c ? ' on' : ''}`, title: c[0].toUpperCase() + c.slice(1), 'aria-label': c, 'aria-pressed': String(o.color === c),
    onclick: () => { o.color = c; onChange(); draw(); },
  })));
  draw();
  return el;
}

// ---------- images ----------

export async function pickImage(files = null) {
  const [file] = files || await pickFiles('image/*', false);
  if (!file) return null;
  if (!/^image\//.test(file.type)) { toast('That isn\'t an image.'); return null; }
  try {
    const it = await importFile(file);
    return it ? { file: it.file, name: String(file.name || '').slice(0, 200), iw: it.iw, ih: it.ih } : null;
  } catch (err) { console.error(err); toast('That image couldn\'t be added.'); return null; }
}

// ---------- changing any value ----------

/**
 * Opens what changes a value that isn't typed: options, a date, a checkbox or
 * an image. Returns false for kinds that are typed in place.
 */
export function changeValue(rect, src, row, f) {
  const id = row.id;
  const now = () => src.row(id) || row;
  const v = now().v[f.id];
  const set = (x) => src.set(now(), f, x);
  switch (f.kind) {
    case 'check': set(v !== true); return true;
    case 'select': case 'tags': openOptions(rect, src, f, v, set); return true;
    case 'date': openDuePicker(rect, { due: v || null }, ({ due }) => set(due), { repeat: false }); return true;
    case 'image': {
      const add = async () => { const img = await pickImage(); if (img) set(img); };
      if (!v) { add(); return true; }
      openMenu({ x: rect.left, y: rect.bottom + 4, flipY: rect.top }, [
        { label: 'View full screen', icon: 'maximize-2', onClick: () => showImage(v) },
        { label: 'Replace', icon: 'image-up', onClick: add },
        { label: 'Remove', icon: 'trash-2', danger: true, onClick: () => set(null) },
      ]);
      return true;
    }
    default: return false;
  }
}

export const showImage = (v) => { if (api.board()) openLightbox({ type: 'image', file: v.file, iw: v.iw, ih: v.ih, w: v.iw }, { only: true }); };

export const dateOnly = (v) => { const p = parseDue(v); return p ? p.date : ''; };

// ---------- dragging ----------

/**
 * Drags a copy of `el` under the pointer. over(event) while moving, drop() at
 * the end, click(event) when it never moved. scrollers scroll near their edges.
 */
export function dragGhost(e, el, { over, drop, click = () => {}, cancel = () => {}, scrollers = [] }) {
  const x0 = e.clientX;
  const y0 = e.clientY;
  const r = el.getBoundingClientRect();
  const zoom = el.offsetWidth ? r.width / el.offsetWidth : 1;
  let ghost = null;
  let last = e;
  let raf = 0;
  const tick = () => {
    for (const s of scrollers) {
      const b = s.getBoundingClientRect();
      if (last.clientY > b.top && last.clientY < b.bottom) { if (last.clientX < b.left + 40) s.scrollLeft -= 10; else if (last.clientX > b.right - 40) s.scrollLeft += 10; }
      if (last.clientX > b.left && last.clientX < b.right) { if (last.clientY < b.top + 30) s.scrollTop -= 8; else if (last.clientY > b.bottom - 30) s.scrollTop += 8; }
    }
    over(last);
    raf = requestAnimationFrame(tick);
  };
  const move = (ev) => {
    last = ev;
    if (!ghost) {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
      ghost = el.cloneNode(true);
      ghost.classList.add('db-ghost');
      ghost.style.width = `${el.offsetWidth}px`;
      document.body.append(ghost);
      document.body.classList.add('grabbing');
      el.classList.add('dragging');
      window.getSelection().removeAllRanges();
      raf = requestAnimationFrame(tick);
    }
    ev.preventDefault();
    ghost.style.transform = `translate(${ev.clientX - x0 + r.left}px, ${ev.clientY - y0 + r.top}px) scale(${zoom})`;
  };
  const end = () => {
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', up, true);
    window.removeEventListener('pointercancel', quit, true);
    window.removeEventListener('keydown', esc, true);
    cancelAnimationFrame(raf);
    if (ghost) ghost.remove();
    document.body.classList.remove('grabbing');
    el.classList.remove('dragging');
  };
  const up = (ev) => { const moved = !!ghost; if (moved) over(ev); end(); if (moved) drop(); else click(ev); };
  const quit = () => { end(); cancel(); };
  const esc = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); quit(); } };
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', quit, true);
  window.addEventListener('keydown', esc, true);
}
