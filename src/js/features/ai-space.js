// AI on the canvas: brainstorm a mind map, expand an idea, group cards into
// frames. Also "Tidy up layout", which needs no AI.
//
// The model returns words and groups (main/ai-tasks/space.js); where things go
// is worked out here with space-layout.js. A mind map is ordinary text cards
// joined by arrows, so parents and children are read from the arrows and maps
// drawn by hand work too. In board.items a map is an outline: the center, then
// each branch followed by its ideas.

import { h, clamp } from '../dom.js';
import { api, registerCommand, registerInsert, registerItemActions } from '../api.js';
import { newItem, estimateH, itemText } from '../model.js';
import { TINTS, TINTABLE } from '../tints.js';
import { ARROW_STYLE } from '../objects.js';
import { unionRect, intersects } from '../space-snap.js';
import { renderWidget } from '../widgets.js';
import { toast } from '../ui.js';
import {
  registerAiAction, runAi, ensureAi, refreshAi, aiState, aiFeatureOn, aiFail, holdItems, undoToast, sourceText,
} from '../ai-core.js';
import {
  COL_GAP, centerOf, contains, findSpot, clearLane, walls, readingOrder, gridLayout, sideLayout, rowLayout, splitSides, mapLayout,
} from '../space-layout.js';

const LABEL_H = 28; // a frame's name sits this far above it
const FRAME_PAD = 24;
const IDEA_W = 340; // at most; short ideas get narrower cards
const MAX_CARDS = 400; // sent to AI in one go
const NO_TEXT = { image: 'image', sticker: 'sticker', drawing: 'drawing', drawref: 'drawing', video: 'video', shape: 'shape', audio: 'voice note', pdf: 'PDF', link: 'web link', site: 'web page' };
// Arrows have no pink, so pink branches get red ones.
const ARROW_COLOR = { yellow: 'yellow', pink: 'red', blue: 'blue', green: 'green', purple: 'purple' };

const isArrow = (it) => it.type === 'arrow';
const isFrame = (it) => it.type === 'frame';
const isCard = (it) => !!it && !isArrow(it) && !isFrame(it);
const cardText = (it) => (isCard(it) ? sourceText([it]).trim() : '');
const tintOf = (it) => (TINTABLE.includes(it.type) && TINTS.includes(it.color) ? it.color : null);

// ---------- the canvas ----------

const spaceEl = () => document.querySelector('#view .space');
const worldEl = () => document.querySelector('#view .space > .world');

/** Card elements in Space by item id. */
function cardEls() {
  const world = worldEl();
  return new Map(world ? [...world.children].filter((el) => el.dataset.id).map((el) => [el.dataset.id, el]) : []);
}

/** A function giving an item's box, with the size it has on screen. */
function measured() {
  const els = cardEls();
  return (it) => {
    const el = els.get(it.id);
    return { x: it.x, y: it.y, w: (el && el.offsetWidth) || it.w, h: (el && el.offsetHeight) || it.height || estimateH(it) };
  };
}

/** The same from the board data alone: cheaper, for menus. */
const boxOf = (it) => ({ x: it.x, y: it.y, w: it.w, h: isFrame(it) ? it.height || estimateH(it) : estimateH(it) });
const withLabel = (r) => ({ x: r.x, y: r.y - LABEL_H, w: r.w, h: r.h + LABEL_H });

const nextFrame = () => new Promise((r) => { const t = setTimeout(r, 200); requestAnimationFrame(() => { clearTimeout(t); r(); }); });

/**
 * Switches the board to Space if needed and waits until its cards have their
 * real sizes. (The app also takes in changes made while a view first renders
 * without an undo step, so nothing may be changed before that's over.)
 */
async function toSpace() {
  const board = api.board();
  if (!board) return false;
  if (api.mode() !== 'space') {
    api.setMode('space');
    for (let i = 0; i < 4; i++) await nextFrame();
    const imgs = [...document.querySelectorAll('#view .space img')].filter((i) => !i.complete);
    await Promise.race([Promise.all(imgs.map((i) => i.decode().catch(() => {}))), new Promise((r) => setTimeout(r, 800))]);
    await nextFrame();
  }
  return api.board() === board && api.mode() === 'space';
}

/** Selected items in Space. */
function selection() {
  const ids = new Set([...document.querySelectorAll('#view .space > .world > .sitem.selected')].map((el) => el.dataset.id));
  return api.mode() === 'space' && api.board() ? api.board().items.filter((it) => ids.has(it.id)) : [];
}

