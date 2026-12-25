// Drawings around the editor: the Draw view's command, mentions (@), showing a
// drawing in another place, and what drawings on other boards are called.

import { h } from '../dom.js';
import { api, emit, on, registerCommand, registerInsert, registerItemActions } from '../api.js';
import { placeFloating } from '../ui.js';
import { newItem } from '../model.js';
import { atLists } from '../rich.js';
import { drawingName, isInk, elsOf } from '../draw-core.js';
import { drawingSvgNode } from '../draw-dom.js';
import { goToDrawing, openDrawing, closeDrawing } from '../draw-card.js';
import { copyMention, drawingsOf } from '../draw-view.js';

let elsewhere = []; // [{ boardId, board, id, title, text, n }]
let asked = 0;
async function refresh() {
  const mine = ++asked;
  const cur = api.board();
  const list = await window.cn.invoke('x:draw:list', { except: cur ? cur.id : null }).catch(() => []);
  if (mine === asked) elsewhere = Array.isArray(list) ? list : [];
}
const nameOf = (r) => r.title || r.text.trim().split('\n')[0].slice(0, 40) || `Drawing ${r.n}`;

/** Drawings to choose from: this board's first. */
function choices(query = '') {
  const cur = api.board();
  const own = cur ? drawingsOf(cur).map((d) => ({ id: cur.id, item: d.id, title: drawingName(d, cur.items), icon: 'pencil', group: 'Drawings', d })) : [];
  const others = elsewhere.filter((r) => !cur || r.boardId !== cur.id).map((r) => ({ id: r.boardId, item: r.id, title: nameOf(r), icon: 'pencil', group: 'Drawings', sub: r.board }));
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const all = [...own, ...others];
  // "@drawing" lists them all.
  if (!words.length || (words.length === 1 && 'drawings'.startsWith(words[0]) && words[0].length > 2)) return all;
  return all.filter((x) => words.every((w) => `${x.title} ${x.sub || ''}`.toLowerCase().includes(w)));
}

// ---------- picking a drawing to show ----------

function pickDrawing(rect, side) {
  return new Promise((resolve) => {
    document.querySelectorAll('.dw-choose').forEach((p) => p.remove());
    const input = h('input', { class: 'pop-input', type: 'text', placeholder: 'Find a drawing', spellcheck: 'false', 'aria-label': 'Find a drawing' });
    const list = h('div', { class: 'dw-choose-list', role: 'listbox' });
    const pop = h('div', { class: 'popover dw-choose', role: 'dialog', 'aria-label': 'Show a drawing' }, h('div', { class: 'pop-title' }, 'Show a drawing'), input, list);
    let rows = [];
    let at = 0;
    let over = false;
    const finish = (v) => {
      if (over) return;
      over = true;
      document.removeEventListener('pointerdown', off, true);
      pop.remove();
      resolve(v);
    };
    const fill = () => {
      rows = choices(input.value).slice(0, 40);
      at = 0;
      list.replaceChildren(...(rows.length ? rows.map((r, i) => {
        const thumb = h('span', { class: 'dw-mini' });
        if (r.d) thumb.append(drawingSvgNode(r.d, { pad: 10 }));
        else window.cn.invoke('x:draw:get', r.id, r.item).then((x) => { if (x) thumb.append(drawingSvgNode(x.item, { pad: 10 })); }, () => {});
        return h('button', { class: `dw-choose-row${i ? '' : ' on'}`, role: 'option', onclick: () => finish(r) }, thumb, h('span', { class: 'dw-choose-n', dir: 'auto' }, r.title), h('span', { class: 'menu-keys' }, r.sub || 'This board'));
      }) : [h('div', { class: 'menu-empty' }, input.value ? 'No drawing with that name.' : 'No drawings yet. Add one with /drawing, or in the Draw view (Ctrl+5).')]));
    };
    const mark = (n) => { at = Math.max(0, Math.min(rows.length - 1, n)); [...list.children].forEach((c, i) => c.classList.toggle('on', i === at)); if (list.children[at]) list.children[at].scrollIntoView({ block: 'nearest' }); };
    input.addEventListener('input', fill);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); mark(at + 1); } else if (e.key === 'ArrowUp') { e.preventDefault(); mark(at - 1); } else if (e.key === 'Enter') { e.preventDefault(); if (rows[at]) finish(rows[at]); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null); }
    });
    const off = (e) => { if (!pop.contains(e.target)) finish(null); };
    document.body.append(pop);
    fill();
    placeFloating(pop, side === 'right' ? { x: rect.right + 10, y: rect.top } : { x: rect.left, y: rect.bottom + 6, flipY: rect.top });
    setTimeout(() => document.addEventListener('pointerdown', off, true));
    input.focus();
    refresh().then(() => { if (!over) fill(); });
  });
}

