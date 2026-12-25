// The Draw view: the drawings of a board, one at a time, on an endless canvas.
// They are the same items as the drawing cards in the other views.

import { h, iconBtn } from './dom.js';
import { icon } from './icons.js';
import { api, on, emit } from './api.js';
import { openMenu, closeMenu, placeFloating, toast } from './ui.js';
import { newItem, placeBelow, uid } from './model.js';
import { isInk, drawingName } from './draw-core.js';
import { drawingSvgNode } from './draw-dom.js';
import { createDrawEditor } from './draw-editor.js';
import { appendItems, showOnPage } from './kanban.js';

const last = new Map(); // board id -> the drawing shown there

/** The drawings of a board that have a frame (not loose ink on the canvas). */
export const drawingsOf = (board) => board.items.filter((it) => it.type === 'drawing' && !isInk(it));

/** Makes the Draw view of a board start with this drawing. */
export const showNext = (boardId, id) => last.set(boardId, id);

/** What "copy link" puts on the clipboard: pasted in a note, it is a mention. */
export async function copyMention(board, it) {
  const name = drawingName(it, board.items);
  const a = h('a', { 'data-board': board.id, 'data-item': it.id }, name);
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([a.outerHTML], { type: 'text/html' }), 'text/plain': new Blob([name], { type: 'text/plain' }) })]);
    toast('Mention copied. Paste it in any note.', 2600);
  } catch (err) { console.error(err); toast('Couldn\'t copy the mention.'); }
}