/** The view as it is right now (board.view is saved a moment later). */
function liveView() {
  const world = worldEl();
  const m = new DOMMatrixReadOnly(world ? world.style.transform : '');
  return { x: Math.round(m.e), y: Math.round(m.f), z: Math.round(m.a * 1000) / 1000 || 1 };
}

/** A view that shows all of `r`, near the current zoom when it fits. */
function viewOf(r) {
  const root = spaceEl();
  const [W, H] = [root.clientWidth, root.clientHeight];
  const fit = Math.min(Math.max(200, W - 180) / r.w, Math.max(200, H - 120) / r.h);
  const z = Math.round(clamp(Math.min(fit, clamp(liveView().z, 0.7, 1)), 0.2, 1) * 1000) / 1000;
  const c = centerOf(r);
  return { x: Math.round(70 + (W - 70) / 2 - c.x * z), y: Math.round(H / 2 - c.y * z), z };
}

/** Is all of `r` on screen now, clear of the toolbar? */
function onScreen(r) {
  const root = spaceEl();
  const v = liveView();
  const [x, y] = [r.x * v.z + v.x, r.y * v.z + v.y];
  return x >= 64 && y >= 8 && x + r.w * v.z <= root.clientWidth - 8 && y + r.h * v.z <= root.clientHeight - 8;
}

/**
 * Saves changes already made to the board as one undo step, draws them and
 * shows `area`. Cards slide from their box in `from` (id -> { x, y }).
 */
function commit(board, { area, from, msg, always = false }) {
  const old = liveView();
  board.view = always || !onScreen(area) ? viewOf(area) : old;
  api.change();
  api.rerender();
  slide(board, from, old);
  undoToast(msg);
}

function slide(board, from, old) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || from.size > 200) return;
  const els = cardEls();
  const made = new Set(from.fresh || []);
  const opts = { duration: 260, easing: 'cubic-bezier(0.2, 0, 0, 1)' };
  const world = worldEl();
  if (world) {
    const to = world.style.transform;
    const was = `translate(${old.x}px, ${old.y}px) scale(${old.z})`;
    if (to !== was) world.animate([{ transform: was }, { transform: to }], opts);
  }
  for (const it of board.items) {
    const el = els.get(it.id);
    if (!el) continue;
    const a = from.get(it.id);
    if (a) {
      const start = { transform: `translate(${a.x - it.x}px, ${a.y - it.y}px)` };
      if (made.has(it.id)) start.opacity = 0;
      el.animate([start, { transform: 'none' }], opts);
    } else if (made.has(it.id) || (isArrow(it) && (from.has(it.from && it.from.id) || from.has(it.to && it.to.id)))) {
      // Arrows are drawn where they end up, so they come in once cards are nearly there.
      el.animate([{ opacity: 0 }, { opacity: 0, offset: 0.55 }, { opacity: 1 }], { ...opts, duration: 420 });
    }
  }
}

// ---------- frames and obstacles ----------

/** The smallest of `frames` ({ it, r }) that holds the middle of a box. */
function holderOf(r, frames, self) {
  let best = null;
  for (const f of frames) {
    if (f.it === self || !contains(f.r, centerOf(r))) continue;
    if (!best || f.r.w * f.r.h < best.r.w * best.r.h) best = f;
  }
  return best;
}

/**
 * Boxes new or moved cards have to keep clear of: every card and frame not in
 * `skip`. For a frame around `inside`, only its border counts.
 */
function obstacles(board, rect, { skip = new Set(), inside = null } = {}) {
  const out = [];
  for (const it of board.items) {
    if (isArrow(it) || skip.has(it.id)) continue;
    const r = rect(it);
    if (!isFrame(it)) out.push(r);
    else if (inside && contains(r, centerOf(inside))) out.push(...walls(r), { x: r.x, y: r.y - LABEL_H, w: r.w, h: LABEL_H });
    else out.push(withLabel(r));
  }
  return out;
}

const shifted = (r, { dx, dy }) => ({ ...r, x: r.x + dx, y: r.y + dy });

// ---------- mind maps ----------

/** Who points at whom: { parents, children }, both id -> [item]. */
function links(board) {
  const byId = new Map(board.items.filter(isCard).map((it) => [it.id, it]));
  const parents = new Map();
  const children = new Map();
  const add = (m, k, v) => { const l = m.get(k) || []; if (!l.includes(v)) l.push(v); m.set(k, l); };
  for (const a of board.items) {
    if (!isArrow(a) || !a.from || !a.to) continue;
    const p = byId.get(a.from.id);
    const c = byId.get(a.to.id);
    if (!p || !c || p === c) continue;
    add(children, p.id, c);
    add(parents, c.id, p);
  }
  return { parents: (it) => parents.get(it.id) || [], children: (it) => children.get(it.id) || [] };
}

