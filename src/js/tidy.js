// Tidy view: the board's items as rows, top to bottom, like a page.

import { h, autosizeIn } from './dom.js';
import { icon } from './icons.js';
import { newItem, placeBelow, parseVideo, uid } from './model.js';
import { brokenWidget, renderWidget, textWidget } from './widgets.js';
import { openSlash } from './slash.js';
import { setRich, joinContent } from './rich.js';
import { openMenu, pickFiles, promptLink, toast } from './ui.js';
import { importFile } from './media.js';
import { recordVoice } from './recorder.js';
import { getInserts, getItemActions, lineShortcut } from './api.js';
import { setupBlockSelect } from './tidy-select.js';
import { setupFree, canFree, isFree } from './tidy-free.js';
import { paintDue } from './due.js';
import { moveTask } from './due-core.js';

const TEXT_STYLES = [
  { key: 'p', label: 'Text', icon: 'type' },
  { key: 'h1', label: 'Heading 1', icon: 'heading-1' },
  { key: 'h2', label: 'Heading 2', icon: 'heading-2' },
  { key: 'bullet', label: 'Bulleted list', icon: 'list' },
  { key: 'quote', label: 'Quote', icon: 'quote' },
];

/** Feature hooks shown above the rows (e.g. a cover): fn({ board, ctx, scroller }) => element or null. */
export const tidyTopHooks = [];

