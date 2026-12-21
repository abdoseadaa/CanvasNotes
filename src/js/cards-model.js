// Flashcard decks and quizzes, with no DOM. Used by model.js (new items, text,
// height), the widget in cards.js and the exporters.
//
// A cards item looks like:
//   { type: 'cards', kind: 'deck', title, cards: [{ id, q, a, mark?: 'known'|'learning' }] }
//   { type: 'cards', kind: 'quiz', title, cards: [{ id, q, options: [string], answer: index, why, picked?: index }] }
// `mark` and `picked` are the learning progress; everything else is content.

const cid = () => Math.random().toString(36).slice(2, 10);
const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));

export const MAX_OPTIONS = 6;
export const isQuiz = (it) => it.kind === 'quiz';

export function newCard(kind = 'deck', props = {}) {
  return { id: cid(), q: '', ...(kind === 'quiz' ? { options: ['', ''], answer: 0, why: '' } : { a: '' }), ...props };
}

export const newDeck = () => ({ kind: 'deck', title: '', cards: [newCard()] });

/** Make a cards item safe to render, whatever was saved. */
export function normalizeCards(it) {
  it.kind = it.kind === 'quiz' ? 'quiz' : 'deck';
  it.title = str(it.title);
  const seen = new Set();
  it.cards = (Array.isArray(it.cards) ? it.cards : []).filter((c) => c && typeof c === 'object').map((c) => {
    let id = str(c.id);
    while (!id || seen.has(id)) id = cid();
    seen.add(id);
    const out = { id, q: str(c.q) };
    if (it.kind === 'deck') {
      out.a = str(c.a);
      if (c.mark === 'known' || c.mark === 'learning') out.mark = c.mark;
      return out;
    }
    out.options = (Array.isArray(c.options) ? c.options : []).map(str).slice(0, MAX_OPTIONS);
    while (out.options.length < 2) out.options.push('');
    out.answer = Number.isInteger(c.answer) && c.answer >= 0 && c.answer < out.options.length ? c.answer : 0;
    out.why = str(c.why);
    if (Number.isInteger(c.picked) && c.picked >= 0 && c.picked < out.options.length) out.picked = c.picked;
    return out;
  });
  return it;
}

export const cardIsEmpty = (c) => ![c.q, c.a, c.why, ...(c.options || [])].some((s) => str(s).trim());

/** The cards that have something on them. */
export const filledCards = (it) => (Array.isArray(it.cards) ? it.cards : []).filter((c) => c && !cardIsEmpty(c));

/** The answer to a card as text. */
export const answerOf = (c) => (Array.isArray(c.options) ? str(c.options[c.answer]) : str(c.a));

/** Questions and answers as text, for search, export and AI. */
export function cardsText(it) {
  const parts = filledCards(it).map((c) => {
    const lines = [`Q: ${str(c.q).trim()}`];
    if (Array.isArray(c.options)) c.options.forEach((o, i) => { if (str(o).trim()) lines.push(`${String.fromCharCode(65 + i)}. ${str(o).trim()}`); });
    lines.push(`A: ${answerOf(c).trim()}`);
    if (str(c.why).trim()) lines.push(str(c.why).trim());
    return lines.join('\n');
  });
  return [str(it.title).trim(), ...parts].filter(Boolean).join('\n\n');
}

/** Rough height on the canvas. */
export function cardsHeight(it) {
  const per = Math.max(16, Math.floor(((it.w || 400) - 80) / 8));
  const n = (s) => str(s).split('\n').reduce((k, p) => k + Math.max(1, Math.ceil(p.length / per)), 0);
  const list = filledCards(it);
  if (!list.length) return 270;
  if (it.kind === 'quiz') return 130 + Math.max(...list.slice(0, 1).map((c) => n(c.q) * 24 + (c.options || []).reduce((k, o) => k + n(o) * 21 + 25, 0)));
  return 130 + Math.max(180, 70 + Math.max(...list.slice(0, 1).map((c) => Math.max(n(c.q), n(c.a)))) * 25);
}