/** Gives new text cards a snug width and their real height by drawing them out of sight. */
function sizeUp(items, maxW) {
  const world = h('div', { class: 'world' });
  const box = h('div', { class: 'space as-measure', 'aria-hidden': 'true' }, world);
  document.querySelector('#view').append(box);
  const made = items.map((it) => {
    const content = renderWidget(it, { mode: 'space', change() {}, remove() {} });
    const el = h('div', { class: `sitem t-${it.type}`, style: { width: 'max-content', maxWidth: `${maxW}px` } }, content);
    world.append(el);
    return { it, el, content };
  });
  for (const { it, el } of made) it.w = clamp(Math.ceil(el.getBoundingClientRect().width) + 1, 90, maxW);
  for (const { it, el } of made) { el.style.width = `${it.w}px`; el.style.maxWidth = 'none'; }
  for (const { it, el, content } of made) { it.h = el.offsetHeight; if (content.cnDestroy) content.cnDestroy(); }
  box.remove();
}

const node = (it, kids = []) => ({ id: it.id, w: it.w, h: it.h, kids });
/** `flow` keeps the arrow leaving sideways ('h') or up and down ('v'); see space-objects.js. */
const arrowTo = (from, to, color, flow = 'h') => newItem('arrow', {
  from: { id: from.id }, to: { id: to.id }, flow, style: { ...ARROW_STYLE, color: ARROW_COLOR[color] || 'gray' },
});

/** Puts new cards after `card` and the ideas that already follow it, so Tidy reads as an outline. */
function insertAfterIdeas(board, card, cards) {
  const { children } = links(board);
  const below = new Set([card]);
  for (const it of below) children(it).forEach((c) => below.add(c));
  let at = board.items.indexOf(card);
  for (let i = at + 1; i < board.items.length; i++) {
    if (below.has(board.items[i])) at = i; else if (!isArrow(board.items[i])) break;
  }
  board.items.splice(at + 1, 0, ...cards);
}

/** Loose cards go above the first frame, or Tidy would show them under its name. */
function insertLoose(board, cards) {
  const at = board.items.findIndex(isFrame);
  board.items.splice(at < 0 ? board.items.length : at, 0, ...cards);
}

/** Lifts new cards above the others, in case one is dragged over them later. */
function raise(board, items) {
  const top = board.items.reduce((m, it) => Math.max(m, it.z || 0), 0) + 1;
  for (const it of items) it.z = top;
}

/** Makes a mind map around a card, or around a new card with `topic`. */
async function brainstorm({ card = null, topic = '' }) {
  const text = card ? cardText(card) : topic.trim();
  if (!text || !(await ready('mindmap'))) return;
  const held = holdItems(card ? [card] : []);
  const result = await runAi('mindmap', { text: text.slice(0, 12000), label: 'Brainstorming' });
  if (!result || !held() || !(await toSpace())) return;
  const now = held();
  if (!now) return;
  const { board } = now;
  const rect = measured();

  const middle = card ? now.items[0] : newItem('text', { style: 'h1', text: text.length <= 60 ? text : result.title || text.slice(0, 60) });
  if (!card) sizeUp([middle], 380);
  // The center's own color comes last, so the first branches stand out from it.
  const palette = [...TINTS].sort((a, b) => (a === tintOf(middle)) - (b === tintOf(middle)));
  const branches = result.branches.map((b, i) => {
    const color = palette[i % palette.length];
    return {
      color,
      it: newItem('text', { text: b.name, style: 'h2', color }),
      ideas: b.ideas.map((t) => newItem('text', { text: t, style: 'bullet', color })),
    };
  });
  sizeUp(branches.map((b) => b.it), 280);
  sizeUp(branches.flatMap((b) => b.ideas), IDEA_W);
  const sides = splitSides(branches.map((b) => node(b.it, b.ideas.map((i) => node(i)))));

  const root = spaceEl();
  const v = liveView();
  const eye = { x: (root.clientWidth / 2 + 35 - v.x) / v.z, y: (root.clientHeight / 2 - v.y) / v.z };
  const center = card ? rect(middle) : { x: Math.round(eye.x - middle.w / 2), y: Math.round(eye.y - middle.h / 2), w: middle.w, h: middle.h };
  const map = mapLayout(center, sides);
  let boxes;
  if (card) {
    // The card stays; each side moves out or up and down until it's clear.
    const others = obstacles(board, rect, { inside: center });
    boxes = [...map.r.length ? place(map.r, others, 'r', center) : [], ...map.l.length ? place(map.l, others, 'l', center) : []];
  } else {
    boxes = place([{ id: middle.id, ...center }, ...map.r, ...map.l], obstacles(board, rect), null, null, 48);
  }

  const cards = [...(card ? [] : [middle]), ...branches.flatMap((b) => [b.it, ...b.ideas])];
  const at = new Map(boxes.map((b) => [b.id, b]));
  for (const it of cards) Object.assign(it, { x: at.get(it.id).x, y: at.get(it.id).y });
  const arrows = branches.flatMap((b) => [arrowTo(middle, b.it, b.color), ...b.ideas.map((i) => arrowTo(b.it, i, b.color))]);
  raise(board, cards);
  if (card) insertAfterIdeas(board, middle, cards); else insertLoose(board, cards);
  board.items.push(...arrows);
  commit(board, { area: unionRect([...boxes, card ? center : boxes[0]]), from: growFrom(middle, cards, rect), msg: 'Added a mind map', always: true });
}

