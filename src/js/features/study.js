// Flashcards and quizzes: making them from notes with AI, and adding an empty
// deck by hand. The item itself is in ../cards.js and ../cards-model.js.

import { api, registerInsert, registerCommand, registerBoardMenu } from '../api.js';
import { toast } from '../ui.js';
import { newItem, itemText } from '../model.js';
import { editWhenShown } from '../cards.js';
import { sizeOf, freeTop } from '../free-spot.js';
import { registerAiAction, runOnItems, expandList, aiFeatureOn, openAiSettings, ensureAi } from '../ai-core.js';

const SOURCES = ['text', 'sticky', 'checklist', 'table', 'db', 'cards', 'code', 'math'];
const MIN_TEXT = 20; // characters; less than this isn't worth a deck

const MAKE = {
  flashcards: { kind: 'deck', label: 'Making flashcards', done: 'Added flashcards' },
  quiz: { kind: 'quiz', label: 'Making a quiz', done: 'Added a quiz' },
};

/** The items worth learning from. */
const sources = (items) => items.filter((it) => SOURCES.includes(it.type) && itemText(it).trim());

async function make(task, items, part = null) {
  const m = MAKE[task];
  let deck = null;
  const ok = await runOnItems(task, items, {
    part, where: 'after', label: m.label, done: m.done,
    build: (r) => {
      deck = newItem('cards', { kind: m.kind, title: r.title, cards: r.cards.map((c, i) => ({ id: `c${i + 1}`, ...c })) });
      return [deck];
    },
  });
  if (!ok || !deck) return;
  if (api.mode() === 'space') {
    const top = freeTop({ x: deck.x, y: deck.y, ...sizeOf(deck) }, [deck]);
    if (top !== deck.y) { deck.y = top; api.change(); api.rerender(); }
  }
  // Below a long page the new deck can be out of sight.
  const el = document.querySelector(`#view [data-id="${CSS.escape(deck.id)}"]`);
  const v = document.getElementById('view').getBoundingClientRect();
  const r = el && el.getBoundingClientRect();
  if (r && (r.bottom > v.bottom || r.top < v.top || r.right > v.right || r.left < v.left)) api.openBoard(api.board().id, { reveal: deck.id });
}

async function fromBoard(task, boardId) {
  if (!(await ensureAi())) return;
  if (!aiFeatureOn('study')) { toast('This action is turned off in AI settings.', 6000, { label: 'AI settings', onClick: openAiSettings }); return; }
  if (boardId && (!api.board() || api.board().id !== boardId)) await api.openBoard(boardId);
  const board = api.board();
  // Decks already on the board were made from the same notes.
  const items = board ? sources(board.items).filter((it) => it.type !== 'cards') : [];
  if (items.reduce((n, it) => n + itemText(it).trim().length, 0) < MIN_TEXT) { toast('Write some notes on this board first.'); return; }
  await make(task, items);
}

export function setup() {
  registerInsert({
    id: 'flashcards', label: 'Flashcards', icon: 'layers', kw: 'flashcards cards deck study learn memorize',
    run: async () => {
      const it = newItem('cards');
      editWhenShown(it);
      return [it];
    },
  });

  registerAiAction({
    key: 'study', label: 'Make flashcards', icon: 'graduation-cap', order: 32,
    when: (items, info) => {
      if (info.part) return info.part.mid.text.trim().length >= MIN_TEXT;
      const list = sources(expandList(items, info));
      let n = 0;
      return list.some((it) => (n += itemText(it).trim().length) >= MIN_TEXT) ? list : false;
    },
    children: (items, info) => [
      { label: 'Flashcards', icon: 'layers', onClick: () => make('flashcards', items, info.part) },
      { label: 'Quiz', icon: 'list-checks', onClick: () => make('quiz', items, info.part) },
    ],
  });

  registerCommand({ id: 'study.flashcards', label: 'Make flashcards from this board', icon: 'graduation-cap', run: () => fromBoard('flashcards') });
  registerCommand({ id: 'study.quiz', label: 'Make a quiz from this board', icon: 'list-checks', run: () => fromBoard('quiz') });
  registerBoardMenu((b) => (aiFeatureOn('study') ? [{
    label: 'Make flashcards', icon: 'graduation-cap',
    children: () => [
      { label: 'Flashcards', icon: 'layers', onClick: () => fromBoard('flashcards', b.id) },
      { label: 'Quiz', icon: 'list-checks', onClick: () => fromBoard('quiz', b.id) },
    ],
  }] : []));
}
