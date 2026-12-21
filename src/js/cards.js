// Flashcard decks and quizzes (item type `cards`): the widget for both views,
// and how they look in exports. The data is described in cards-model.js.
//
// Progress (known or still learning, picked answers) is saved on the item.
// Where you are in the deck, the shuffled order and edit mode are only kept
// while the app runs, so going through cards doesn't fill up undo.

import { h, iconBtn, autosize } from './dom.js';
import { icon } from './icons.js';
import { normalizeCards, newCard, filledCards, cardIsEmpty, answerOf, isQuiz, MAX_OPTIONS } from './cards-model.js';

const ui = new Map(); // item id -> { at: card id, order: [ids]|null, only: Set|null, end, edit, focus }
const stateOf = (it) => {
  if (!ui.has(it.id)) ui.set(it.id, { at: null, order: null, only: null, end: false, edit: false, focus: false });
  return ui.get(it.id);
};

/** Opens an item in edit mode, with the caret in its first card, the next time it's drawn. */
export function editWhenShown(it) { Object.assign(stateOf(it), { edit: true, focus: true }); }

const letter = (i) => String.fromCharCode(65 + i);
const done = (it, c) => (isQuiz(it) ? c.picked != null : !!c.mark);

export function cardsWidget(it, c) {
  normalizeCards(it);
  const st = stateOf(it);
  const quiz = isQuiz(it);
  const noun = quiz ? 'question' : 'card';

  const title = h('input', { class: 'cd-title', placeholder: quiz ? 'Quiz' : 'Flashcards', value: it.title, 'aria-label': 'Name', maxlength: '200' });
  title.addEventListener('input', () => { it.title = title.value; c.change(); });
  title.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); if (st.edit) focusField(0); else box.focus(); }
  });
  const count = h('span', { class: 'cd-count' });
  const shuffleBtn = iconBtn('shuffle', 'Shuffle', () => { st.order = st.order ? null : shuffled(); restart(); }, 'cd-shuffle');
  const editBtn = iconBtn('pencil', `Edit ${noun}s`, () => startEdit(), 'cd-edit');
  const bar = h('div', { class: 'cd-bar', 'aria-hidden': 'true' });
  const body = h('div', { class: 'cd-body' });
  const box = h('div', { class: `card cards ${quiz ? 'cd-quiz' : 'cd-deck'}`, tabindex: '0', role: 'group', 'aria-label': quiz ? 'Quiz' : 'Flashcards' },
    h('div', { class: 'cd-head' }, h('span', { class: 'cd-icon' }, icon(quiz ? 'list-checks' : 'layers', 15)), title, count, shuffleBtn, editBtn),
    bar, body);

  // ---------- where we are ----------

  function shuffled() {
    const ids = filledCards(it).map((x) => x.id);
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    return ids;
  }

  /** The cards in the order they come up. */
  function sequence() {
    let list = filledCards(it);
    if (st.order) {
      const pos = new Map(st.order.map((id, i) => [id, i]));
      list = [...list].sort((a, b) => (pos.get(a.id) ?? 1e6) - (pos.get(b.id) ?? 1e6));
    }
    if (st.only) {
      const some = list.filter((x) => st.only.has(x.id));
      if (some.length) return some;
      st.only = null;
    }
    return list;
  }

  function current(list) {
    let i = list.findIndex((x) => x.id === st.at);
    if (i < 0) i = Math.max(0, list.findIndex((x) => !done(it, x))); // pick up where you left off
    st.at = list[i] ? list[i].id : null;
    return i;
  }

  function restart() { st.at = null; st.end = false; draw(true); }

  function move(d) {
    const list = sequence();
    if (!list.length) return;
    const i = current(list);
    if (st.end) { if (d < 0) { st.end = false; draw(true); } return; }
    if (i + d < 0) return;
    if (i + d >= list.length) st.end = true; else st.at = list[i + d].id;
    draw(true);
  }

  // ---------- drawing ----------

  /** keep: hold on to keyboard focus, so Space and the arrows go on working. */
  function draw(keep = false) {
    const list = sequence();
    // A finished quiz opens on its score.
    if (quiz && st.at == null && list.length && list.every((x) => done(it, x))) st.end = true;
    const i = current(list);
    box.classList.toggle('editing', st.edit);
    editBtn.style.display = st.edit ? 'none' : '';
    shuffleBtn.style.display = st.edit || list.length < 2 ? 'none' : '';
    shuffleBtn.classList.toggle('on', !!st.order);
    shuffleBtn.setAttribute('aria-pressed', String(!!st.order));
    shuffleBtn.title = st.order ? 'Back to the original order' : 'Shuffle';
    count.textContent = st.edit || !list.length ? '' : st.end ? `${filledCards(it).length} ${noun}${filledCards(it).length === 1 ? '' : 's'}` : `${i + 1} / ${list.length}`;
    drawBar();
    if (st.edit) body.replaceChildren(editor());
    else if (!list.length) body.replaceChildren(emptyView());
    else if (st.end) body.replaceChildren(quiz ? scoreView() : deckEnd());
    else body.replaceChildren(...(quiz ? questionView(list, i) : cardView(list, i)));
    if (keep && !st.edit) box.focus({ preventScroll: true });
  }

  function drawBar() {
    const all = filledCards(it);
    bar.style.display = st.edit || !all.length ? 'none' : '';
    const part = (cls, n) => (n ? h('span', { class: cls, style: { width: `${(n / all.length) * 100}%` } }) : null);
    const good = all.filter((x) => (quiz ? x.picked === x.answer : x.mark === 'known')).length;
    const rest = all.filter((x) => done(it, x)).length - good;
    bar.replaceChildren(...[part('good', good), part(quiz ? 'bad' : 'rest', rest)].filter(Boolean));
  }

  function emptyView() {
    return h('div', { class: 'cd-empty' }, h('div', {}, `No ${noun}s yet`),
      h('button', { class: 'btn', onclick: startEdit }, icon('plus', 14), `Add a ${noun}`));
  }

  const sizeOf = (s) => (s.length > 320 ? ' long' : s.length > 120 ? ' mid' : '');

  // ---------- flashcards ----------

  function flip() {
    const inner = body.querySelector('.cd-inner');
    if (!inner) return;
    const back = inner.classList.toggle('flipped');
    const [q, a] = inner.children;
    q.setAttribute('aria-hidden', String(back));
    a.setAttribute('aria-hidden', String(!back));
  }

  function mark(m) {
    const list = sequence();
    const card = list[current(list)];
    if (!card || st.end) return;
    if (card.mark !== m) { card.mark = m; c.change(); }
    move(1);
  }

  function cardView(list, i) {
    const card = list[i];
    const side = (cls, label, text, hidden) => h('div', { class: `cd-side ${cls}`, 'aria-hidden': String(hidden) },
      h('div', { class: 'cd-label' }, label), h('div', { class: `cd-text${sizeOf(text)}`, dir: 'auto' }, text.trim() || 'Empty'));
    const inner = h('div', { class: 'cd-inner' }, side('front', 'Question', card.q, false), side('back', 'Answer', card.a, true));
    const face = h('div', { class: 'cd-face', title: 'Click or press Space to flip' }, inner);
    // A click flips; a drag moves the card in Space.
    let from = null;
    face.addEventListener('pointerdown', (e) => { from = [e.clientX, e.clientY]; });
    face.addEventListener('click', (e) => {
      if (from && Math.hypot(e.clientX - from[0], e.clientY - from[1]) > 4) return;
      if (String(window.getSelection())) return; // selecting text to copy
      flip();
      box.focus({ preventScroll: true });
    });
    const n = (m) => filledCards(it).filter((x) => x.mark === m).length;
    const markBtn = (m, label, ic, key) => h('button', {
      class: `cd-mark ${m}${card.mark === m ? ' on' : ''}`, 'aria-pressed': String(card.mark === m), 'aria-label': label, title: `${label} (${key})`, onclick: () => mark(m),
    }, icon(ic, 14), h('span', {}, label), h('span', { class: 'cd-n' }, String(n(m))));
    return [face, h('div', { class: 'cd-foot' },
      navBtn('chevron-left', `Previous ${noun}`, -1, i === 0),
      h('div', { class: 'cd-marks' }, markBtn('learning', 'Still learning', 'rotate-ccw', 1), markBtn('known', 'Known', 'check', 2)),
      navBtn('chevron-right', i === list.length - 1 ? 'Finish' : `Next ${noun}`, 1, false))];
  }

  function navBtn(name, label, d, disabled) {
    const b = iconBtn(name, label, () => move(d), 'cd-nav');
    b.disabled = disabled;
    return b;
  }

  function deckEnd() {
    const list = filledCards(it); // all of them, also after a round with only some
    const known = list.filter((x) => x.mark === 'known').length;
    const rest = list.filter((x) => x.mark !== 'known');
    return h('div', { class: 'cd-end' },
      h('div', { class: 'cd-score' }, rest.length ? `${known} of ${list.length} known` : 'You know them all'),
      h('div', { class: 'cd-end-btns' },
        rest.length && rest.length < list.length ? h('button', {
          class: 'btn primary', onclick: () => { st.only = new Set(rest.map((x) => x.id)); restartAt(sequence()[0].id); },
        }, `Review the other ${rest.length}`) : null,
        h('button', { class: 'btn', onclick: () => { st.only = null; restartAt(sequence()[0].id); } }, 'Go again'),
        list.some((x) => x.mark) ? h('button', { class: 'btn', onclick: () => { it.cards.forEach((x) => { delete x.mark; }); st.only = null; c.change(); restart(); } }, 'Reset progress') : null));
  }

  function restartAt(id) { st.at = id; st.end = false; draw(true); }

  // ---------- quiz ----------

  function pick(card, i) {
    if (card.picked != null || !card.options[i] || !card.options[i].trim()) return;
    card.picked = i;
    c.change();
    draw(true);
  }

  function questionView(list, i) {
    const card = list[i];
    const answered = card.picked != null;
    const opts = card.options.map((o, k) => {
      if (!o.trim()) return null;
      const right = k === card.answer;
      const cls = !answered ? '' : right ? ' right' : k === card.picked ? ' wrong' : ' dim';
      return h('button', { class: `cd-opt${cls}`, 'aria-disabled': answered ? 'true' : null, onclick: () => pick(card, k) },
        h('span', { class: 'cd-key' }, answered && (right || k === card.picked) ? icon(right ? 'check' : 'x', 13) : letter(k)),
        h('span', { dir: 'auto' }, o),
        answered && k === card.picked ? h('span', { class: 'cd-yours' }, 'Your answer') : null);
    });
    const good = card.picked === card.answer;
    return [
      h('div', { class: `cd-question${sizeOf(card.q)}`, dir: 'auto' }, card.q),
      h('div', { class: 'cd-opts', role: 'group', 'aria-label': 'Answers' }, opts),
      h('div', { class: 'cd-why', role: 'status' }, answered
        ? [h('b', { class: good ? 'good' : 'bad' }, good ? 'Correct' : 'Not quite'), card.why.trim() ? ` ${card.why}` : ''] : null),
      h('div', { class: 'cd-foot' }, navBtn('chevron-left', 'Previous question', -1, i === 0),
        h('button', { class: `btn cd-next${answered ? ' primary' : ''}`, onclick: () => move(1) }, i === list.length - 1 ? 'See score' : answered ? 'Next' : 'Skip')),
    ];
  }

  function scoreView() {
    const list = filledCards(it);
    const good = list.filter((x) => x.picked === x.answer).length;
    const missed = list.filter((x) => x.picked !== x.answer);
    const again = (cards) => { cards.forEach((x) => { delete x.picked; }); c.change(); };
    const pct = new Intl.NumberFormat(undefined, { style: 'percent' }).format(good / list.length);
    return h('div', { class: 'cd-end' },
      h('div', { class: 'cd-score' }, `${good} of ${list.length} correct`), h('div', { class: 'cd-pct' }, pct),
      missed.length ? h('div', { class: 'cd-missed' }, missed.map((x) => h('button', {
        class: 'cd-miss', title: 'Show this question', onclick: () => { st.only = null; restartAt(x.id); },
      }, h('span', { class: 'cd-miss-q', dir: 'auto' }, x.q),
      h('span', { class: 'cd-miss-a', dir: 'auto' }, x.picked == null ? 'Skipped' : `Answer: ${answerOf(x)}`)))) : null,
      h('div', { class: 'cd-end-btns' },
        h('button', { class: 'btn primary', onclick: () => { again(it.cards); st.only = null; if (st.order) st.order = shuffled(); restart(); } }, 'Start again'),
        missed.length && missed.length < list.length ? h('button', {
          class: 'btn', onclick: () => { again(missed); st.only = new Set(missed.map((x) => x.id)); restartAt(sequence()[0].id); },
        }, `Retry the ${missed.length} missed`) : null));
  }

  // ---------- editing ----------

  function startEdit() {
    st.edit = true;
    if (!it.cards.length) it.cards.push(newCard(it.kind));
    const at = Math.max(0, it.cards.findIndex((x) => x.id === st.at));
    draw();
    focusField(at);
  }

  function finishEdit() {
    const kept = filledCards(it);
    if (kept.length !== it.cards.length) { it.cards = kept; c.change(); }
    Object.assign(st, { edit: false, end: false, only: null });
    draw(true);
  }

  function focusField(i, cls = 'cd-q') {
    const row = body.querySelectorAll('.cd-row')[i];
    const f = row && row.querySelector(`.${cls}`);
    if (!f) return;
    f.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'nearest' });
  }

  function addCard(at = it.cards.length) {
    it.cards.splice(at, 0, newCard(it.kind));
    c.change();
    draw();
    focusField(at);
  }

  /** A text field of a card. Enter goes on to the next one; Shift+Enter breaks the line. */
  function field(cls, label, value, set, next) {
    const ta = h('textarea', { class: `cd-field ${cls}`, rows: '1', placeholder: label, 'aria-label': label, dir: 'auto' });
    ta.value = value;
    ta.addEventListener('input', () => { set(ta.value); autosize(ta); c.change(); });
    ta.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); next(ta); }
    });
    return ta;
  }

  function editor() {
    const last = (i) => () => { if (i === it.cards.length - 1) { if (!cardIsEmpty(it.cards[i])) addCard(); } else focusField(i + 1); };
    const rows = it.cards.map((card, i) => {
      const toNext = (ta) => { const all = [...ta.closest('.cd-row').querySelectorAll('.cd-field')]; const n = all[all.indexOf(ta) + 1]; if (n) n.focus(); else last(i)(); };
      const fields = [field('cd-q', 'Question', card.q, (v) => { card.q = v; }, toNext)];
      if (!quiz) fields.push(field('cd-a', 'Answer', card.a, (v) => { card.a = v; }, toNext));
      else {
        card.options.forEach((o, k) => fields.push(h('div', { class: 'cd-optrow' },
          h('button', {
            class: `cd-right${k === card.answer ? ' on' : ''}`, role: 'radio', 'aria-checked': String(k === card.answer), title: 'Correct answer', 'aria-label': `Answer ${letter(k)} is correct`,
            onclick: () => { card.answer = k; delete card.picked; c.change(); redraw(); },
          }, icon('check', 11)),
          field('', `Answer ${letter(k)}`, o, (v) => { card.options[k] = v; }, toNext),
          card.options.length > 2 ? iconBtn('x', 'Remove this answer', () => {
            card.options.splice(k, 1);
            if (card.answer > k) card.answer--; else if (card.answer === k) card.answer = 0;
            delete card.picked;
            c.change();
            redraw();
          }) : null)));
        if (card.options.length < MAX_OPTIONS) {
          fields.push(h('button', { class: 'cl-add', onclick: () => { card.options.push(''); c.change(); redraw(); const f = body.querySelectorAll('.cd-row')[i].querySelectorAll('.cd-optrow textarea'); f[f.length - 1].focus({ preventScroll: true }); } }, icon('plus', 13), 'Add answer'));
        }
        fields.push(field('cd-whyf', 'Why it is correct (optional)', card.why, (v) => { card.why = v; }, toNext));
      }
      return h('div', { class: 'cd-row' }, h('span', { class: 'cd-num' }, String(i + 1)), h('div', { class: 'cd-fields' }, fields),
        iconBtn('trash-2', `Delete this ${noun}`, () => {
          it.cards.splice(i, 1);
          c.change();
          redraw();
        }, 'cd-del'));
    });
    const list = h('div', { class: 'cd-list' }, rows);
    // Scroll a long list with the wheel; otherwise Space would pan the canvas.
    list.addEventListener('wheel', (e) => { if (!e.ctrlKey && !e.metaKey && list.scrollHeight > list.clientHeight) e.stopPropagation(); });
    requestAnimationFrame(() => list.querySelectorAll('textarea').forEach(autosize));
    return h('div', {}, list, h('div', { class: 'cd-edit-foot' },
      h('button', { class: 'cl-add', onclick: () => addCard() }, icon('plus', 14), `Add ${noun}`),
      h('button', { class: 'btn', onclick: finishEdit }, 'Done')));
  }

  /** Redraws the editor without losing the scroll position. */
  function redraw() {
    const top = body.querySelector('.cd-list') ? body.querySelector('.cd-list').scrollTop : 0;
    draw();
    const list = body.querySelector('.cd-list');
    if (list) { list.querySelectorAll('textarea').forEach(autosize); list.scrollTop = top; }
  }

  // ---------- keyboard ----------

  box.addEventListener('keydown', (e) => {
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (st.edit) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finishEdit(); }
      return;
    }
    if (e.target.closest('input, textarea')) return;
    const onButton = !!e.target.closest('button');
    const list = sequence();
    const card = st.end ? null : list[current(list)];
    let hit = true;
    if (e.key === 'ArrowRight') move(1);
    else if (e.key === 'ArrowLeft') move(-1);
    else if ((e.key === ' ' || e.key === 'Enter') && onButton) return; // presses that button
    else if (e.key === ' ' && !quiz) flip();
    else if (quiz && (e.key === ' ' || e.key === 'Enter')) { if (card && card.picked != null) move(1); }
    else if (!quiz && card && e.key === '1') mark('learning');
    else if (!quiz && card && e.key === '2') mark('known');
    else if (quiz && card && /^[1-6a-f]$/i.test(e.key)) pick(card, /\d/.test(e.key) ? +e.key - 1 : e.key.toLowerCase().charCodeAt(0) - 97);
    else hit = false;
    if (hit) { e.preventDefault(); e.stopPropagation(); }
  });

  draw();
  if (st.focus) {
    st.focus = false;
    requestAnimationFrame(() => { if (box.isConnected) focusField(0); });
  }
  box.cnFocus = () => { if (st.edit) focusField(0); else box.focus({ preventScroll: true }); };
  return box;
}