/** Moves boxes together to the nearest free spot, out to one side of `card` if given. */
function place(boxes, others, dir, card, pad = 24) {
  const block = unionRect(boxes);
  const spot = findSpot(block, others, { dir, pad, extra: card && clearLane(card, block, dir, others) });
  return boxes.map((b) => shifted(b, spot));
}

/** Where new cards start their slide: at the card they came from. */
function growFrom(origin, cards, rect) {
  const c = centerOf(rect(origin));
  const from = new Map(cards.filter((it) => it !== origin).map((it) => [it.id, { x: c.x - it.w / 2, y: c.y - it.h / 2 }]));
  from.fresh = cards.map((it) => it.id);
  return from;
}

/** Adds ideas under one card, on the side facing away from its parent. */
async function expandIdea(card) {
  if (!cardText(card) || !(await ready('mindmap-expand'))) return;
  const held = holdItems([card]);
  const text = JSON.stringify(ideaContext(api.board(), card));
  const result = await runAi('mindmap-expand', { text, label: 'Thinking of ideas' });
  if (!result || !held() || !(await toSpace())) return;
  const now = held();
  if (!now) return;
  const { board } = now;
  const it = now.items[0];
  const rect = measured();
  const net = links(board);
  const box = rect(it);
  const mid = centerOf(box);
  const parent = net.parents(it)[0];
  const kids = net.children(it);

  // Look like the ideas already there, or like the next level of an outline.
  const textKid = kids.find((k) => k.type === 'text');
  const style = textKid ? textKid.style || 'p' : it.type === 'text' && it.style === 'h1' ? 'h2' : 'bullet';
  const used = kids.map(tintOf).filter(Boolean);
  const own = tintOf(it) || (parent ? used[0] || 'blue' : null);
  const colors = result.ideas.map(() => {
    if (own) return own;
    // Around a plain center every idea gets a color of its own while they last.
    const c = TINTS.reduce((a, b) => (used.filter((u) => u === b).length < used.filter((u) => u === a).length ? b : a));
    used.push(c);
    return c;
  });
  const cards = result.ideas.map((t, i) => newItem('text', { text: t, style, color: colors[i] }));
  const dirs = awayFrom(box, parent && rect(parent));
  const flow = dirs[0] === 'd' || dirs[0] === 'u' ? 'v' : 'h';
  sizeUp(cards, flow === 'v' ? 220 : IDEA_W);

  const others = obstacles(board, rect, { inside: box });
  const nodes = cards.map((c) => node(c));
  const options = dirs.map((dir) => {
    const flat = flow === 'h';
    // Line up with ideas that are already on that side.
    const gaps = kids.map(rect).map((k) => (dir === 'r' ? k.x - box.x - box.w : dir === 'l' ? box.x - k.x - k.w : dir === 'd' ? k.y - box.y - box.h : box.y - k.y - k.h)).filter((g) => g >= 24);
    const gap = gaps.length ? Math.min(...gaps, 240) : COL_GAP;
    const laid = flat ? sideLayout(nodes, dir, gap) : rowLayout(nodes, dir, gap);
    const o = { dx: flat ? (dir === 'r' ? box.x + box.w : box.x) : Math.round(mid.x), dy: flat ? Math.round(mid.y) : (dir === 'd' ? box.y + box.h : box.y) };
    const start = laid.map((b) => shifted(b, o));
    const boxes = place(start, others, dir, box);
    return { boxes, cost: Math.abs(boxes[0].x - start[0].x) + Math.abs(boxes[0].y - start[0].y) };
  });
  const { boxes } = options.reduce((a, b) => (b.cost < a.cost ? b : a));

  cards.forEach((c, i) => Object.assign(c, { x: boxes[i].x, y: boxes[i].y }));
  raise(board, cards);
  insertAfterIdeas(board, it, cards);
  board.items.push(...cards.map((c, i) => arrowTo(it, c, colors[i], flow)));
  commit(board, { area: unionRect([...boxes, box]), from: growFrom(it, cards, rect), msg: cards.length === 1 ? 'Added 1 idea' : `Added ${cards.length} ideas` });
}

