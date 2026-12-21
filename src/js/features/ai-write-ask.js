// "Ask AI": a small popover with an instruction, then a preview of the answer.
// Nothing touches the board until Replace or Add below is pressed.

import { h, iconBtn } from '../dom.js';
import { icon } from '../icons.js';
import { api, on } from '../api.js';
import { toast, closeMenu } from '../ui.js';
import { ensureAi, holdItems, runAi, buildItems, applyToPart, place, sourceText, STYLE_MARK, hasVerbatim } from '../ai-core.js';
import { sanitizedNodes } from './export-common.js';
import { itemText } from '../model.js';
import { tableReader } from '../table-model.js';
import { commit, addNear } from './ai-write-place.js';
import { cleanInline, replaceInline } from './ai-write-units.js';

const RECENT = 5;
let open = null; // the open popover's close()

/** On-screen box around the items (or the selected text), for placing a popover. */
export function rectOf(items, part = null) {
  const view = document.getElementById('view').getBoundingClientRect();
  let r = null;
  if (part) {
    const sel = window.getSelection();
    if (sel && sel.rangeCount && !sel.isCollapsed) r = sel.getRangeAt(0).getBoundingClientRect();
  }
  if (!r || !r.width) {
    const els = items.map((it) => document.querySelector(`#view [data-id="${CSS.escape(it.id)}"]`)).filter(Boolean).map((e) => (e.querySelector('.blk-body') || e).getBoundingClientRect());
    if (!els.length) return { left: view.left + 40, top: view.top + 40, bottom: view.top + 40 };
    r = { left: Math.min(...els.map((e) => e.left)), top: Math.min(...els.map((e) => e.top)), bottom: Math.max(...els.map((e) => e.bottom)) };
  }
  return { left: r.left, top: r.top, bottom: r.bottom };
}

/** Keeps `el` on screen: under the rect, or above it, or wherever it fits. */
function position(el, rect) {
  const b = el.getBoundingClientRect();
  const x = Math.max(8, Math.min(rect.left, innerWidth - b.width - 8));
  let y = rect.bottom + 6;
  if (y + b.height > innerHeight - 8) y = rect.top - 6 - b.height >= 8 ? rect.top - 6 - b.height : Math.max(8, innerHeight - b.height - 8);
  el.style.left = `${Math.round(x)}px`;
  el.style.top = `${Math.round(y)}px`;
}

/**
 * A popover with a one-line field. onKey may handle keys first; Escape and a
 * click outside close it unless keep() says otherwise.
 */
function fieldPopover(rect, { title, note = '', placeholder, max = 2000, cls = '', keep = () => false, onEnter, onClose = () => {} }) {
  closeMenu();
  if (open) open();
  const input = h('textarea', { class: 'pop-input aiw-input', rows: 1, dir: 'auto', placeholder, maxlength: String(max), 'aria-label': title });
  const pop = h('div', { class: `popover aiw-pop ${cls}`.trim(), role: 'dialog', 'aria-label': title },
    h('div', { class: 'aiw-head' }, h('span', { class: 'pop-title' }, title), note ? h('span', { class: 'aiw-note', dir: 'auto' }, note) : null),
    input);
  const move = () => position(pop, rect);
  const ro = new ResizeObserver(move);
  const outside = (e) => { if (!pop.contains(e.target) && !keep() && !(e.target.closest && e.target.closest('.toasts'))) close(); };
  const key = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.target === input) { e.preventDefault(); e.stopPropagation(); onEnter(input.value.trim()); }
  };
  const offBoard = on('board:opened', () => close());
  function close() {
    if (open !== close) return;
    open = null;
    ro.disconnect();
    offBoard();
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', key, true);
    pop.remove();
    onClose();
  }
  open = close;
  document.body.append(pop);
  move();
  ro.observe(pop);
  setTimeout(() => { if (open === close) document.addEventListener('pointerdown', outside, true); });
  document.addEventListener('keydown', key, true);
  input.focus();
  return { pop, input, close };
}

/** Asks for a short text next to `rect`. Resolves with it, or null. */
export function askText(rect, { title, placeholder, check = () => null, max = 40 }) {
  return new Promise((resolve) => {
    const err = h('div', { class: 'pop-err', role: 'alert' });
    let value = null;
    const p = fieldPopover(rect, {
      title, placeholder, max, cls: 'aiw-small',
      onEnter: (v) => {
        const bad = v ? check(v) : ' ';
        if (bad) { err.textContent = bad.trim(); return; }
        value = v;
        p.close();
      },
      onClose: () => resolve(value),
    });
    p.pop.append(err);
    p.input.addEventListener('input', () => { err.textContent = ''; });
  });
}

