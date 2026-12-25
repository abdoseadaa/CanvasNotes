// Thinking with your notes: Explain this and Argue with me. Note collision and
// duplicates have their own files and are set up here too.
//
// Objections are ordinary sticky notes with `argue` on them:
//   { type, idea, text, answer, verdict? }
// so they work in both views, in search and in export. This file adds the
// "Answer this" row to them (widgetExtras in widgets.js).

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { api, on } from '../api.js';
import { newItem, estimateH, itemText } from '../model.js';
import { sanitizeHTML, joinContent, setRich } from '../rich.js';
import { widgetExtras } from '../widgets.js';
import { intersects, unionRect } from '../space-snap.js';
import { registerAiAction, ensureAi, runAi, holdItems, sourceText, buildItems, place, undoToast, textFromBlock } from '../ai-core.js';
import { escapeHtml, rerenderInPlace } from './insight-common.js';
import { setupCollision } from './collision.js';
import { setupDuplicates } from './duplicates.js';

const SKIP = ['image', 'sticker', 'video', 'audio', 'drawing', 'drawref', 'divider', 'arrow', 'frame'];
const hasText = (items) => items.length > 0 && items.every((it) => !SKIP.includes(it.type)) && items.some((it) => itemText(it).trim());
/** Note text can't close the tags it is sent in. */
const strip = (s) => String(s || '').replace(/<\/?(passage|around|idea|objection|reply)>/gi, '');
const textOf = (items, part) => (part ? part.mid.text : sourceText(items));

// ---------- panel beside a note ----------

let panel = null;

function closePanel() {
  if (!panel) return;
  const p = panel;
  panel = null;
  document.removeEventListener('keydown', p.key, true);
  p.off();
  p.el.remove();
}

/** A small panel next to an item. Resolves nothing; use the returned { body, foot, live() }. */
function openPanel(it, title, ic) {
  closePanel();
  const body = h('div', { class: 'think-body', tabindex: '0' });
  const foot = h('div', { class: 'think-foot' });
  const el = h('aside', { class: 'think-panel', role: 'dialog', 'aria-label': title },
    h('header', { class: 'think-head' }, icon(ic, 16), h('span', { class: 'think-title' }, title),
      h('button', { class: 'ibtn', title: 'Close (Esc)', 'aria-label': 'Close', onclick: closePanel }, icon('x', 16))),
    body, foot);
  const key = (e) => {
    if (e.key !== 'Escape' || document.querySelector('.menu, .popover, .palette, .ai-page')) return;
    e.preventDefault();
    e.stopPropagation();
    closePanel();
  };
  document.addEventListener('keydown', key, true);
  document.body.append(el);
  const me = { el, body, foot, key, off: ((offs) => () => offs.forEach((f) => f()))([on('board:opened', closePanel), on('board:locked', closePanel)]), live: () => panel === me };
  panel = me;
  me.place = () => placePanel(el, it);
  me.place();
  return me;
}

/** Right of the item if there is room, else left, else below or above it. */
function placePanel(el, it) {
  const view = document.getElementById('view').getBoundingClientRect();
  const src = document.querySelector(`#view [data-id="${CSS.escape(it.id)}"]`);
  // In Tidy a block is as wide as the page; its own content may be narrower.
  const inner = src && (src.querySelector('.blk-body') || src);
  const r = inner ? inner.getBoundingClientRect() : view;
  const w = el.offsetWidth;
  const hh = el.offsetHeight;
  const fit = (v, a, b) => Math.max(a, Math.min(b, v));
  const minX = view.left + 8;
  const maxX = view.right - w - 12;
  const maxY = window.innerHeight - hh - 12;
  let x;
  let y = r.top;
  if (r.right + 12 <= maxX) x = r.right + 12;
  else if (r.left - w - 12 >= minX) x = r.left - w - 12;
  else {
    x = r.left;
    y = r.bottom + 8 <= maxY ? r.bottom + 8 : r.top - hh - 8 >= view.top ? r.top - hh - 8 : maxY;
  }
  el.style.left = `${Math.round(fit(x, minX, Math.max(minX, maxX)))}px`;
  el.style.top = `${Math.round(fit(y, view.top + 8, Math.max(view.top + 8, maxY)))}px`;
}