/** The directions ideas may grow in: away from the parent, or either side without one. */
function awayFrom(box, parent) {
  if (!parent) return ['r', 'l'];
  const a = centerOf(parent);
  const b = centerOf(box);
  const beside = parent.x + parent.w <= box.x || box.x + box.w <= parent.x;
  const stacked = parent.y + parent.h <= box.y || box.y + box.h <= parent.y;
  if (stacked && !beside) return [b.y >= a.y ? 'd' : 'u'];
  return [b.x >= a.x ? 'r' : 'l'];
}

/** What the model needs to know so it doesn't repeat ideas. */
function ideaContext(board, card) {
  const net = links(board);
  const short = (it) => cardText(it).replace(/\s+/g, ' ').slice(0, 300);
  const list = (items) => items.map(short).filter(Boolean).slice(0, 40);
  const path = [];
  const seen = new Set([card]);
  for (let p = net.parents(card)[0]; p && !seen.has(p) && path.length < 12; p = net.parents(p)[0]) { seen.add(p); path.unshift(p); }
  const siblings = net.parents(card).flatMap((p) => net.children(p)).filter((s) => s !== card);
  return { idea: cardText(card).slice(0, 6000), path: list(path), siblings: list([...new Set(siblings)]), children: list(net.children(card)) };
}

// ---------- group cards ----------

/** Cards that may be grouped: unlocked, not in a frame, not blank text or a divider. */
function loose(items, board, rect = boxOf) {
  const frames = board.items.filter(isFrame).map((it) => ({ it, r: rect(it) }));
  return items.filter((it) => isCard(it) && !it.locked && it.type !== 'divider' && (it.type !== 'text' || itemText(it).trim())
    && !holderOf(rect(it), frames));
}

/** `items`: the cards to group, or null for every loose card on the board. */
async function groupCards(items) {
  if (!(await ready('group-cards')) || !(await toSpace())) return;
  const cards = loose(items || api.board().items, api.board(), measured());
  if (cards.length < 3) { toast('Grouping needs at least three cards that are not locked or in a frame.'); return; }
  if (cards.length > MAX_CARDS) { toast(`That is too many cards for one go. Select up to ${MAX_CARDS}.`); return; }
  if (!cards.some(cardText)) { toast('These cards have no text to group them by.'); return; }
  const room = Math.min(600, Math.floor(48000 / cards.length) - 40);
  // Short ids: cheaper, and models copy them without mistakes.
  const ids = new Map(cards.map((it, i) => [`c${i + 1}`, it.id]));
  const text = JSON.stringify({
    cards: cards.map((it, i) => ({ id: `c${i + 1}`, text: cardText(it).replace(/\s+/g, ' ').slice(0, room) || `(${NO_TEXT[it.type] || it.type} without a caption)` })),
  });
  const held = holdItems(cards);
  const result = await runAi('group-cards', { text, label: 'Grouping cards' });
  if (!result || !held() || !(await toSpace())) return;
  const now = held();
  if (!now) return;
  const { board } = now;
  const rect = measured();
  // Cards locked, framed or deleted in the meantime are left alone.
  const free = new Map(loose(now.items, board, rect).map((it) => [it.id, it]));
  const groups = result.groups
    .map((g) => ({ name: g.name, cards: g.ids.map((id) => free.get(ids.get(id))).filter(Boolean) }))
    .filter((g) => g.cards.length);
  if (!groups.length) { toast('Those cards have moved, so they were not grouped.'); return; }

  const moving = groups.flatMap((g) => g.cards);
  const area0 = unionRect(moving.map(rect));
  const from = new Map(moving.map((it) => [it.id, { x: it.x, y: it.y }]));
  for (const g of groups) {
    g.cards.sort((a, b) => board.items.indexOf(a) - board.items.indexOf(b));
    g.grid = gridLayout(g.cards.map(rect));
    g.w = Math.max(200, g.grid.w + FRAME_PAD * 2);
    g.h = g.grid.h + FRAME_PAD * 2;
  }
  // The frames themselves form a grid too, each with its name above it.
  const all = gridLayout(groups.map((g) => ({ w: g.w, h: g.h + LABEL_H })), { gapX: 40, gapY: 32, ratio: 1.6 });
  const skip = new Set(moving.map((it) => it.id));
  const spot = findSpot({ x: area0.x, y: area0.y - LABEL_H, w: all.w, h: all.h }, obstacles(board, rect, { skip }), { pad: 32 });
  const x0 = area0.x + spot.dx;
  const y0 = area0.y - LABEL_H + spot.dy;
  const frames = groups.map((g, i) => {
    const f = newItem('frame', { title: g.name, x: Math.round(x0 + all.pos[i].x), y: Math.round(y0 + all.pos[i].y + LABEL_H), w: Math.round(g.w), height: Math.round(g.h) });
    g.cards.forEach((it, k) => moveTo(it, f.x + FRAME_PAD + g.grid.pos[k].x, f.y + FRAME_PAD + g.grid.pos[k].y));
    return f;
  });
  // In Tidy: each frame's name, then its cards, after everything that stayed.
  board.items = [...board.items.filter((it) => !skip.has(it.id)), ...groups.flatMap((g, i) => [frames[i], ...g.cards])];
  from.fresh = frames.map((f) => f.id);
  commit(board, {
    area: { x: x0, y: y0, w: all.w, h: all.h }, from, always: true,
    msg: `Grouped ${moving.length} cards into ${groups.length} ${groups.length === 1 ? 'frame' : 'frames'}`,
  });
}