// ---------- a look at a mentioned drawing ----------

let peek = null;
let timer = 0;
function hidePeek() { clearTimeout(timer); if (peek) { peek.remove(); peek = null; } }
async function showPeek(chip) {
  const [board, id] = [chip.dataset.board, chip.dataset.item];
  const cur = api.board();
  let d = cur && cur.id === board ? cur.items.find((x) => x.id === id && x.type === 'drawing') : null;
  if (!d && (!cur || cur.id !== board)) d = await window.cn.invoke('x:draw:get', board, id).then((r) => r && r.item, () => null);
  if (!d || !elsOf(d).length || !chip.isConnected || !chip.matches(':hover')) return;
  hidePeek();
  peek = h('div', { class: 'dw-peek' }, drawingSvgNode(d, { pad: 14 }));
  document.body.append(peek);
  const r = chip.getBoundingClientRect();
  placeFloating(peek, { x: r.left, y: r.bottom + 8, flipY: r.top - 4 });
}

// ---------- setup ----------

export function setup() {
  registerCommand({ id: 'view.draw', label: 'Switch to Draw view', icon: 'pen-tool', keys: 'Ctrl+5', run: () => api.setMode('draw') });
  registerCommand({ id: 'draw.new', label: 'New drawing', icon: 'pencil', run: () => { api.setMode('draw'); requestAnimationFrame(() => emit('draw:new')); } });

  registerInsert({
    id: 'drawref', label: 'Show a drawing', icon: 'frame', kw: 'showdrawing existing linked mention drawing',
    run: async ({ rect, mode }) => { const r = await pickDrawing(rect, mode === 'space' ? 'right' : 'below'); return r ? [newItem('drawref', { board: r.id, item: r.item })] : null; },
  });

  atLists.push((q) => choices(q).map(({ d, ...x }) => x));
  on('drawing:clicked', ({ board, item }) => { hidePeek(); goToDrawing(board, item); });
  on('page:close', () => closeDrawing());

  registerItemActions((items, { board }) => {
    const [it] = items;
    if (items.length !== 1 || !board) return [];
    if (it.type === 'drawref') return [{ label: 'Open the drawing', icon: 'external-link', onClick: () => goToDrawing(it.board, it.item) }];
    if (it.type !== 'drawing') return [];
    return [
      { label: 'Draw in the full window', icon: 'maximize-2', onClick: () => openDrawing(it.id) },
      ...(isInk(it) ? [] : [{ label: 'Open in Draw view', icon: 'pen-tool', onClick: () => goToDrawing(board.id, it.id) }, { label: 'Copy mention', icon: 'at-sign', onClick: () => copyMention(board, it) }]),
    ];
  });

  on('board:opened', () => { hidePeek(); refresh(); });
  on('board:locked', hidePeek);
  on('view:rendered', hidePeek);
  window.cn.on('x:draw:changed', (ids) => { refresh(); emit('drawings:elsewhere', Array.isArray(ids) ? ids : []); });

  document.addEventListener('mouseover', (e) => {
    const chip = e.target.closest && e.target.closest('a[data-item]:not(.dw-pic)');
    if (!chip) { hidePeek(); return; }
    clearTimeout(timer);
    timer = setTimeout(() => showPeek(chip).catch(() => {}), 300);
  });
  for (const t of ['keydown', 'pointerdown', 'wheel']) document.addEventListener(t, hidePeek, { capture: true, passive: true });
}
