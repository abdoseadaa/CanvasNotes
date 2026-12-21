'use strict';

// Flashcards and quizzes made from notes.

const { AiError, COMMON, obj, arr, str } = require('./_shared');

const MAX_CARDS = 60;
const text = (v, n) => String(v ?? '').trim().slice(0, n);
const plain = 'Write plain text with no Markdown or HTML.';
const count = 'Make as many as the note supports, usually 5 to 20 and never more than 40; a short note may give only one or two. '
  + 'Cover different points and don\'t ask the same thing twice. If the note has nothing worth learning, return an empty list.';

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function cleanFlashcards(data) {
  const cards = (Array.isArray(data.cards) ? data.cards : [])
    .map((c) => ({ q: text(c && c.question, 1000), a: text(c && c.answer, 2000) }))
    .filter((c) => c.q && c.a).slice(0, MAX_CARDS);
  if (!cards.length) throw new AiError('There isn\'t enough in these notes to make flashcards.');
  return { title: text(data.title, 120), cards };
}

function cleanQuiz(data) {
  const cards = [];
  for (const x of (Array.isArray(data.questions) ? data.questions : []).slice(0, MAX_CARDS)) {
    const q = text(x && x.question, 1000);
    const right = text(x && x.correct, 500);
    const seen = new Set([right.toLowerCase()]);
    const wrong = (Array.isArray(x && x.wrong) ? x.wrong : []).map((o) => text(o, 500))
      .filter((o) => o && !seen.has(o.toLowerCase()) && seen.add(o.toLowerCase())).slice(0, 3);
    if (!q || !right || !wrong.length) continue;
    // Models tend to favor one position for the right answer, so mix them here.
    const options = shuffle([right, ...wrong]);
    cards.push({ q, options, answer: options.indexOf(right), why: text(x.why, 1000) });
  }
  if (!cards.length) throw new AiError('There isn\'t enough in these notes to make a quiz.');
  return { title: text(data.title, 120), cards };
}

const tooLong = 'That is too much for one deck. Select fewer notes and try again.';

exports.tasks = {
  flashcards: {
    feature: { key: 'study', label: 'Make flashcards', hint: 'Turns notes into a flashcard deck or a quiz.', order: 32 },
    system: `${COMMON}\nMake flashcards for learning what is in the note. question asks for one fact or idea and makes sense on its `
      + `own; answer is short, ideally under 25 words, and comes from the note. ${count} title is a short name for the deck. ${plain}`,
    schema: obj({ title: str, cards: arr(obj({ question: str, answer: str })) }),
    clean: cleanFlashcards,
    tooLong,
  },
  quiz: {
    feature: 'study',
    system: `${COMMON}\nMake a multiple-choice quiz on what is in the note. Each question has one correct answer, taken from the note, `
      + 'and exactly three wrong ones. Only the wrong answers may be made up: they should be plausible, clearly wrong according to the '
      + 'note, and like the correct one in length and style. Don\'t use "all of the above" or refer to answers by letter or position. '
      + `why gives the reason in one short sentence, stating the fact itself without mentioning the note. ${count} title is a short name for the quiz. ${plain}`,
    schema: obj({ title: str, questions: arr(obj({ question: str, correct: str, wrong: arr(str), why: str })) }),
    clean: cleanQuiz,
    tooLong,
  },
};
