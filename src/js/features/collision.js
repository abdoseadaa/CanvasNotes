// Note collision: two old notes from different boards, side by side, and AI
// invents something from the pair. Nothing is sent until Collide is pressed.

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { api, registerCommand, registerInsert, viewIcon } from '../api.js';
import { toast, openMenu } from '../ui.js';
import { ensureAi, runAi, textFromBlock } from '../ai-core.js';
import { newItem } from '../model.js';
import {
  openPage, closePage, insights, providerName, addToBoard, boardLink, boardHtml, boardTitle, escapeHtml, shortDate, noteText,
} from './insight-common.js';

const shown = []; // note ids seen this session, so Again brings new ones
let pair = null; // { a, b }
let idea = null;
let kept = false;

const strip = (s) => s.replace(/<\/?(note1|note2)>/gi, '');

async function fetchPair(keep) {
  const r = await insights('pair', { keep: keep ? { board: keep.board, id: keep.id } : null, exclude: shown });
  if (!r) return null;
  if (!r.reason) for (const n of [r.a, r.b]) if (!shown.includes(n.id)) shown.push(n.id);
  return r;
}

export async function openCollision() {
  const body = openPage({
    name: 'collision', title: 'Note collision', icon: 'atom', wide: true,
    sub: 'Two forgotten notes from different boards meet. See what comes out.',
  });
  if (!body) return;
  let busy = false;
  const stage = h('div', { class: 'col-stage' });
  const foot = h('div', { class: 'col-foot' });
  const out = h('div', { class: 'col-out', 'aria-live': 'polite' });
  body.append(stage, foot, out);

  const empty = (reason) => {
    stage.replaceChildren(h('div', { class: 'in-empty' }, icon('atom', 22), h('div', {}, reason === 'one-board'
      ? 'A collision needs notes on two boards. All your longer notes are on one.'
      : 'There are no notes to collide yet. Write a few sentences on two different boards first.')));
    foot.replaceChildren();
    out.replaceChildren();
  };

  /** New pair, or a new partner when `keep` stays. */
  async function draw(keep = null, side = null) {
    if (busy) return;
    busy = true;
    const r = await fetchPair(keep);
    busy = false;
    if (!body.isConnected || !r) return;
    if (r.reason) { pair = null; empty(r.reason); return; }
    const partner = r.b;
    pair = keep ? (side === 'a' ? { a: partner, b: keep } : { a: keep, b: partner }) : { a: r.a, b: r.b };
    idea = null;
    kept = false;
    paint(side);
  }

  function card(side, fresh) {
    const n = pair[side];
    const other = pair[side === 'a' ? 'b' : 'a'];
    return h('article', { class: `col-note ${side}${fresh ? ' fresh' : ''}` },
      h('header', { class: 'col-note-head' }, boardLink(n.board, n.boardTitle, n.id),
        h('button', { class: 'ibtn', title: 'Swap this note', 'aria-label': `Swap the note from ${n.boardTitle}`, onclick: () => draw(other, side) }, icon('shuffle', 15))),
      n.heading ? h('div', { class: 'col-under' }, n.heading) : null,
      noteText(n),
      h('div', { class: 'col-when' }, `Last changed ${shortDate(n.changedAt)}`));
  }

  function paint(side = null) {
    stage.classList.remove('hit', 'pull');
    stage.replaceChildren(card('a', !side || side === 'a'), h('div', { class: 'col-mid', 'aria-hidden': 'true' }, h('span', { class: 'col-ring' }), icon('x', 16)), card('b', !side || side === 'b'));
    paintFoot();
    paintIdea();
  }

  function paintFoot() {
    if (idea) { foot.replaceChildren(); return; }
    foot.replaceChildren(
      h('div', { class: 'in-actions center' },
        h('button', { class: 'btn', onclick: () => draw() }, icon('shuffle', 15), 'Two other notes'),
        h('button', { class: 'btn primary', onclick: collide }, icon('zap', 15), 'Collide')),
      h('div', { class: 'ai-hint center' }, `Collide sends these two notes to ${providerName()}.`));
  }

  async function collide() {
    if (busy || !pair || !(await ensureAi()) || !body.isConnected) return;
    busy = true;
    const now = pair;
    stage.classList.add('pull');
    foot.replaceChildren(h('div', { class: 'in-wait' }, h('span', { class: 'ai-spin' }), 'Colliding…'));
    const r = await runAi('collide', { text: `<note1>\n${strip(now.a.text)}\n</note1>\n<note2>\n${strip(now.b.text)}\n</note2>`, quiet: true });
    busy = false;
    if (!body.isConnected || pair !== now) return;
    stage.classList.remove('pull');
    if (r) { idea = r; stage.classList.add('hit'); }
    paintFoot();
    paintIdea(true);
  }

  function paintIdea(fresh = false) {
    if (!idea) { out.replaceChildren(); return; }
    const cur = api.board();
    out.replaceChildren(h('article', { class: `col-idea${fresh ? ' fresh' : ''}` },
      h('h2', {}, idea.name),
      h('p', {}, idea.idea),
      idea.step ? h('p', { class: 'col-step' }, h('b', {}, 'First step: '), idea.step) : null,
      h('div', { class: 'in-actions' },
        kept ? h('span', { class: 'in-done' }, icon('check', 15), kept) : [
          cur ? h('button', { class: 'btn primary', onclick: () => keep(cur.id) }, icon('bookmark', 15), h('span', { class: 'in-clip' }, `Keep on ${cur.title || 'Untitled'}`)) : null,
          h('button', { class: 'btn', onclick: chooseBoard }, 'Keep on another board')],
        h('button', { class: 'btn', onclick: () => draw() }, icon('refresh-cw', 15), 'Again'))));
    if (fresh) out.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  async function chooseBoard(e) {
    const r0 = e.currentTarget.getBoundingClientRect();
    const r = await insights('boards');
    if (!r || !body.isConnected) return;
    const usable = new Set(r.boards.map((b) => b.id));
    const list = api.library().boards.filter((b) => usable.has(b.id)).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 40);
    openMenu({ x: r0.left, y: r0.bottom + 4, flipY: r0.top }, [{ heading: 'Keep on' }, ...list.map((b) => ({ label: b.title || 'Untitled', icon: viewIcon(b.mode), onClick: () => keep(b.id) }))]);
  }

  async function keep(boardId) {
    if (!idea || !pair || busy) return;
    busy = true;
    const { a, b } = pair;
    const t = textFromBlock({
      html: `<b>${escapeHtml(idea.name)}</b><br>${escapeHtml(idea.idea)}${idea.step ? `<br><br><b>First step:</b> ${escapeHtml(idea.step)}` : ''}`
        + `<br><br>From ${boardHtml(a.board, a.boardTitle)} and ${boardHtml(b.board, b.boardTitle)}`,
    });
    const it = newItem('sticky', { text: t.text, html: t.html, color: 'purple', w: 280 });
    const title = boardTitle(boardId);
    const cur = api.board();
    const here = !!cur && cur.id === boardId;
    if (here) closePage(); // so it lands in view
    const ok = await addToBoard(boardId, it).catch((err) => { console.error(err); return false; });
    busy = false;
    if (!ok) { toast('That board couldn\'t be changed.'); return; }
    if (here) { toast('Kept the idea', 3000); idea = null; return; }
    kept = `Kept on ${title}`;
    if (body.isConnected) paintIdea();
    toast(`Added to "${title}"`, 6000, { label: 'Open', onClick: () => { closePage(); api.openBoard(boardId, { reveal: it.id }); } });
  }

  stage.append(h('div', { class: 'in-wait' }, h('span', { class: 'ai-spin' }), 'Looking for two notes…'));
  draw();
}

export function setupCollision() {
  registerCommand({ id: 'insight.collision', label: 'Note collision', icon: 'atom', run: openCollision });
  registerInsert({ id: 'collision', label: 'Note collision', icon: 'atom', slash: false, toolbar: true, run: () => { openCollision(); return null; } });
  const foot = document.querySelector('.side-foot');
  if (foot) foot.prepend(h('button', { class: 'side-foot-btn', id: 'collision-btn', onclick: openCollision }, icon('atom', 16), h('span', {}, 'Note collision')));
}