// ---------- exports ----------

const oneLine = (s) => String(s || '').replace(/\s*\n\s*/g, ' ').trim();

/** A numbered list of questions and answers, as Markdown. */
export function cardsMarkdown(it) {
  const out = filledCards(it).map((c, i) => {
    const lines = [`${i + 1}. **${oneLine(c.q) || 'Empty'}**`];
    if (Array.isArray(c.options)) {
      c.options.forEach((o, k) => { if (String(o).trim()) lines.push(`   - [${k === c.answer ? 'x' : ' '}] ${oneLine(o)}`); });
      if (oneLine(c.why)) lines.push('', `   ${oneLine(c.why)}`);
    } else if (oneLine(c.a)) lines.push('', `   ${String(c.a).trim().split('\n').join('  \n   ')}`);
    return lines.join('\n');
  });
  if (!out.length && !oneLine(it.title)) return '';
  return [oneLine(it.title) ? `**${oneLine(it.title)}**` : '', ...out].filter(Boolean).join('\n\n');
}

/** The same for the printed page. */
export function cardsPrint(it) {
  const list = filledCards(it);
  if (!list.length) return null;
  return h('div', { class: 'xp-cards' }, oneLine(it.title) ? h('div', { class: 'xp-check-t' }, it.title) : null,
    h('ol', {}, list.map((c) => h('li', {}, h('div', { class: 'xp-strong' }, c.q || 'Empty'),
      Array.isArray(c.options) ? c.options.filter((o) => String(o).trim()).map((o) => h('div', { class: o === c.options[c.answer] ? 'xp-right' : null }, `${o === c.options[c.answer] ? '✓' : '○'} ${o}`))
        : h('div', {}, c.a),
      oneLine(c.why) ? h('div', { class: 'xp-muted' }, c.why) : null))));
}