/** The answer as it will look, read-only. */
function preview(result) {
  return buildItems(result).map((it) => {
    if (it.type === 'checklist') {
      return h('div', {}, it.title ? h('div', { class: 'aiw-strong', dir: 'auto' }, it.title) : null,
        it.rows.map((r) => h('div', { class: 'aiw-row', dir: 'auto' },
          h('span', { class: `cl-check${r.done ? ' on' : ''}`, 'aria-hidden': 'true' }, icon('check', 12)), h('span', {}, r.text))));
    }
    if (it.type === 'table') {
      const read = tableReader(it);
      return h('table', { class: 'aiw-table' }, h('tbody', {}, it.rows.map((r, i) => h('tr', {},
        it.cols.map((c) => h(i ? 'td' : 'th', { dir: 'auto' }, read(r, c)))))));
    }
    const body = h('div', { class: 'aiw-tx' });
    if (it.html) body.append(sanitizedNodes(it.html)); else body.textContent = it.text;
    return h('div', { class: `aiw-block s-${it.style}`, dir: 'auto' }, it.style === 'bullet' ? h('span', { class: 'bullet', 'aria-hidden': 'true' }, '•') : null, body);
  });
}

function noteFor(items, part) {
  const cut = (s) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > 60 ? `${t.slice(0, 60)}…` : t; };
  if (part) return `“${cut(part.mid.text)}”`;
  if (items.length > 1) return `${items.length} ${api.mode() === 'space' ? 'cards' : 'blocks'}`;
  return cut(itemText(items[0]));
}

/** prefs: { recent: [string], save() } keeps the last instructions. */
export async function openAsk(items, info, prefs) {
  const { part = null } = info;
  const rect = rectOf(items, part); // before a dialog can take the selection away
  if (!(await ensureAi())) return;
  const held = holdItems(items);
  const text = part ? (items[0].type === 'text' ? STYLE_MARK[items[0].style] || '' : '') + part.mid.text : sourceText(items);
  let run = 0; // the newest request; older answers are dropped
  let busy = false;
  let result = null;
  let asked = '';

  const recent = h('div', { class: 'aiw-recent' });
  const out = h('div', { class: 'aiw-out', tabindex: '-1', role: 'region', 'aria-label': 'Preview' });
  const replaceBtn = h('button', { class: 'btn primary', onclick: () => apply('replace') }, 'Replace');
  const again = iconBtn('refresh-cw', 'Try again', () => ask(p.input.value.trim(), true));
  if (!part && hasVerbatim(items)) replaceBtn.hidden = true; // code and equations are never replaced
  const actions = h('div', { class: 'aiw-actions' }, replaceBtn,
    h('button', { class: 'btn', onclick: () => apply('after') }, 'Add below'),
    h('button', { class: 'btn', onclick: () => p.close() }, 'Discard'), again);
  const wait = h('div', { class: 'aiw-wait', role: 'status' }, h('span', { class: 'ai-spin', 'aria-hidden': 'true' }), 'Working…');

  const p = fieldPopover(rect, {
    title: 'Ask AI', note: noteFor(items, part), placeholder: 'Tell AI what to do with this',
    keep: () => busy || !!result,
    onEnter: (v) => ask(v),
    onClose: () => { run++; },
  });
  p.pop.append(recent, wait, out, actions);

  function draw() {
    recent.hidden = busy || !!result || !prefs.recent.length;
    recent.replaceChildren(h('div', { class: 'menu-label' }, 'Recent'), ...prefs.recent.map((s) => h('button', {
      class: 'menu-item', title: s, onclick: () => { p.input.value = s; ask(s); },
    }, icon('history', 15), h('span', { class: 'aiw-cut', dir: 'auto' }, s))));
    wait.hidden = !busy;
    out.hidden = actions.hidden = busy || !result;
  }

  async function ask(v, force = false) {
    if (!v || busy || (result && v === asked && !force)) return;
    const mine = ++run;
    busy = true;
    asked = v;
    draw();
    const r = await runAi('instruct', { text, options: { instruction: v }, quiet: true });
    if (mine !== run) return; // closed meanwhile
    busy = false;
    if (r) {
      result = r;
      prefs.recent = [v, ...prefs.recent.filter((s) => s !== v)].slice(0, RECENT);
      prefs.save();
      out.replaceChildren(...preview(r));
      out.scrollTop = 0;
    }
    draw();
    if (r) (replaceBtn.hidden ? replaceBtn.nextElementSibling : replaceBtn).focus(); else p.input.focus();
  }

  function apply(where) {
    const r = result;
    p.close();
    const now = held();
    if (!now || !r) return;
    const { board, items: live } = now;
    if (where === 'after') {
      const made = buildItems(r);
      addNear(board, live, made);
      commit('Added the answer', made[0]);
      return;
    }
    const cur = part ? (live[0].text || '') === part.all.text : live.length === items.length && sourceText(live) === text;
    if (!cur) { toast('The text changed while AI was working, so the result was not added.'); return; }
    if (part) {
      // One plain paragraph goes back into the sentence it came from.
      const only = Array.isArray(r.blocks) && r.blocks.length === 1 && r.blocks[0].style === 'p';
      if (only) replaceInline(live[0], part, cleanInline(r.blocks[0].html, part.mid.html || ''));
      else applyToPart(board, r, live[0], part);
    } else {
      place(board, buildItems(r, live), { replace: live });
    }
    commit('Replaced');
  }

  draw();
}
