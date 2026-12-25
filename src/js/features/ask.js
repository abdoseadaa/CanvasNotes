// Ask my notes: a side panel that answers questions from the notes on all
// boards, with numbered sources that open them. A second mode, Ask past you,
// answers in the user's own voice from notes older than a chosen day.
//
// The search for matching notes, and what is sent, is in main/features/ask.js.

import { h, iconBtn } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, registerCommand } from '../api.js';
import { toast } from '../ui.js';
import { flush } from '../store.js';
import { addSideLink } from '../side-links.js';
import { aiState, refreshAi, aiReady, aiFeatureOn, openAiSettings } from '../ai-core.js';

const KEYS = 'Ctrl+J';
const TYPE_ICON = {
  text: 'type', sticky: 'sticky-note', checklist: 'list-checks', table: 'table', db: 'database', dblist: 'radio', chart: 'chart-column', image: 'image', sticker: 'sticker', video: 'clapperboard', audio: 'mic', link: 'link', pdf: 'file-text', site: 'panels-top-left', request: 'send', shape: 'square', frame: 'frame',
};
const EXAMPLES = {
  notes: ['Which tasks are still open?', 'What did I write this week?'],
  past: ['What was I worried about?', 'What were my plans?'],
};
const MONTHS = [['1', '1 month ago'], ['6', '6 months ago'], ['12', '1 year ago'], ['date', 'Pick a date']];

// Kept while the app runs, so closing the panel doesn't lose the conversation.
const talks = { notes: [], past: [] }; // [{ q, res | error | null, label }]
let mode = 'notes';
let scope = 'all'; // 'all' | 'board'
let ago = '6';
let picked = '';
let P = null; // { el, log, input, ... } while open
let asking = null; // token of the running question

const dayStr = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const showDay = (s) => new Date(`${s}T12:00:00`).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