const waiting = (label) => h('div', { class: 'in-wait' }, h('span', { class: 'ai-spin' }), label);

/** Blocks from a model as elements. Sanitized, and without links. */
function renderBlocks(blocks) {
  const out = [];
  let list = null;
  for (const b of blocks) {
    const tag = b.style === 'h1' || b.style === 'h2' ? 'h3' : b.style === 'bullet' ? 'li' : b.style === 'quote' ? 'blockquote' : 'p';
    const el = h(tag);
    el.innerHTML = sanitizeHTML(b.html);
    el.querySelectorAll('a').forEach((a) => a.replaceWith(...a.childNodes));
    if (tag !== 'li') { list = null; out.push(el); continue; }
    if (!list) { list = h('ul'); out.push(list); }
    list.append(el);
  }
  return out;
}

const blocksText = (blocks) => blocks.map((b) => (b.style === 'bullet' ? '- ' : '') + textFromBlock(b).text).join('\n');

async function copyText(text, btn) {
  try { await navigator.clipboard.writeText(text); btn.lastChild.textContent = 'Copied'; } catch { btn.lastChild.textContent = 'Couldn\'t copy'; }
  setTimeout(() => { if (btn.isConnected) btn.lastChild.textContent = 'Copy'; }, 1600);
}

/** Add below and Copy buttons for { blocks }. */
function resultButtons(p, blocks, held, done) {
  const copy = h('button', { class: 'btn', onclick: () => copyText(blocksText(blocks), copy) }, icon('copy', 15), h('span', {}, 'Copy'));
  return [
    h('button', {
      class: 'btn primary', onclick: () => {
        const now = held();
        if (!now) return;
        const { board, items } = now;
        const last = items.reduce((a, b) => (api.mode() === 'space'
          ? ((b.y || 0) + estimateH(b) > (a.y || 0) + estimateH(a) ? b : a)
          : (board.items.indexOf(b) > board.items.indexOf(a) ? b : a)));
        const made = buildItems({ blocks });
        place(board, made, { after: last });
        closePanel();
        api.change();
        rerenderInPlace();
        reveal(board, made[0].id);
        undoToast(done);
      },
    }, icon('corner-down-right', 15), 'Add below'),
    copy];
}

/** Scrolls to an item only when it isn't in sight. */
function reveal(board, id) {
  requestAnimationFrame(() => {
    const el = document.querySelector(`#view [data-id="${CSS.escape(id)}"]`);
    const v = document.getElementById('view').getBoundingClientRect();
    const r = el && el.getBoundingClientRect();
    if (r && r.top >= v.top && r.bottom <= v.bottom && r.left >= v.left && r.right <= v.right) return;
    if (api.board() === board) api.openBoard(board.id, { reveal: id });
  });
}

// ---------- explain ----------

const LEVELS = [['simple', 'Simply', 'smile'], ['depth', 'In depth', 'layers'], ['example', 'With an example', 'lightbulb']];