function moveTo(it, x, y) {
  it.x = Math.round(x);
  it.y = Math.round(y);
  delete it.auto;
}

// ---------- tidy up layout ----------

/**
 * What a tidy-up moves, as units { it, r, kids }: loose cards, and selected
 * frames together with everything in them. When only cards inside one frame are
 * selected, those are lined up within it. Locked things stay put.
 */
function unitsOf(items, board, rect) {
  const frames = board.items.filter(isFrame).map((it) => ({ it, r: rect(it) }));
  const cards = items.filter((it) => isCard(it) && !it.locked).map((it) => ({ it, r: rect(it), kids: [], holder: holderOf(rect(it), frames) }));
  const units = cards.filter((c) => !c.holder);
  for (const f of frames) {
    if (!items.includes(f.it) || f.it.locked || holderOf(f.r, frames, f.it)) continue;
    const kids = board.items.filter((o) => o !== f.it && !isArrow(o) && contains(f.r, centerOf(rect(o))));
    if (!kids.some((k) => k.locked)) units.push({ it: f.it, r: withLabel(f.r), kids });
  }
  const holder = cards.length ? cards[0].holder : null;
  if (!units.length && holder && cards.every((c) => c.holder === holder)) return { units: cards, inside: holder };
  return { units, inside: null };
}

/** Splits units into trees joined by arrows ({ root }) and single ones. */
function trees(units, board) {
  const byId = new Map(units.map((u) => [u.it.id, u]));
  const out = new Map(units.map((u) => [u, []]));
  const into = new Map(units.map((u) => [u, []]));
  for (const a of board.items) {
    const p = isArrow(a) && a.from && byId.get(a.from.id);
    const c = isArrow(a) && a.to && byId.get(a.to.id);
    if (!p || !c || p === c || out.get(p).includes(c)) continue;
    out.get(p).push(c);
    into.get(c).push(p);
  }
  const reach = (start, next) => { const s = new Set([start]); for (const u of s) next(u).forEach((n) => s.add(n)); return s; };
  const near = (u) => [...out.get(u), ...into.get(u)];
  const seen = new Set();
  const singles = [];
  const roots = [];
  for (const u of units) {
    if (seen.has(u)) continue;
    const group = reach(u, near);
    group.forEach((x) => seen.add(x));
    if (group.size === 1) { singles.push(u); continue; }
    // The center: a card nothing points at, with the most below it.
    const list = [...group];
    const tops = list.filter((x) => !into.get(x).length);
    const score = (x) => (tops.length ? reach(x, (n) => out.get(n)).size : near(x).length);
    const root = (tops.length ? tops : list).reduce((a, b) => (score(b) > score(a) ? b : a));
    // Each card hangs under the first one that reaches it.
    const nodes = new Map([[root, { u: root, id: root.it.id, w: root.r.w, h: root.r.h, kids: [] }]]);
    for (const [x, n] of nodes) {
      const mine = near(x).filter((k) => !nodes.has(k)).sort((a, b) => centerOf(a.r).y - centerOf(b.r).y);
      for (const k of new Set(mine)) {
        const kid = { u: k, id: k.it.id, w: k.r.w, h: k.r.h, kids: [] };
        nodes.set(k, kid);
        n.kids.push(kid);
      }
    }
    roots.push(nodes.get(root));
  }
  return { roots, singles };
}