export function renderTidy(container, board, ctx) {
  const scroller = h('div', { class: 'tidy-scroll' });
  const col = h('div', { class: 'tidy' });
  const tail = h('div', { class: 'tidy-tail', title: 'Click to add a line', onclick: onTail });
  for (const fn of tidyTopHooks) {
    try { const el = fn({ board, ctx, scroller }); if (el) scroller.append(el); } catch (err) { console.error(err); }
  }
  scroller.append(col);
  container.append(scroller);

  const rows = new Map(); // item id -> row element
  let slash = null; // { it, menu }
  const idxOf = (id) => board.items.findIndex((i) => i.id === id);
  const edOf = (id) => { const el = rows.get(id) && rows.get(id).querySelector('.rt'); return el && el.cnEditor; };

  // ---------- building rows ----------

  function makeText(text = '', style = 'p') {
    const it = newItem('text', { style });
    setRich(it, typeof text === 'string' ? { text } : text);
    Object.assign(it, placeBelow(board));
    return it;
  }

  function build() {
    closeSlash();
    rows.forEach((r) => r.cnDestroy && r.cnDestroy());
    rows.clear();
    col.replaceChildren();
    if (!board.items.length) board.items.push(makeText());
    // Arrows only make sense on the canvas, so they aren't rows.
    for (const it of board.items) if (it.type !== 'arrow') col.append(makeRow(it));
    col.append(tail);
    autosizeIn(col);
    requestAnimationFrame(() => autosizeIn(col));
  }

  function makeRow(it) {
    const body = it.type === 'text'
      ? textBody(it)
      : renderWidget(it, { mode: 'tidy', free: isFree(it), change: () => { if (isFree(it)) free.moved(it); ctx.change(); }, remove: () => removeBlock(it), leave: (dir) => leaveBlock(it, dir) });
    const plus = h('button', {
      class: 'g-btn', title: 'Add below', 'aria-label': 'Add a block below',
      onclick: () => { const n = makeText('/'); insertAfter(it, n, 'end'); checkSlash(n, edOf(n.id)); },
    }, icon('plus', 16));
    const grip = h('button', { class: 'g-btn grip', title: 'Drag to move, click for options', 'aria-label': 'Block options' }, icon('grip-vertical', 16));
    const row = h('div', {
      class: `blk b-${it.type}${it.type === 'text' ? ` s-${it.style || 'p'}` : ''}`,
      'data-id': it.id,
    }, h('div', { class: 'gutter' }, plus, grip), h('div', { class: 'blk-body' }, body));
    grip.addEventListener('pointerdown', (e) => {
      if (isFree(it)) { e.preventDefault(); free.startDrag(e, it, row, () => blockMenu(it, grip)); } else startReorder(e, it, row, grip);
    });
    free.attach(it, row);
    row.cnFocus = (where) => body.cnFocus && body.cnFocus(where);
    row.cnDestroy = () => body.cnDestroy && body.cnDestroy();
    rows.set(it.id, row);
    return row;
  }

  function textBody(it) {
    let w;
    try { w = textWidget(it, { mode: 'tidy', change: ctx.change }); } catch (err) { console.warn(`Item ${it.id} can't be shown`, err); return brokenWidget(); }
    const ed = w.cnEd;
    const ta = ed.root;
    ta.addEventListener('input', () => {
      if (applyMarkdown(it, ed) || applyLineShortcut(it, ed, 'input')) return;
      checkSlash(it, ed);
    });
    ta.addEventListener('keydown', (e) => onTextKey(e, it, ed));
    ta.addEventListener('blur', () => setTimeout(() => {
      if (slash && slash.it === it && document.activeElement !== ta) closeSlash();
    }, 120));
    return w;
  }

  // ---------- row operations ----------

  /** Draws a block's row again. */
  function rerow(it) {
    const old = rows.get(it.id);
    if (old.cnDestroy) old.cnDestroy();
    const row = makeRow(it);
    old.replaceWith(row);
    mount(row);
    return row;
  }

  /** The nearest block in a direction that is part of the page: free cards don't count. */
  function flowItem(i, dir) {
    let k = i + dir;
    while (isFree(board.items[k])) k += dir;
    return board.items[k];
  }

  /** The free cards that belong to a block. They come right before it. */
  function cardsOf(it) {
    const out = [];
    for (let k = idxOf(it.id) - 1; isFree(board.items[k]); k--) out.unshift(board.items[k]);
    return out;
  }

  function mount(row) {
    autosizeIn(row);
    requestAnimationFrame(() => autosizeIn(row));
  }

  function insertAfter(ref, it, where = 'start') {
    const i = ref ? idxOf(ref.id) : -1;
    board.items.splice(i + 1, 0, it);
    const row = makeRow(it);
    if (ref && rows.get(ref.id)) rows.get(ref.id).after(row);
    else col.prepend(row);
    mount(row);
    if (where) row.cnFocus(where);
    ctx.change();
    return row;
  }

  function removeBlock(it, save = true) {
    const i = idxOf(it.id);
    if (i < 0) return;
    board.items.splice(i, 1);
    const row = rows.get(it.id);
    if (row) { row.cnDestroy && row.cnDestroy(); row.remove(); }
    rows.delete(it.id);
    if (!board.items.length) build();
    if (save) ctx.change();
  }

  function replaceBlock(old, items) {
    const i = idxOf(old.id);
    if (i < 0) return;
    // One by one, so each is placed below the ones before it.
    items.forEach((n, k) => {
      if (k === 0) { n.x = old.x; n.y = old.y; if (old.auto) n.auto = true; } else Object.assign(n, placeBelow(board));
      board.items.splice(i + k, k ? 0 : 1, n);
    });
    const oldRow = rows.get(old.id);
    const newRows = items.map(makeRow);
    oldRow.replaceWith(...newRows);
    rows.delete(old.id);
    newRows.forEach(mount);
    ctx.change();
  }

  function restyle(it, caret = 0) {
    const old = rows.get(it.id);
    const row = makeRow(it);
    old.replaceWith(row);
    mount(row);
    row.cnFocus(caret);
    ctx.change();
  }

  function neighborText(it, dir) {
    for (let i = idxOf(it.id) + dir; i >= 0 && i < board.items.length; i += dir) {
      if (board.items[i].type === 'text') return board.items[i];
    }
    return null;
  }

  /** Moves the caret from a block to the text above or below it (below: adds a line if there is none). */
  function leaveBlock(it, dir) {
    if (!dir) { insertAfter(it, makeText(), 'start'); removeBlock(it); return; } // an empty block becomes a line again
    const next = flowItem(idxOf(it.id), dir);
    if (next && next.type === 'text') rows.get(next.id).cnFocus(dir > 0 ? 'start' : 'end');
    else if (dir > 0) insertAfter(it, makeText(), 'start');
  }

  /** Shortcuts features register, such as ``` for a code block. */
  function applyLineShortcut(it, ed, how) {
    const text = ed.getText();
    const sel = ed.caret();
    if ((it.style || 'p') !== 'p' || !sel || sel.start !== text.length) return false;
    const items = lineShortcut(text, how);
    if (!items) return false;
    closeSlash();
    replaceBlock(it, items);
    rows.get(items[0].id).cnFocus('end');
    return true;
  }

  function onTail() {
    const last = flowItem(board.items.length, -1);
    if (last && last.type === 'text' && !last.text) { rows.get(last.id).cnFocus('end'); return; }
    const n = makeText();
    board.items.push(n);
    const row = makeRow(n);
    tail.before(row);
    mount(row);
    row.cnFocus('start');
    ctx.change();
  }

  // ---------- typing ----------

  function applyMarkdown(it, ed) {
    if ((it.style || 'p') !== 'p') return false;
    const m = ed.getText().match(/^(#{1,2}|[-*]|>|\[\s?\])\s/);
    const sel = ed.caret();
    if (!m || !sel || sel.start !== m[0].length) return false;
    closeSlash();
    const tok = m[1];
    const rest = ed.slice(m[0].length);
    if (tok.startsWith('[')) {
      const row = { id: uid(), text: '', done: false };
      setRich(row, rest);
      moveTask(it, row);
      const n = newItem('checklist', { rows: [row] });
      replaceBlock(it, [n]);
      rows.get(n.id).cnFocus('row');
      return true;
    }
    it.style = tok === '#' ? 'h1' : tok === '##' ? 'h2' : tok === '>' ? 'quote' : 'bullet';
    setRich(it, rest);
    restyle(it, 0);
    return true;
  }

  function onTextKey(e, it, ed) {
    if (slash && slash.it === it) {
      if (slash.menu.handleKey(e)) { e.preventDefault(); return; }
    }
    if (e.isComposing || e.defaultPrevented) return;
    const sel = ed.caret() || { start: 0, end: 0 };
    const s = sel.start;
    const en = sel.end;
    const style = it.style || 'p';

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (applyLineShortcut(it, ed, 'enter')) return;
      if ((style === 'bullet' || style === 'quote') && !it.text) { it.style = 'p'; restyle(it, 0); return; }
      // Formatting on either side of the caret carries over.
      const parts = ed.splitAt(s, en);
      setRich(it, parts.before);
      const below = makeText(parts.after, style === 'bullet' ? 'bullet' : 'p');
      if (!it.text && below.text) { moveTask(it, below); paintDue(); } // the due date goes with the text
      insertAfter(it, below, 'start');
      return;
    }

    if (e.key === 'Backspace' && s === 0 && en === 0) {
      if (style !== 'p') { e.preventDefault(); it.style = 'p'; restyle(it, 0); return; }
      const i = idxOf(it.id);
      const prev = flowItem(i, -1);
      if (prev && prev.type === 'text') {
        e.preventDefault();
        const caret = (prev.text || '').length;
        if (!prev.text) { moveTask(it, prev); paintDue(); }
        setRich(prev, joinContent(prev, it));
        removeBlock(it, false);
        const prow = rows.get(prev.id);
        const ped = edOf(prev.id);
        if (ped) ped.setContent(prev.html, prev.text);
        prow.cnFocus(caret);
        ctx.change();
        return;
      }
      if (!it.text && board.items.length > 1) {
        e.preventDefault();
        const next = neighborText(it, 1);
        removeBlock(it);
        if (next) rows.get(next.id).cnFocus('start');
      }
      return;
    }

    if (e.key === 'ArrowUp' && s === 0 && en === 0) {
      const p = neighborText(it, -1);
      if (p) { e.preventDefault(); rows.get(p.id).cnFocus('end'); }
      return;
    }
    if (e.key === 'ArrowDown' && en === ed.length()) {
      const n = neighborText(it, 1);
      if (n) { e.preventDefault(); rows.get(n.id).cnFocus('start'); }
    }
  }

  // ---------- slash menu ----------

  function checkSlash(it, ed) {
    if (!ed) return;
    const text = ed.getText();
    const m = text.match(/^\/([^\n/]{0,30})$/);
    const sel = ed.caret();
    if (m && sel && sel.start === text.length) {
      if (!slash || slash.it !== it) {
        closeSlash();
        const anchor = rows.get(it.id).querySelector('.blk-body');
        const menu = openSlash(anchor, (key) => pickSlash(it, key), () => { if (slash && slash.menu === menu) slash = null; });
        slash = { it, menu };
      }
      slash.menu.update(m[1]);
    } else {
      closeSlash();
    }
  }

  function closeSlash() {
    if (slash) { const s = slash; slash = null; s.menu.close(); }
  }

  async function pickSlash(it, key) {
    closeSlash();
    const row = rows.get(it.id);
    const ed = edOf(it.id);
    const ta = ed && { focus: () => ed.focus('end') };
    setRich(it, { text: '' });
    if (ed) ed.setContent('', '');

    if (TEXT_STYLES.some((t) => t.key === key)) { it.style = key; restyle(it, 0); return; }
    if (key === 'boardlink') {
      ctx.change();
      if (ed) ed.startBoardLink();
      return;
    }

    const ins = getInserts('slash').find((x) => `x:${x.id}` === key);
    if (ins) {
      const items = await ins.run({ rect: row.getBoundingClientRect(), mode: 'tidy' });
      if (items && items.length && board.items.includes(it)) {
        replaceBlock(it, items);
        if (ins.focus) rows.get(items[0].id).cnFocus('end');
      } else if (ta) ta.focus();
      return;
    }

    if (key === 'image') {
      const files = await pickFiles('image/*', true);
      const items = [];
      for (const f of files) {
        try { const n = await importFile(f); if (n) items.push(n); } catch (err) { console.error(err); toast(`Couldn't add ${f.name}.`); }
      }
      if (items.length && board.items.includes(it)) replaceBlock(it, items);
      else if (ta) ta.focus();
      return;
    }
    if (key === 'video') {
      const url = await promptLink(row.getBoundingClientRect(), 'below');
      const v = url && parseVideo(url);
      if (v && board.items.includes(it)) replaceBlock(it, [newItem('video', v)]);
      else if (ta) ta.focus();
      return;
    }
    if (key === 'audio') {
      const n = await recordVoice();
      if (n && board.items.includes(it)) replaceBlock(it, [n]);
      else if (ta) ta.focus();
      return;
    }

    const n = newItem(key);
    replaceBlock(it, [n]);
    if (key === 'divider' || key === 'drawing') {
      const t = makeText();
      insertAfter(n, t, 'start');
    } else {
      rows.get(n.id).cnFocus(key === 'checklist' ? 'title' : 'end');
    }
  }

  // ---------- reorder and block menu ----------

  function startReorder(e, it, row, grip) {
    if (e.button !== 0) return;
    e.preventDefault();
    const sy = e.clientY;
    let dragging = false;
    let target = null;
    const line = h('div', { class: 'drop-line' });
    const blocks = () => [...col.querySelectorAll(':scope > .blk:not(.blk-free)')];

    const move = (ev) => {
      if (!dragging) {
        if (Math.abs(ev.clientY - sy) < 4) return;
        dragging = true;
        row.classList.add('dragging');
        col.append(line);
        document.body.classList.add('grabbing');
      }
      const list = blocks();
      target = list.length;
      for (let i = 0; i < list.length; i++) {
        const r = list[i].getBoundingClientRect();
        if (ev.clientY < r.top + r.height / 2) { target = i; break; }
      }
      const ref = list[target];
      const last = list[list.length - 1];
      line.style.top = `${ref ? ref.offsetTop - 2 : last.offsetTop + last.offsetHeight + 1}px`;
      const sr = scroller.getBoundingClientRect();
      if (ev.clientY < sr.top + 48) scroller.scrollTop -= 14;
      else if (ev.clientY > sr.bottom - 48) scroller.scrollTop += 14;
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('grabbing');
      if (!dragging) { blockMenu(it, grip); return; }
      row.classList.remove('dragging');
      line.remove();
      // Rows and items can differ (arrows have no row), so place by neighbour.
      const list = blocks();
      const from = list.indexOf(row);
      let to = target;
      if (to > from) to -= 1;
      if (to == null || to === from) return;
      const others = list.filter((r) => r !== row);
      // A block takes the free cards beside it along.
      const group = [...cardsOf(it), it];
      board.items.splice(idxOf(group[0].id), group.length);
      const nextIt = others[to] && board.items[idxOf(others[to].dataset.id)];
      const before = nextIt && (cardsOf(nextIt)[0] || nextIt);
      board.items.splice(before ? idxOf(before.id) : board.items.length, 0, ...group);
      (before ? rows.get(before.id) : tail).before(...group.map((g) => rows.get(g.id)));
      ctx.change();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  function blockMenu(it, anchor) {
    const r = anchor instanceof Element ? anchor.getBoundingClientRect() : { left: anchor.x, top: anchor.y, bottom: anchor.y };
    const acts = getItemActions([it], { mode: 'tidy', board });
    const entries = acts.filter((a) => a.top);
    const more = entries.length ? acts.slice(entries.length + 1) : acts; // after its separator
    if (entries.length) entries.push('sep');
    if (it.type === 'text') {
      entries.push({ heading: 'Turn into' });
      for (const t of TEXT_STYLES) {
        entries.push({
          label: t.label, icon: t.icon, active: (it.style || 'p') === t.key,
          onClick: () => { it.style = t.key; restyle(it, (it.text || '').length); },
        });
      }
      entries.push('sep');
    }
    if (more.length) entries.push(...more, 'sep');
    if (isFree(it)) entries.push({ label: 'Put back in a row', icon: 'align-justify', onClick: () => free.putBack(it) });
    else if (canFree(it)) entries.push({ label: 'Move freely', icon: 'move', onClick: () => free.release(it) });
    entries.push({ label: 'Duplicate', icon: 'copy', onClick: () => duplicate(it) });
    entries.push({ label: 'Delete', icon: 'trash-2', danger: true, onClick: () => removeBlock(it) });
    openMenu({ x: r.left, y: r.bottom + 4, flipY: r.top }, entries);
  }

  function duplicate(it) {
    const copy = structuredClone(it);
    copy.id = uid();
    if (Array.isArray(copy.rows)) copy.rows.forEach((r) => { r.id = uid(); });
    Object.assign(copy, placeBelow(board));
    if (isFree(copy)) { copy.free.x += 24; copy.free.y += 24; copy.free.z = (copy.free.z || 0) + 1; }
    insertAfter(it, copy, null);
  }

  // ---------- keep text wrapped when the window resizes ----------

  let lastW = '';
  const ro = new ResizeObserver(() => {
    const w = `${scroller.clientWidth}:${col.clientWidth}`;
    if (w === lastW) return;
    lastW = w;
    scroller.style.setProperty('--half', `${scroller.clientWidth / 2}px`); // free cards stay inside the view
    autosizeIn(col);
  });
  ro.observe(scroller);
  ro.observe(col);

  const free = setupFree({ board, ctx, scroller, col, tail, rows, rerow, menu: blockMenu });
  build();
  const first = board.items[0];
  if (board.items.length === 1 && first.type === 'text' && !first.text) rows.get(first.id).cnFocus('start');

  // Selecting whole blocks: drag across blocks, Shift+click, Ctrl+A (tidy-select.js).
  const blockSel = setupBlockSelect({
    board, ctx, scroller, col, rows, removeBlock, insertItems: (items) => view.insertItems(items),
  });

  const view = {
    /** Scroll to an item and flash it. */
    reveal(id) {
      const row = rows.get(id);
      if (!row) return;
      row.scrollIntoView({ block: 'center', behavior: 'smooth' });
      row.classList.remove('reveal-flash');
      void row.offsetWidth;
      row.classList.add('reveal-flash');
    },
    destroy() {
      ro.disconnect();
      blockSel.destroy();
      closeSlash();
      rows.forEach((r) => r.cnDestroy && r.cnDestroy());
    },
    /** Pasted or dropped things go after the line you're on, or at the end. */
    insertItems(items, at) {
      if (!items.length) return;
      items.forEach((n) => { delete n.free; }); // new things start in a row
      const active = document.activeElement && document.activeElement.closest && document.activeElement.closest('.blk');
      const cur = active ? board.items[idxOf(active.dataset.id)] : null;
      if (cur && cur.type === 'text' && !cur.text) {
        replaceBlock(cur, items);
      } else {
        let ref = cur || board.items[board.items.length - 1];
        for (const n of items) {
          Object.assign(n, placeBelow(board));
          insertAfter(ref, n, null);
          ref = n;
        }
      }
      // A sticker dragged here goes where it was let go.
      if (at && items.length === 1 && items[0].type === 'sticker') { free.dropAt(items[0], at); return; }
      const lastRow = rows.get(items[items.length - 1].id);
      if (lastRow) lastRow.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    },
  };
  return view;
}
