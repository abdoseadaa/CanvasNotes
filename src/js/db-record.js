// A database row opened as a page of its own: every field, and room for notes.

import { h, iconBtn } from './dom.js';
import { icon } from './icons.js';
import { api, on } from './api.js';
import { isMenuOpen, openMenu, toast } from './ui.js';
import { createEditor } from './rich.js';
import { fmtNumber, isEmpty, kindOf, parseValue, rowName, valueText } from './db-model.js';
import { changeValue, openUrl, showImage, valueView } from './db-kit.js';

let current = null;
export const closeRecord = () => { if (current) current(); };

const HINT = { number: 'That isn\'t a number.' };

/**
 * opts: { order() => row ids in view, addField(rect), focus: 'name', onClose(id) }
 * The source must outlive the dialog: `src` is watched, and the dialog closes
 * when its row is gone.
 */
export function openRecord(src, id, opts = {}) {
  closeRecord();
  if (!src.row(id)) return;
  const before = document.activeElement;
  let live = true;
  let typing = false; // our own typing doesn't redraw the dialog
  let ed = null;

  const head = h('div', { class: 'dbr-head' });
  const main = h('div', { class: 'dbr-main' });
  const box = h('div', { class: 'dbr', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Row' }, head, main);
  const back = h('div', { class: 'modal dbr-back' }, box);

  /** Text, number and link fields: a field that saves as you type, or when you leave it if it has to be checked. */
  function field(f, row) {
    const text = f.kind === 'text';
    const el = h(text ? 'textarea' : 'input', {
      class: `dbr-in${f.kind === 'number' ? ' num' : ''}`, dir: 'auto', rows: text ? '1' : null, placeholder: 'Empty', 'aria-label': f.name || 'Field', spellcheck: String(text),
    });
    const shown = () => { const v = src.row(id)?.v[f.id]; return f.kind === 'number' ? (v == null ? '' : String(v)) : String(v ?? ''); };
    // A number shows its unit until you edit it.
    const rest = () => { const v = src.row(id)?.v[f.id]; el.value = f.kind === 'number' ? fmtNumber(v, f.unit) : shown(); };
    rest();
    el.addEventListener('focus', () => { if (f.kind === 'number') { el.value = shown(); el.select(); } });
    const save = () => {
      const now = src.row(id);
      if (!now || el.value === shown()) return;
      const v = parseValue(f, el.value);
      if (v === undefined) { toast(HINT[f.kind] || 'That doesn\'t fit this field.'); el.value = shown(); return; }
      typing = true;
      src.set(now, f, v);
      typing = false;
    };
    el.addEventListener('input', () => { if (f.kind === 'number') return; typing = true; src.type(src.row(id) || row, f, el.value); typing = false; });
    // Typed text is already in the row, so tell the view behind to redraw.
    el.addEventListener('blur', () => { if (f.kind !== 'number' && src.own) { if (live) { typing = true; src.changed(); typing = false; } } else { save(); rest(); } });
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (!text || f.main) && !e.isComposing) { e.preventDefault(); el.blur(); } });
    el.cnSave = save;
    return el;
  }

  function valueCell(f, row) {
    if (!src.can(row, f)) return h('div', { class: 'dbr-val off', title: f.readOnly ? 'The board this row is on' : `The database on “${row.src ? row.src.board : ''}” has no field called “${f.name}”` }, valueView(f, row.v[f.id], { big: true }));
    if (f.kind === 'text' || f.kind === 'number' || f.kind === 'url') {
      const el = field(f, row);
      return f.kind === 'url' ? h('div', { class: 'dbr-url' }, el, iconBtn('external-link', 'Open link', () => { const v = src.row(id)?.v[f.id]; if (v) openUrl(v); })) : el;
    }
    const b = h('button', { class: `dbr-val${isEmpty(f, row.v[f.id]) && f.kind !== 'check' ? ' none' : ''}`, 'aria-label': `${f.name}: ${valueText(f, row.v[f.id]) || 'empty'}` },
      valueView(f, row.v[f.id], { big: true }), isEmpty(f, row.v[f.id]) && f.kind !== 'check' ? 'Empty' : null);
    b.addEventListener('click', () => {
      const now = src.row(id);
      if (f.kind === 'image' && now.v[f.id] && opts.viewImages) { showImage(now.v[f.id]); return; }
      changeValue(b.getBoundingClientRect(), src, now, f);
    });
    return b;
  }

  function step(n) {
    const ids = opts.order ? opts.order() : [];
    const to = ids[ids.indexOf(id) + n];
    if (!to || !src.row(to)) return;
    flushNote();
    id = to;
    ed = null;
    draw();
    main.scrollTop = 0;
  }

  let noteTimer = null;
  let note = null;
  const flushNote = () => { clearTimeout(noteTimer); if (note) { const n = note; note = null; typing = true; src.note(n.row, n.v); if (src.own) src.changed(); typing = false; } };

  function drawHead(row) {
    const ids = opts.order ? opts.order() : [id];
    const i = ids.indexOf(id);
    head.replaceChildren(
      iconBtn('chevron-up', 'Previous row', () => step(-1), i > 0 ? '' : 'dim'), iconBtn('chevron-down', 'Next row', () => step(1), i >= 0 && i < ids.length - 1 ? '' : 'dim'),
      h('span', { class: 'dbr-where', dir: 'auto' }, row.src ? h('button', { class: 'dbr-board', title: 'Go to this board', onclick: () => { const s = row.src; close(); api.openBoard(s.boardId, { reveal: s.dbId }); } }, icon('file-text', 13), row.src.board) : src.it.title || 'Database'),
      iconBtn('ellipsis', 'More', (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        openMenu({ x: r.right - 210, y: r.bottom + 4 }, [
          ...(src.own ? [{ label: 'Duplicate', icon: 'copy', onClick: async () => {
            const now = src.row(id);
            const made = await src.add(JSON.parse(JSON.stringify(now.v)), { after: id });
            if (made && now.note) src.note(src.row(made), now.note);
            if (made) { id = made; ed = null; draw(); }
          } }] : []),
          { label: 'Delete', icon: 'trash-2', danger: true, onClick: () => { const now = src.row(id); close(); if (now) src.remove(now); } },
        ]);
      }),
      iconBtn('x', 'Close', () => close()));
  }

  function draw() {
    const row = src.row(id);
    if (!row) { close(); return; }
    drawHead(row);
    const [name, ...rest] = src.fields;
    const title = src.can(row, name) ? field(name, row) : h('div', {}, rowName(src, row));
    title.classList.add('dbr-title');
    title.setAttribute('placeholder', 'Untitled');
    const covers = rest.filter((f) => f.kind === 'image' && row.v[f.id]);
    const cover = covers.length ? h('button', { class: 'dbr-cover', title: 'View full screen', onclick: () => showImage(src.row(id).v[covers[0].id]) }, valueView(covers[0], row.v[covers[0].id], { big: true })) : null;
    if (!ed) {
      const forRow = id;
      ed = createEditor({
        html: row.note && row.note.html, text: row.note ? row.note.text : '', className: 'tx dbr-note', placeholder: 'Write notes about this…',
        onChange: (v) => {
          const now = src.row(forRow);
          if (!now) return;
          note = { row: now, v };
          clearTimeout(noteTimer);
          noteTimer = setTimeout(flushNote, src.own ? 250 : 900);
        },
      });
    }
    main.replaceChildren(...[cover, title,
      h('div', { class: 'dbr-fields' }, rest.flatMap((f) => [
        h('div', { class: 'dbr-label', title: kindOf(f.kind).label }, icon(kindOf(f.kind).icon, 14), h('span', { dir: 'auto' }, f.name || 'Untitled')), valueCell(f, row)])),
      src.own && opts.addField ? h('button', { class: 'dbr-add', onclick: (e) => opts.addField(e.currentTarget.getBoundingClientRect()) }, icon('plus', 14), 'Add a field') : null,
      h('div', { class: 'dbr-notes', dir: 'auto' }, ed.root)].filter(Boolean));
  }

  const key = (e) => {
    if (isMenuOpen() || document.querySelector('.lb, .rt-bar.open')) return; // Escape closes what's on top first
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key === 'Tab') {
      const f = [...box.querySelectorAll('button, input, textarea, [contenteditable="true"]')].filter((x) => x.offsetParent);
      const i = f.indexOf(document.activeElement);
      const to = e.shiftKey ? (i <= 0 ? f.length - 1 : -1) : (i < 0 || i === f.length - 1 ? 0 : -1);
      if (to >= 0 && f[to]) { e.preventDefault(); f[to].focus(); }
    }
  };
  back.addEventListener('keydown', (e) => e.stopPropagation());
  back.addEventListener('pointerdown', (e) => { if (e.target === back) close(); });
  document.addEventListener('keydown', key, true);

  const offs = [
    src.onChange(() => {
      if (typing || !live) return;
      const at = document.activeElement;
      const label = at && box.contains(at) && !ed.root.contains(at) ? at.getAttribute('aria-label') : null;
      if (ed.root.contains(at)) return; // writing notes: the fields can wait
      const top = main.scrollTop;
      draw();
      main.scrollTop = top;
      if (label && live) { const el = [...box.querySelectorAll('[aria-label]')].find((x) => x.getAttribute('aria-label') === label); if (el) el.focus({ preventScroll: true }); }
    }),
    on('board:locked', () => close(true)), on('board:opened', () => close(true)), on('page:close', () => close(true)),
  ];

  function close(quick = false) {
    if (!live) return;
    const ae = document.activeElement;
    if (!quick && ae && ae.cnSave && box.contains(ae)) ae.cnSave();
    flushNote();
    live = false;
    current = null;
    offs.forEach((fn) => fn());
    document.removeEventListener('keydown', key, true);
    back.remove();
    if (!quick && src.own) src.changed();
    if (!quick && before && before.isConnected) before.focus({ preventScroll: true });
    if (opts.onClose) opts.onClose(id);
  }
  current = close;

  draw();
  document.body.append(back);
  const first = main.querySelector('.dbr-title');
  if (opts.focus === 'name' && first.focus) first.focus(); else { box.tabIndex = -1; box.focus({ preventScroll: true }); }
}