/** Boxes of a whole tree. Branches stay on their side unless that is lopsided. */
function treeBoxes(root) {
  const mid = centerOf(root.u.r).x;
  const r = root.kids.filter((k) => centerOf(k.u.r).x >= mid);
  const l = root.kids.filter((k) => centerOf(k.u.r).x < mid);
  const sides = root.kids.length >= 4 ? splitSides([...r, ...l]) : { r, l };
  const map = mapLayout(root.u.r, sides);
  return [{ id: root.id, ...root.u.r }, ...map.r, ...map.l];
}

/** Lines up `items` (or the whole board): a grid, or a tree where arrows join them. */
async function tidyUp(items) {
  if (!(await toSpace())) return;
  const board = api.board();
  const rect = measured();
  const { units, inside } = unitsOf(items || board.items, board, rect);
  if (units.length < 2) { toast('Tidying up needs at least two loose cards that are not locked.'); return; }

  const { roots, singles } = trees(units, board);
  const blocks = roots.map((n) => treeBoxes(n));
  const maxW = inside ? inside.r.w - FRAME_PAD * 2 : Infinity;
  if (singles.length) {
    const order = readingOrder(singles.map((u) => u.r)).map((i) => singles[i]);
    const grid = gridLayout(order.map((u) => u.r), { maxW });
    blocks.push(order.map((u, i) => ({ id: u.it.id, w: u.r.w, h: u.r.h, x: Math.round(grid.pos[i].x), y: Math.round(grid.pos[i].y) })));
  }
  let boxes = blocks[0];
  if (blocks.length > 1 || !roots.length) {
    // Several trees, or cards without arrows: side by side from the top left corner.
    const home = unionRect(units.map((u) => u.r));
    const outer = blocks.map(unionRect);
    const grid = gridLayout(outer, { gapX: 56, gapY: 56, ratio: 1.6, maxW });
    boxes = blocks.flatMap((b, i) => b.map((k) => shifted(k, { dx: Math.round(home.x + grid.pos[i].x - outer[i].x), dy: Math.round(home.y + grid.pos[i].y - outer[i].y) })));
  }
  const skip = new Set(units.flatMap((u) => [u.it.id, ...u.kids.map((k) => k.id)]));
  const others = obstacles(board, rect, { skip, inside: inside && units[0].r });
  const block = unionRect(boxes);
  const spot = (inside && findSpot(block, others, { within: inside.r, pad: 16 })) || findSpot(block, others);
  boxes = boxes.map((b) => shifted(b, spot));

  const byId = new Map(units.map((u) => [u.it.id, u]));
  const from = new Map();
  for (const b of boxes) {
    const u = byId.get(b.id);
    const dx = b.x - u.r.x;
    const dy = b.y - u.r.y;
    if (!dx && !dy) continue;
    if (isFrame(u.it)) {
      // Loose arrow ends inside a frame go along with it.
      for (const a of board.items.filter(isArrow)) {
        for (const end of [a.from, a.to]) if (end && !end.id && contains(u.r, end)) { end.x += dx; end.y += dy; }
      }
    }
    for (const it of [u.it, ...u.kids]) {
      from.set(it.id, { x: it.x, y: it.y });
      moveTo(it, it.x + dx, it.y + dy);
    }
  }
  const joined = new Set(roots.flatMap((n) => pairs(n)));
  let restyled = false;
  for (const a of board.items) {
    if (!isArrow(a) || !a.from || !a.to || a.flow === 'h') continue;
    if (joined.has(`${a.from.id} ${a.to.id}`) || joined.has(`${a.to.id} ${a.from.id}`)) { a.flow = 'h'; restyled = true; }
  }
  if (!from.size && !restyled) { toast('These cards are already lined up.'); return; }
  commit(board, { area: unionRect(boxes), from, msg: 'Tidied up the layout' });
}

const pairs = (n) => n.kids.flatMap((k) => [`${n.id} ${k.id}`, ...pairs(k)]);

// ---------- asking for a topic ----------