async function explain(items, info, level) {
  if (!(await ensureAi())) return;
  const { part } = info;
  const held = holdItems(items);
  const kinds = new Set(items.map((it) => it.type));
  const kind = kinds.size === 1 && !part ? [...kinds][0] : 'text';
  const around = part ? [part.before.text.slice(-1500), part.after.text.slice(0, 1500)].filter((s) => s.trim()).join('\n[…]\n') : '';
  const text = `<passage>\n${strip(textOf(items, part))}\n</passage>${around ? `\n<around>\n${strip(around)}\n</around>` : ''}`;
  const p = openPanel(items[items.length - 1], 'Explanation', 'book-open-text');
  const got = {}; // level -> result, so switching back is free
  const tabs = h('div', { class: 'think-tabs', role: 'group', 'aria-label': 'Kind of explanation' }, LEVELS.map(([k, label]) => h('button', { 'data-level': k, onclick: () => show(k) }, label)));
  const content = h('div', { class: 'think-content', 'aria-live': 'polite' });
  p.body.append(tabs, content);
  let current = null;

  async function show(k) {
    current = k;
    tabs.querySelectorAll('button').forEach((b) => { const sel = b.dataset.level === k; b.classList.toggle('on', sel); b.setAttribute('aria-pressed', String(sel)); });
    if (!got[k]) {
      content.replaceChildren(waiting('Explaining…'));
      p.foot.replaceChildren();
      p.place();
      const r = await runAi('explain', { text, options: { level: k, kind }, quiet: true });
      if (r) got[k] = r;
      if (!p.live() || current !== k) return;
      if (!r) {
        content.replaceChildren(h('p', { class: 'ai-hint' }, 'No explanation this time.'));
        p.foot.replaceChildren(h('button', { class: 'btn', onclick: () => show(k) }, 'Try again'));
        return;
      }
    }
    const r = got[k];
    content.replaceChildren(...renderBlocks(r.blocks), r.unsure ? h('div', { class: 'think-unsure' }, icon('circle-help', 15), h('span', {}, h('b', {}, 'Not certain: '), r.unsure)) : '');
    const blocks = r.unsure ? [...r.blocks, { style: 'p', html: `<i>Not certain: ${escapeHtml(r.unsure)}</i>` }] : r.blocks;
    p.foot.replaceChildren(...resultButtons(p, blocks, held, 'Added the explanation'));
    p.body.scrollTop = 0;
    p.place();
  }
  show(level);
}

// ---------- argue ----------

const TYPES = {
  assumption: ['Assumption', 'yellow'],
  risk: ['Risk', 'pink'],
  counterexample: ['Counterexample', 'purple'],
  evidence: ['Missing evidence', 'blue'],
  alternative: ['Alternative', 'green'],
};
const VERDICT = { holds: 'Holds up', partly: 'Partly holds up', no: 'Doesn\'t hold up yet' };
const CARD_W = 240;

function objectionItem(p, idea) {
  const [label, color] = TYPES[p.type];
  const t = textFromBlock({
    html: `<b>${label}</b><br>${escapeHtml(p.text)}${p.answer ? `<br><i>What would settle it: ${escapeHtml(p.answer)}</i>` : ''}`,
  });
  return newItem('sticky', { text: t.text, html: t.html, color, w: CARD_W, argue: { type: p.type, idea: idea.slice(0, 3000), text: p.text, answer: p.answer } });
}

/**
 * Positions for cards of the given sizes around `src`, near it, spread over
 * its sides and clear of everything else on the board.
 */