/** The chosen day for "Me before…", or ''. */
function beforeDay() {
  if (ago === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(picked) ? picked : '';
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth() - Number(ago), 1);
  // 31 August minus 6 months is the last day of February.
  d.setDate(Math.min(now.getDate(), new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return dayStr(d);
}

const providerName = () => (aiState() && aiState().config.provider === 'openai' ? 'OpenAI' : 'Anthropic');

// ---------- answers ----------

const DATE_NOTE = {
  daily: (d) => `Daily note, ${d}`,
  item: (d) => `Added ${d}`,
  edited: (d) => `Board last edited ${d}`,
  created: (d) => `Board created ${d}, edited since`,
};

async function openSource(s) {
  if (!api.library().boards.some((b) => b.id === s.board)) { toast('That board is gone.'); return; }
  try { await api.openBoard(s.board, { reveal: s.item }); } catch (err) { console.error(err); toast('That board couldn\'t be opened.'); }
}

function answerEl(turn) {
  const { res } = turn;
  const chip = (n) => {
    const s = res.sources[n - 1];
    return s && h('button', { class: 'ask-cite', title: `${s.title || 'Untitled'}: ${s.text}`, 'aria-label': `Source ${n}: ${s.title || 'Untitled'}`, onclick: () => openSource(s) }, String(n));
  };
  const body = [];
  let list = null;
  for (const b of res.blocks) {
    const kids = [h('span', {}, b.text), b.sources.map(chip)];
    if (b.kind === 'bullet') {
      if (!list) { list = h('ul', {}); body.push(list); }
      list.append(h('li', {}, kids));
    } else { list = null; body.push(h('p', {}, kids)); }
  }
  const past = turn.mode === 'past';
  const unsure = past && res.sources.some((s) => s.dateIs === 'created' || s.dateIs === 'edited');
  return h('div', { class: `ask-a${past && res.read ? ' past' : ''}` },
    past && res.read ? h('div', { class: 'ask-badge' }, icon('sparkles', 13), `Written by AI from your notes before ${showDay(turn.before)}`) : null,
    body,
    res.found && res.read && !res.sources.length ? h('div', { class: 'ask-note' }, 'This answer names no source, so check it against your notes.') : null,
    res.sources.length ? h('div', { class: 'ask-sources' }, res.sources.map((s) => h('button', { class: 'ask-src', onclick: () => openSource(s) },
      h('span', { class: 'ask-n' }, String(s.n)),
      h('span', { class: 'ask-src-text' },
        h('span', { class: 'ask-src-title' }, icon(TYPE_ICON[s.type] || 'file-text', 13), h('span', {}, s.title || 'Untitled')),
        h('span', { class: 'ask-src-line' }, s.text),
        past && s.date ? h('span', { class: 'ask-src-date' }, DATE_NOTE[s.dateIs](showDay(s.date))) : null)))) : null,
    unsure ? h('div', { class: 'ask-note' }, 'Notes don\'t store their own date, so some of these go by the date of their board.') : null,
    res.read ? h('div', { class: 'ask-meta' }, `Read ${res.read} of ${res.of} ${res.of === 1 ? 'passage' : 'passages'}`) : null);
}

function errorEl(turn) {
  const setup = ['setup', 'auth', 'limit'].includes(turn.code);
  return h('div', { class: 'ask-a ask-err', role: 'alert' }, h('p', {}, turn.error),
    h('div', { class: 'ask-err-row' },
      setup ? h('button', { class: 'btn', onclick: openAiSettings }, 'AI settings') : null,
      turn.code === 'locked' ? null : h('button', { class: 'btn', onclick: () => retry(turn) }, 'Try again')));
}

function draw() {
  if (!P) return;
  const talk = talks[mode];
  P.el.classList.toggle('is-past', mode === 'past');
  P.modeBtns.forEach((b) => { const v = b.dataset.v === mode; b.classList.toggle('on', v); b.setAttribute('aria-checked', String(v)); });
  P.scopeBtns.forEach((b) => { const v = b.dataset.v === scope; b.classList.toggle('on', v); b.setAttribute('aria-checked', String(v)); });
  P.date.hidden = mode !== 'past';
  P.pick.hidden = ago !== 'date';
  P.input.placeholder = mode === 'past' ? 'Ask who you were' : talk.length ? 'Ask a follow-up' : 'Ask a question';
  P.fresh.hidden = !talk.length;
  P.send.disabled = !!asking;
  const ready = aiReady();
  P.setup.hidden = ready || !aiState();
  P.hint.textContent = mode === 'past'
    ? `Matching notes from before that day, and a few lines you wrote to match your tone, are sent to ${providerName()}. Answers are written by AI, not by you.`
    : `Notes that match your question are sent to ${providerName()} to write the answer. Locked boards are never read.`;

  const kids = [];
  if (!talk.length) {
    kids.push(h('div', { class: 'ask-empty' },
      icon(mode === 'past' ? 'history' : 'message-circle-question-mark', 22),
      h('div', { class: 'ask-empty-title' }, mode === 'past' ? 'Ask the person who wrote your older notes' : 'Ask anything you\'ve written down'),
      h('div', { class: 'ask-empty-sub' }, mode === 'past'
        ? 'It answers in your voice, only from what you wrote before the day you choose.'
        : 'Answers come only from your notes, with links to where they were found.'),
      h('div', { class: 'ask-examples' }, EXAMPLES[mode].map((q) => h('button', { class: 'ask-example', onclick: () => submit(q) }, q)))));
  }
  for (const t of talk) {
    kids.push(h('div', { class: 'ask-q' }, t.q, t.where ? h('span', { class: 'ask-where' }, t.where) : null));
    if (t.res) kids.push(answerEl(t));
    else if (t.error) kids.push(errorEl(t));
    else kids.push(h('div', { class: 'ask-wait', role: 'status' }, h('span', { class: 'ai-spin', 'aria-hidden': 'true' }), 'Reading your notes…', h('button', { class: 'ask-stop', onclick: () => stop(t) }, 'Stop')));
  }
  P.log.replaceChildren(...kids);
}

function toLatest() {
  if (!P) return;
  const q = P.log.querySelectorAll('.ask-q');
  if (q.length) q[q.length - 1].scrollIntoView({ block: 'start' });
}

// ---------- asking ----------

/** Forgets a running question; its answer is ignored when it arrives. */
function stop(turn) {
  asking = null;
  for (const t of Object.values(talks)) { const i = t.indexOf(turn); if (i >= 0) t.splice(i, 1); }
  if (P && !P.input.value) { P.input.value = turn.q; grow(); }
  draw();
}

async function run(turn) {
  const token = {};
  asking = token;
  draw();
  toLatest();
  const talk = talks[turn.mode];
  const history = talk.slice(0, talk.indexOf(turn)).filter((t) => t.res && t.res.read && (turn.mode !== 'past' || t.before === turn.before))
    .slice(-4).map((t) => ({ q: t.q, a: t.res.blocks.map((b) => b.text).join('\n') }));
  let r;
  try {
    await flush(); // so what was just typed is found
    r = await window.cn.invoke('x:ask:ask', { mode: turn.mode, question: turn.q, board: turn.board, before: turn.before, history });
  } catch (err) { r = { ok: false, error: String(err && err.message || err) }; }
  refreshAi().then(draw).catch(() => {});
  if (asking !== token) return;
  asking = null;
  if (r && r.ok) turn.res = r;
  else { turn.error = (r && r.error) || 'Something went wrong.'; turn.code = r && r.code; }
  draw();
  toLatest();
}

function submit(text) {
  const q = String(text ?? P.input.value).trim();
  if (!q || asking) return;
  const key = mode === 'past' ? 'pastme' : 'ask';
  if (!aiReady()) { openAiSettings(); return; }
  if (aiState() && !aiFeatureOn(key)) { toast(`${mode === 'past' ? 'Ask past you' : 'Ask my notes'} is turned off in AI settings.`, 6000, { label: 'AI settings', onClick: openAiSettings }); return; }
  const before = mode === 'past' ? beforeDay() : null;
  if (mode === 'past' && !before) { toast('Pick a date first.'); P.pick.focus(); return; }
  const b = scope === 'board' ? api.board() : null;
  if (scope === 'board' && !b) { toast('Unlock this board first, or ask all boards.'); return; }
  if (text == null) { P.input.value = ''; grow(); }
  const turn = { mode, q, board: b ? b.id : null, before, where: b ? b.title || 'Untitled' : '' };
  talks[mode].push(turn);
  run(turn);
}

function retry(turn) {
  if (asking) return;
  delete turn.error;
  delete turn.code;
  run(turn);
}

// ---------- panel ----------

function grow() {
  const ta = P.input;
  ta.style.height = 'auto';
  ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`;
}

const seg = (label, options, onPick) => {
  const btns = options.map(([v, text]) => h('button', { 'data-v': v, role: 'radio', 'aria-checked': 'false', onclick: () => { onPick(v); draw(); } }, text));
  return [h('div', { class: 'ai-seg ask-seg', role: 'radiogroup', 'aria-label': label }, btns), btns];
};

function openPanel(to = mode) {
  mode = to;
  if (P) { draw(); P.input.focus(); return; }
  const app = document.getElementById('app');
  const [modeSeg, modeBtns] = seg('What to ask', [['notes', 'My notes'], ['past', 'Past me']], (v) => { mode = v; });
  const [scopeSeg, scopeBtns] = seg('Where to look', [['all', 'All boards'], ['board', 'This board']], (v) => { scope = v; });
  const input = h('textarea', { class: 'ask-input', rows: '1', maxlength: '2000', 'aria-label': 'Your question', oninput: grow });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
  });
  const pick = h('input', { class: 'pop-input ask-pick', type: 'date', max: dayStr(new Date()), value: picked, 'aria-label': 'Before this day', onchange: () => { picked = pick.value; draw(); } });
  const sel = h('select', { class: 'ai-select', 'aria-label': 'Me before', onchange: () => { ago = sel.value; draw(); if (ago === 'date') pick.focus(); } }, MONTHS.map(([v, l]) => h('option', { value: v }, l)));
  sel.value = ago;
  const send = h('button', { class: 'ask-send', title: 'Ask (Enter)', 'aria-label': 'Ask', onclick: () => submit() }, icon('arrow-up', 16));
  const fresh = iconBtn('square-pen', 'New conversation', () => { asking = null; talks[mode] = []; draw(); P.input.focus(); });
  const log = h('div', { class: 'ask-log' });
  const hint = h('div', { class: 'ask-hint' });
  const setup = h('div', { class: 'ask-setup' }, h('span', {}, 'Add an API key to ask your notes.'), h('button', { class: 'btn', onclick: openAiSettings }, 'Set up AI'));
  const date = h('div', { class: 'ask-date' }, h('span', {}, 'Me before'), sel, pick);
  const el = h('aside', { id: 'ask-panel', 'aria-label': 'Ask my notes' },
    h('header', { class: 'ask-head' }, h('div', { class: 'ask-title' }, 'Ask'), fresh, iconBtn('x', `Close (Esc)`, closePanel)),
    h('div', { class: 'ask-opts' }, modeSeg, scopeSeg, date),
    log, setup,
    h('div', { class: 'ask-compose' }, input, send), hint);
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePanel(); }
  });
  P = { el, log, input, send, fresh, hint, setup, date, pick, modeBtns, scopeBtns };
  app.append(el);
  app.classList.add('ask-open');
  draw();
  toLatest();
  input.focus();
  refreshAi().then(draw).catch(() => {});
}

function closePanel() {
  if (!P) return;
  P.el.remove();
  document.getElementById('app').classList.remove('ask-open');
  P = null;
}

export function setup() {
  addSideLink({ id: 'ask-btn', label: 'Ask my notes', icon: 'message-circle-question-mark', title: `Ask my notes (${KEYS})`, order: 20, onclick: () => (P && mode === 'notes' ? closePanel() : openPanel('notes')) });
  registerCommand({ id: 'ask.open', label: 'Ask my notes', icon: 'message-circle-question-mark', keys: KEYS, run: () => openPanel('notes') });
  registerCommand({ id: 'ask.past', label: 'Ask past you', icon: 'history', run: () => openPanel('past') });
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'j' || e.defaultPrevented) return;
    if (document.querySelector('.tpl-backdrop, .pal-backdrop, .recorder')) return;
    e.preventDefault();
    if (P && P.el.contains(document.activeElement)) closePanel(); else openPanel();
  });
  on('board:opened', () => { if (P) draw(); });
}