/** Asks what to brainstorm about, next to `rect` or in the middle. Resolves with text or null. */
function askTopic(rect) {
  return new Promise((resolve) => {
    const input = h('input', { class: 'pop-input', type: 'text', maxlength: '2000', placeholder: 'Plan a weekend in Lisbon', spellcheck: 'true', 'aria-label': 'Topic' });
    const err = h('div', { class: 'pop-err', role: 'alert' });
    const go = h('button', { class: 'btn primary' }, 'Brainstorm');
    const pop = h('div', { class: `popover as-topic${rect ? '' : ' middle'}`, role: 'dialog', 'aria-label': 'Brainstorm' },
      h('div', { class: 'pop-title' }, 'What is the idea?'),
      h('div', { class: 'pop-row' }, input, go),
      err,
      h('div', { class: 'pop-hint' }, 'AI makes a mind map with branches and ideas around it.'));
    document.body.append(pop);
    if (rect) {
      const p = pop.getBoundingClientRect();
      pop.style.left = `${Math.round(clamp(rect.right + 10, 8, innerWidth - p.width - 8))}px`;
      pop.style.top = `${Math.round(clamp(rect.top, 8, innerHeight - p.height - 8))}px`;
    }
    const finish = (v) => {
      document.removeEventListener('pointerdown', off, true);
      pop.remove();
      resolve(v);
    };
    const off = (e) => { if (!pop.contains(e.target)) finish(null); };
    const submit = () => {
      const v = input.value.trim();
      if (!v) { err.textContent = 'Type an idea first.'; input.focus(); return; }
      finish(v);
    };
    go.addEventListener('click', submit);
    input.addEventListener('input', () => { err.textContent = ''; });
    pop.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null); }
      if (e.key === 'Enter' && e.target === input && !e.isComposing) { e.preventDefault(); submit(); }
    });
    setTimeout(() => document.addEventListener('pointerdown', off, true));
    input.focus();
  });
}

async function brainstormTopic(rect = null) {
  if (!(await ready('mindmap')) || !(await toSpace())) return;
  const board = api.board();
  const topic = await askTopic(rect);
  if (topic && api.board() === board) await brainstorm({ topic });
}

// ---------- setup ----------

/** AI is set up and this action is on. Says so when not. */
async function ready(key) {
  if (!aiState()) await refreshAi();
  if (aiState() && !aiFeatureOn(key)) { aiFail({ error: 'This action is turned off in AI settings.', code: 'setup' }); return false; }
  return ensureAi();
}

/** The selection when it holds several cards, else null (the whole board). */
const several = (n) => { const s = selection().filter((it) => !isArrow(it)); return s.length >= n ? s : null; };

export function setup() {
  registerAiAction({
    key: 'mindmap', label: 'Brainstorm', icon: 'lightbulb', order: 40, parts: false,
    when: (items, info) => info.mode === 'space' && items.length === 1 && !!cardText(items[0]),
    run: ([card]) => brainstorm({ card }),
  });
  registerAiAction({
    key: 'mindmap-expand', label: 'Expand this idea', icon: 'network', order: 41, parts: false,
    when: (items, info) => {
      if (info.mode !== 'space' || items.length !== 1 || !cardText(items[0])) return false;
      if (items[0].type === 'text' || items[0].type === 'sticky') return true;
      const net = links(info.board || api.board());
      return net.parents(items[0]).length + net.children(items[0]).length > 0;
    },
    run: ([card]) => expandIdea(card),
  });
  registerAiAction({
    key: 'group-cards', label: 'Group my cards', icon: 'group', order: 42, parts: false,
    when: (items, info) => info.mode === 'space' && items.length > 2 && loose(items, info.board || api.board()).length > 2,
    run: (items) => groupCards(items),
  });
  registerItemActions((items, info) => {
    if (info.mode !== 'space' || items.length < 2 || !info.board || unitsOf(items, info.board, boxOf).units.length < 2) return [];
    return [{ heading: 'Layout' }, { label: 'Tidy up layout', icon: 'layout-grid', onClick: () => tidyUp(items) }];
  });
  registerInsert({
    id: 'brainstorm', label: 'Brainstorm', icon: 'lightbulb', slash: false,
    get toolbar() { return aiFeatureOn('mindmap'); }, // hidden when switched off in AI settings
    run: async ({ rect }) => { await brainstormTopic(rect); return null; },
  });
  registerCommand({ id: 'space.brainstorm', label: 'Brainstorm a mind map', icon: 'lightbulb', run: () => brainstormTopic() });
  registerCommand({ id: 'space.group', label: 'Group my cards', icon: 'group', run: () => groupCards(several(3)) });
  registerCommand({ id: 'space.tidyup', label: 'Tidy up layout', icon: 'layout-grid', run: () => tidyUp(several(2)) });
}