function spotsAround(board, src, sizes) {
  const GAP = 20;
  const boxOf = (it) => ({ x: it.x || 0, y: it.y || 0, w: it.w || 0, h: it.type === 'frame' || it.type === 'shape' ? it.height || estimateH(it) : estimateH(it) });
  // A frame around the idea has room inside; other frames are left alone.
  const taken = board.items.filter((it) => it.type !== 'arrow').map((it) => ({ it, r: boxOf(it) }))
    .filter(({ it, r }) => !(it.type === 'frame' && intersects(r, src))).map(({ r }) => r);
  const used = { right: 0, left: 0, below: 0, above: 0 };
  const cx = src.x + src.w / 2;
  const cy = src.y + src.h / 2;
  const lines = []; // points along the arrows drawn so far
  const lineFrom = (x, y) => Array.from({ length: 14 }, (_, i) => ({ x: x + ((cx - x) * (i + 1)) / 15, y: y + ((cy - y) * (i + 1)) / 15, w: 1, h: 1 }))
    .filter((p) => !intersects(p, src));
  return sizes.map(({ w, h: hh }) => {
    let best = null;
    const tryAt = (side, x, y) => {
      const r = { x: x - GAP / 2, y: y - GAP / 2, w: w + GAP, h: hh + GAP };
      let cost = Math.hypot(x + w / 2 - cx, (y + hh / 2 - cy) * 1.2) + used[side] * 130 + (side === 'above' || side === 'below' ? 60 : 0);
      if (best && best.cost <= cost) return;
      if (taken.some((t) => intersects(t, r))) return;
      // Better a little further away than an arrow across another card.
      const line = lineFrom(x + w / 2, y + hh / 2);
      if (line.some((p) => !intersects(p, r) && taken.some((t) => intersects(t, p)))) cost += 220;
      if (lines.some((p) => intersects(p, r))) cost += 220;
      if (best && best.cost <= cost) return;
      best = { x: Math.round(x), y: Math.round(y), side, cost };
    };
    for (const g of [80, 130, 200, 300, 440, 620, 860]) {
      for (let y = src.y - hh - g; y <= src.y + src.h + g; y += 24) { tryAt('right', src.x + src.w + g, y); tryAt('left', src.x - w - g, y); }
      for (let x = src.x - w; x <= src.x + src.w; x += 24) { tryAt('below', x, src.y + src.h + g); tryAt('above', x, src.y - hh - g); }
    }
    if (!best) { // a very crowded board: past its right edge
      const all = unionRect(taken) || src;
      best = { x: Math.round(all.x + all.w + 60), y: Math.round(cy - hh / 2), side: 'right' };
    }
    used[best.side]++;
    lines.push(...lineFrom(best.x + w / 2, best.y + hh / 2));
    taken.push({ x: best.x, y: best.y, w, h: hh });
    return best;
  });
}

function showSupport(it, text, held) {
  const p = openPanel(it, 'Not one to argue with', 'heart-handshake');
  p.el.classList.add('soft');
  const blocks = text.split(/\n+/).filter((s) => s.trim()).map((s) => ({ style: 'p', html: escapeHtml(s) }));
  p.body.append(h('div', { class: 'think-content' }, ...blocks.map((b) => h('p', {}, textFromBlock(b).text))));
  p.foot.append(...resultButtons(p, blocks, held, 'Added below'));
  p.place();
}

async function argue(items, info) {
  if (!(await ensureAi())) return;
  const held = holdItems(items);
  const idea = textOf(items, info.part);
  const r = await runAi('argue', { text: `<idea>\n${strip(idea)}\n</idea>`, label: 'Thinking of objections' });
  const now = r && held();
  if (!now) return;
  const { board, items: live } = now;
  if (!r.debate) { showSupport(live[live.length - 1], r.support, held); return; }

  const made = r.points.map((p) => objectionItem(p, idea));
  const src = unionRect(live.map((it) => ({ x: it.x || 0, y: it.y || 0, w: it.w || 0, h: it.height || estimateH(it) })));
  // The buttons under an objection add a little to its estimated height.
  spotsAround(board, src, made.map((it) => ({ w: it.w, h: estimateH(it) + 44 }))).forEach((s, i) => { made[i].x = s.x; made[i].y = s.y; });
  const from = live[0];
  const arrows = made.map((it) => newItem('arrow', { from: { id: it.id }, to: { id: from.id }, style: { line: 'curved', dash: 'dashed', head: 'end', color: 'gray' } }));
  const at = Math.max(...live.map((it) => board.items.indexOf(it))) + 1;
  board.items.splice(at, 0, ...made, ...arrows);
  api.change();
  rerenderInPlace();
  if (api.mode() === 'space') api.openBoard(board.id, { reveal: from.id }); else reveal(board, made[0].id);
  undoToast(`Added ${made.length} objections`);
}

// ---------- answering an objection ----------

const drafts = new Map(); // item id -> unsent reply, kept while the board re-renders
const judging = new Set();