export function renderDraw(container, board, ctx) {
  let it = null;
  let ed = null;
  let pop = null;

  const label = h('span', { class: 'dw-pick-t', dir: 'auto' });
  const picker = h('button', { class: 'dw-pick', type: 'button', title: 'Drawings on this board', 'aria-haspopup': 'dialog', onclick: () => (pop ? closeList() : openList()) }, icon('pencil', 15), label, icon('chevron-down', 14));
  const more = iconBtn('ellipsis', 'More', () => {
    const r = more.getBoundingClientRect();
    const own = board.items.includes(it);
    openMenu({ x: r.left, y: r.bottom + 6 }, [
      { label: 'New drawing', icon: 'plus', onClick: () => show(null) },
      ...(own ? [{ label: 'Rename', icon: 'pencil', onClick: () => rename(it) }, { label: 'Copy mention', icon: 'at-sign', onClick: () => copyMention(board, it) }, { label: 'Show in page', icon: 'layout-list', onClick: () => showOnPage(board, it.id) }, 'sep'] : ['sep']),
      ...ed.fileMenu(),
      ...(own ? [{ label: 'Delete the drawing', icon: 'trash-2', danger: true, onClick: () => remove(it) }] : []),
    ]);
  });
  const names = () => { label.textContent = board.items.includes(it) ? drawingName(it, board.items) : 'New drawing'; };

  /** Shows a drawing, or an empty one that joins the board with its first line. */
  function show(next, keep = false) {
    closeList();
    if (ed) ed.destroy();
    it = next || newItem('drawing');
    let draft = !next;
    if (next && !keep) last.set(board.id, it.id);
    const opts = {
      key: next ? `draw:${it.id}` : `draft:${board.id}`, // where the editor keeps its view and selection
      item: () => it,
      change: () => {
        if (draft) {
          if (!it.els.length) return;
          draft = false;
          Object.assign(it, placeBelow(board));
          board.items.push(it);
          last.set(board.id, it.id);
          opts.key = `draw:${it.id}`;
        }
        names();
        ctx.change();
        emit('drawing:changed', { id: it.id });
      },
      tool: next ? 'select' : 'pen',
      left: h('div', { class: 'dw-box' }, picker, iconBtn('plus', 'New drawing', () => show(null))),
      right: h('div', { class: 'dw-box' }, more),
    };
    ed = createDrawEditor(opts);
    container.append(ed.el);
    names();
    const active = document.activeElement;
    if (!active || active === document.body || container.contains(active)) ed.focus();
  }

  // ---------- the list ----------

  function openList(renaming) {
    closeMenu();
    closeList();
    pop = h('div', { class: 'popover dw-list', role: 'dialog', 'aria-label': 'Drawings on this board' });
    document.body.append(pop);
    fill(renaming);
    const r = picker.getBoundingClientRect();
    placeFloating(pop, { x: r.left - 6, y: r.bottom + 10 });
    setTimeout(() => document.addEventListener('pointerdown', away, true));
    document.addEventListener('keydown', esc, true);
  }
  function closeList() {
    if (!pop) return;
    pop.remove();
    pop = null;
    document.removeEventListener('pointerdown', away, true);
    document.removeEventListener('keydown', esc, true);
  }
  const away = (e) => { if (pop && !pop.contains(e.target) && !picker.contains(e.target) && !e.target.closest('.menu')) closeList(); };
  const esc = (e) => { if (e.key === 'Escape' && !document.querySelector('.menu')) { e.preventDefault(); e.stopImmediatePropagation(); closeList(); if (ed) ed.focus(); } };

  function fill(renaming) {
    const list = drawingsOf(board);
    pop.replaceChildren(h('div', { class: 'dw-list-h' }, 'Drawings', h('button', { class: 'btn', onclick: () => show(null) }, icon('plus', 14), 'New')),
      list.length ? h('div', { class: 'dw-grid' }, list.map((d) => {
        const name = drawingName(d, board.items);
        const t = h('div', { class: 'dw-thumb' }, drawingSvgNode(d, { pad: 14 }));
        const dots = iconBtn('ellipsis', `Options for ${name}`, (e) => {
          e.stopPropagation();
          const r = dots.getBoundingClientRect();
          openMenu({ x: r.left, y: r.bottom + 4, flipY: r.top }, [
            { label: 'Rename', icon: 'pencil', onClick: () => fill(d) },
            { label: 'Duplicate', icon: 'copy-plus', onClick: () => duplicate(d) },
            { label: 'Copy mention', icon: 'at-sign', onClick: () => copyMention(board, d) },
            { label: 'Show in page', icon: 'layout-list', onClick: () => showOnPage(board, d.id) },
            'sep',
            { label: 'Delete', icon: 'trash-2', danger: true, onClick: () => remove(d) },
          ]);
        });
        let foot;
        if (renaming === d) {
          const f = h('input', { class: 'dw-rename', value: d.title || '', placeholder: name, maxlength: 120, 'aria-label': 'Name of the drawing', dir: 'auto' });
          let over = false;
          const ok = (save) => {
            if (over) return;
            over = true;
            if (save) { const v = f.value.trim(); if (v) d.title = v; else delete d.title; ctx.change(); names(); emit('drawing:changed', { id: d.id }); }
            if (pop) fill();
          };
          f.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') ok(true); else if (e.key === 'Escape') ok(false); });
          f.addEventListener('blur', () => ok(true));
          setTimeout(() => { f.focus(); f.select(); });
          foot = h('div', { class: 'dw-cell-f' }, f);
        } else foot = h('div', { class: 'dw-cell-f' }, h('span', { dir: 'auto' }, name), dots);
        return h('div', { class: `dw-cell${d === it ? ' on' : ''}` }, h('button', { class: 'dw-cell-b', 'aria-label': `Open ${name}`, onclick: () => show(d) }, t), foot);
      })) : h('div', { class: 'menu-empty' }, 'No drawings on this board yet.'));
  }
  const rename = (d) => openList(d);

  function duplicate(d) {
    const copy = { ...structuredClone(d), id: uid(), createdAt: Date.now(), title: `${drawingName(d, board.items)} copy` };
    for (const k of ['free', 'locked', 'z']) delete copy[k];
    Object.assign(copy, placeBelow(board));
    board.items.splice(board.items.indexOf(d) + 1, 0, copy);
    ctx.change();
    show(copy);
  }
  function remove(d) {
    const i = board.items.indexOf(d);
    if (i < 0) return;
    board.items.splice(i, 1);
    ctx.change();
    if (api.commit) api.commit();
    if (d === it) show(drawingsOf(board)[Math.max(0, i - 1)] || drawingsOf(board)[0] || null); else if (pop) fill();
    toast('Deleted the drawing', 6000, { label: 'Undo', onClick: () => api.undo() });
  }

  // ---------- wiring ----------

  const want = last.get(board.id);
  const list = drawingsOf(board);
  const found = list.find((d) => d.id === want);
  show(found || list[0] || null, !!want && !found); // one that undo took away can come back with redo
  const offs = [on('draw:new', () => show(null)), on('draw:show', (id) => { const d = board.items.find((x) => x.id === id && x.type === 'drawing'); if (d && d !== it) show(d); })];

  return {
    reveal(id) {
      const d = board.items.find((x) => x.id === id);
      if (d && d.type === 'drawing') { if (d !== it) show(d); } else showOnPage(board, id);
    },
    insertItems(items) {
      if (!items.length) return;
      const d = items.find((x) => x.type === 'drawing');
      if (d) { Object.assign(d, placeBelow(board)); board.items.push(d); ctx.change(); show(d); }
      const rest = items.filter((x) => x !== d);
      if (rest.length) appendItems(board, rest, ctx, false);
    },
    destroy() {
      offs.forEach((off) => off());
      closeList();
      if (ed) ed.destroy();
      ed = null;
    },
  };
}