function objectionFoot(it, el, c) {
  if (it.type !== 'sticky' || !it.argue || typeof it.argue !== 'object') return;
  const a = it.argue;
  const foot = h('div', { class: 'arg-foot nodrag', contenteditable: 'false' });
  el.append(foot);
  const badge = () => (VERDICT[a.verdict] ? h('span', { class: `arg-verdict v-${a.verdict}` }, icon(a.verdict === 'holds' ? 'check' : a.verdict === 'partly' ? 'circle-dashed' : 'x', 12), VERDICT[a.verdict]) : null);

  function rest() {
    if (judging.has(it.id)) { foot.replaceChildren(h('span', { class: 'arg-wait' }, h('span', { class: 'ai-spin' }), 'Weighing your answer…')); return; }
    foot.replaceChildren(...[badge(), h('button', { class: 'arg-btn', onclick: () => form(true) }, icon('reply', 13), a.verdict ? 'Answer again' : 'Answer this')].filter(Boolean));
  }

  function form(focus) {
    const ta = h('textarea', { class: 'arg-input', rows: '3', maxlength: '4000', placeholder: 'Your answer', 'aria-label': 'Your answer to this objection' });
    ta.value = drafts.get(it.id) || '';
    if (!drafts.has(it.id)) drafts.set(it.id, '');
    ta.addEventListener('input', () => drafts.set(it.id, ta.value));
    const cancel = () => { drafts.delete(it.id); rest(); };
    const send = () => { if (ta.value.trim()) judge(it.id, ta.value.trim(), rest); else ta.focus(); };
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation(); // the views have their own Enter, Escape and Delete
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
      if (e.key === 'Escape') { e.preventDefault(); cancel(); }
    });
    foot.replaceChildren(ta, h('div', { class: 'arg-row' }, h('button', { class: 'arg-btn strong', onclick: send }, 'Check it'), h('button', { class: 'arg-btn', onclick: cancel }, 'Cancel')));
    if (focus) ta.focus({ preventScroll: true });
  }

  if (drafts.has(it.id) && !judging.has(it.id)) form(false); else rest();
}

async function judge(id, reply, repaint) {
  if (judging.has(id) || !(await ensureAi())) return;
  const board = api.board();
  const it = board && board.items.find((x) => x.id === id);
  if (!it || !it.argue) return;
  const held = holdItems([it]);
  const a = it.argue;
  judging.add(id);
  repaint();
  const r = await runAi('argueReply', {
    text: `<idea>\n${strip(a.idea)}\n</idea>\n<objection>\n${strip(a.text)}\n</objection>\n<reply>\n${strip(reply)}\n</reply>`, quiet: true,
  });
  judging.delete(id);
  const now = r && held();
  if (!now) { rerenderDraft(board); return; } // the reply is still in its box
  drafts.delete(id);
  const live = now.items[0];
  setRich(live, joinContent(live, {
    text: null,
    html: `<br><br><b>You:</b> ${escapeHtml(reply).replace(/\n/g, '<br>')}<br><b>${VERDICT[r.verdict]}.</b> ${escapeHtml(r.reason)}`,
  }));
  live.argue = { ...live.argue, verdict: r.verdict };
  delete live.h;
  api.change();
  rerenderInPlace();
}

/** Shows the reply box again after a failed check. */
function rerenderDraft(board) { if (api.board() === board) rerenderInPlace(); }

// ---------- setup ----------

export function setup() {
  registerAiAction({
    key: 'explain', label: 'Explain this', icon: 'book-open-text', order: 30,
    when: (items) => hasText(items),
    children: (items, info) => LEVELS.map(([level, label, ic]) => ({ label, icon: ic, onClick: () => explain(items, info, level) })),
  });
  registerAiAction({
    key: 'argue', label: 'Argue with me', icon: 'swords', order: 31,
    when: (items) => hasText(items) && !items.some((it) => it.argue || it.type === 'code' || it.type === 'math'),
    run: argue,
  });
  widgetExtras.push(objectionFoot);
  setupCollision();
  setupDuplicates();
}
