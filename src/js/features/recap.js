// Weekly recap: what changed across boards in a week, written up by AI when
// asked, and saved as a board if wanted.
//
// What changed comes from the index in main/features/insights.js. Finished and
// open tasks are listed from the notes themselves, so they are exact; AI only
// writes the summary, highlights, progress and loose ends.

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { api, settings, registerCommand, registerSettingsTab } from '../api.js';
import { toast } from '../ui.js';
import { runAi, textFromBlock } from '../ai-core.js';
import { newItem, placeBelow } from '../model.js';
import { closePage, insights, providerName, aboutChars, count, boardLink, boardHtml, boardTitle, escapeHtml } from './insight-common.js';
import { openSettings } from './settings.js';

const MAX_SEND = 30000; // characters of notes in one recap
const PER_NOTE = 500;
const OPEN_TASKS = 15;

// ---------- weeks ----------

const pad = (n) => String(n).padStart(2, '0');
const dayStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseDay = (s) => new Date(`${s}T12:00:00`);
const plus = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, 12);

/** First weekday where the user lives: 0 Sunday, 1 Monday, 6 Saturday. */
function firstWeekday() {
  try {
    const l = new Intl.Locale(navigator.language);
    const info = typeof l.getWeekInfo === 'function' ? l.getWeekInfo() : l.weekInfo;
    return info.firstDay % 7;
  } catch { return 1; }
}
/** The week `back` weeks ago: { from, to } as YYYY-MM-DD. */
function week(back = 0) {
  const now = plus(new Date(), 0);
  const start = plus(now, -((now.getDay() - firstWeekday() + 7) % 7) - 7 * back);
  return { from: dayStr(start), to: dayStr(plus(start, 6)) };
}
function spanLabel({ from, to }) {
  const f = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  return from === to ? f.format(parseDay(from)) : f.formatRange(parseDay(from), parseDay(to));
}
const longDay = (s) => parseDay(s).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });

// ---------- what is sent ----------

/** Text for the model and the notes in it, by number. Takes turns between boards when it can't fit all. */
function sendable(data, span) {
  const queues = data.boards.map((b) => data.notes.filter((n) => n.board === b.id));
  const picked = new Set();
  let size = 0;
  for (let i = 0, more = true; more && size < MAX_SEND; i++) {
    more = false;
    for (const q of queues) {
      if (!q[i]) continue;
      more = true;
      const len = Math.min(q[i].text.length, PER_NOTE) + 60;
      if (size + len > MAX_SEND) continue;
      size += len;
      picked.add(q[i]);
    }
  }
  const notes = [];
  const parts = [`Period: ${spanLabel(span)}`];
  data.boards.forEach((b, k) => {
    const list = queues[k].filter((n) => picked.has(n));
    if (!list.length) return;
    parts.push(`\nBoard: ${b.title}${b.isNew ? ' (new board)' : ''}`);
    for (const n of list) {
      notes.push(n);
      const kind = n.type === 'text' ? (n.style === 'h1' || n.style === 'h2' ? 'heading' : 'text') : n.type;
      // Checklists are sent as what was finished and what is open.
      const body = n.type === 'checklist'
        ? [n.done.length ? `Finished in this period: ${n.done.join('; ')}` : '', n.open.length ? `Still open: ${n.open.join('; ')}` : ''].filter(Boolean).join('\n') || n.text
        : n.text;
      parts.push(`[${notes.length}] (${n.change} ${kind}${n.heading ? `, under "${n.heading}"` : ''}) ${body.trim() ? body.slice(0, PER_NOTE) : '(no text)'}`);
    }
  });
  return { text: parts.join('\n'), notes };
}

// ---------- page ----------

export const openRecap = (which = 'this') => openSettings('recap', { which });

/** Fills the Weekly recap tab in Settings. */
function mountRecap(body, { which = 'this' } = {}) {
  let mode = which;
  let span = week(which === 'last' ? 1 : 0);
  let data = null;
  let result = null; // { ai, points: { summary, highlights, forward, loose }, notes }
  let writing = false;

  const range = h('div', { class: 'rec-range' });
  const card = h('div', { class: 'ai-card' });
  const out = h('div', { 'aria-live': 'polite' });
  body.append(range, card, out, h('section', { class: 'ai-card st-card' }, h('div', { class: 'st-head' }, h('h2', {}, 'Reminder')), reminderRow()));

  function paintRange() {
    const pick = (m, s) => { mode = m; if (s) span = s; paintRange(); load(); };
    const seg = h('div', { class: 'ai-seg', role: 'radiogroup', 'aria-label': 'Period' }, [
      ['this', 'This week', () => week(0)], ['last', 'Last week', () => week(1)], ['pick', 'Pick dates', () => null],
    ].map(([m, label, s]) => h('button', { class: m === mode ? 'on' : '', role: 'radio', 'aria-checked': String(m === mode), onclick: () => pick(m, s()) }, label)));
    const today = dayStr(new Date());
    const input = (k, label) => {
      const el = h('input', { class: 'pop-input', type: 'date', value: span[k], max: k === 'from' ? today : null, 'aria-label': label });
      el.addEventListener('change', () => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(el.value)) return;
        span = { ...span, [k]: el.value };
        if (span.from > span.to) span = { from: el.value, to: el.value };
        paintRange();
        load();
      });
      return el;
    };
    range.replaceChildren(seg, mode === 'pick'
      ? h('div', { class: 'rec-dates' }, input('from', 'First day'), 'to', input('to', 'Last day'))
      : h('span', { class: 'rec-span' }, spanLabel(span)));
  }

  let turn = 0;
  async function load() {
    const mine = ++turn;
    data = null;
    result = null;
    out.replaceChildren();
    card.replaceChildren(h('div', { class: 'in-wait' }, h('span', { class: 'ai-spin' }), 'Looking at what changed…'));
    const r = await insights('changes', span);
    if (!body.isConnected || mine !== turn) return;
    data = r;
    paintCard();
  }

  function trackingNote() {
    if (!data.partial) return null;
    const known = data.notes.length || data.unknown.length;
    const others = data.unknown.length ? ` ${count(data.unknown.length, 'board')} ${data.unknown.length === 1 ? 'was' : 'were'} edited in this period before that: ${data.unknown.slice(0, 3).map((b) => b.title).join(', ')}${data.unknown.length > 3 ? ` and ${data.unknown.length - 3} more` : ''}. Which notes changed there isn't known.` : '';
    return h('div', { class: 'rec-note' }, icon('info', 15), h('span', {},
      span.to < data.since && !known ? `There is no data for this period. CanvasNotes started keeping track of changes on ${longDay(data.since)}.`
        : `CanvasNotes started keeping track of changes on ${longDay(data.since)}, so earlier edits may be missing.${others}`));
  }

  function paintCard() {
    if (!data) { card.replaceChildren(h('p', { class: 'ai-hint' }, 'Your boards couldn\'t be read.'), h('button', { class: 'btn', onclick: load }, 'Try again')); return; }
    const done = data.notes.reduce((n, x) => n + x.done.length, 0);
    if (!data.notes.length) {
      const note = trackingNote();
      card.replaceChildren(...[note, note && span.to < data.since ? null : h('div', { class: 'ai-hint' }, `Nothing changed on your boards ${mode === 'this' ? 'this week yet' : mode === 'last' ? 'last week' : 'in this period'}. Locked boards are not included.`)].filter(Boolean));
      return;
    }
    const send = sendable(data, span);
    const left = data.notes.length - send.notes.length;
    card.replaceChildren(...[
      h('p', { class: 'rec-stats' }, `${count(data.notes.length, 'note')} changed on ${count(data.boards.length, 'board')}${done ? `, ${count(done, 'task')} finished` : ''}`),
      h('div', { class: 'rec-boards' }, data.boards.slice(0, 12).map((b) => { const el = boardLink(b.id, b.title); el.append(h('b', {}, String(b.notes))); return el; }),
        data.boards.length > 12 ? h('span', { class: 'ai-hint' }, `and ${data.boards.length - 12} more`) : null),
      trackingNote(),
      writing ? h('div', { class: 'in-wait' }, h('span', { class: 'ai-spin' }), 'Writing the recap…')
        : h('div', { class: 'in-actions' },
          h('button', { class: `btn${result ? '' : ' primary'}`, onclick: () => write(send) }, icon('sparkles', 15), result && result.ai ? 'Write again' : 'Write recap'),
          result ? null : h('button', { class: 'btn', onclick: plain }, 'List without AI')),
      h('div', { class: 'ai-hint', style: { marginTop: '9px' } }, `Write recap sends ${aboutChars(send.text.length)} to ${providerName()}${left ? `, leaving out ${count(left, 'note')} that didn't fit` : ''}. Notes are shown as they are now. Deleted notes and locked boards are not included.`),
    ].filter(Boolean));
  }

  async function write(send) {
    if (writing) return;
    const mine = turn;
    writing = true;
    paintCard();
    const r = await runAi('recap', { text: send.text, options: { count: send.notes.length }, quiet: true });
    writing = false;
    if (!body.isConnected) return;
    if (r && mine === turn) result = { ai: true, points: r, notes: send.notes };
    if (data) paintCard();
    paintResult();
  }

  /** The same page from counts alone. */
  function plain() {
    const at = (b) => data.notes.findIndex((n) => n.board === b.id) + 1;
    result = {
      ai: false, notes: data.notes,
      points: {
        summary: '',
        highlights: data.boards.map((b) => ({ text: `${count(b.notes, 'note')} ${b.isNew ? 'on a new board' : 'added or edited'}`, notes: [at(b)] })),
        forward: data.notes.flatMap((n, i) => n.done.map((t) => ({ text: t, notes: [i + 1] }))),
        loose: [],
      },
    };
    paintCard();
    paintResult();
  }

  /** [title, points: [{ text, refs: [{ board, item }] }]] for each part that has any. */
  function sections() {
    const { points, notes, ai } = result;
    const refs = (p) => {
      const seen = new Map();
      for (const n of p.notes) { const x = notes[n - 1]; if (x && !seen.has(x.board)) seen.set(x.board, { board: x.board, item: x.id }); }
      return [...seen.values()];
    };
    const list = (ps) => ps.map((p) => ({ text: p.text, refs: refs(p) }));
    const tasks = [...data.open].sort((a, b) => b.fresh - a.fresh);
    return {
      parts: [
        [ai ? 'Highlights' : 'Boards', list(points.highlights)],
        [ai ? 'Moved forward' : 'Finished tasks', list(points.forward)],
        ['Open tasks', tasks.slice(0, OPEN_TASKS).map((t) => ({ text: t.text, refs: [{ board: t.board, item: t.id }] }))],
        ['Loose ends', list(points.loose)],
      ].filter(([, l]) => l.length),
      moreTasks: Math.max(0, tasks.length - OPEN_TASKS),
    };
  }

  function paintResult() {
    if (!result || !data) { out.replaceChildren(); return; }
    const { parts, moreTasks } = sections();
    out.replaceChildren(h('article', { class: 'ai-card rec-out' },
      h('h2', {}, spanLabel(span)),
      result.points.summary ? h('p', {}, result.points.summary) : null,
      parts.map(([title, list]) => [h('h3', {}, title),
        h('ul', {}, list.map((p) => h('li', {}, p.text, p.refs.map((r) => boardLink(r.board, boardTitle(r.board), r.item))))),
        title === 'Open tasks' && moreTasks ? h('div', { class: 'ai-hint' }, `and ${moreTasks} more on these boards`) : null]),
      h('div', { class: 'in-actions' }, h('button', { class: 'btn primary', onclick: makeBoard }, icon('file-plus', 15), 'Save as a board'),
        h('span', { class: 'ai-hint' }, `Makes "Recap: ${spanLabel(span)}"`))));
    out.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  async function makeBoard() {
    const { parts, moreTasks } = sections();
    const holder = { items: [] };
    const add = (style, html) => {
      const t = textFromBlock({ style, html });
      Object.assign(t, placeBelow(holder), { w: 560 });
      holder.items.push(t);
    };
    if (result.points.summary) add('p', escapeHtml(result.points.summary));
    for (const [title, list] of parts) {
      add('h2', escapeHtml(title));
      for (const p of list) add('bullet', `${escapeHtml(p.text)} ${p.refs.map((r) => boardHtml(r.board, boardTitle(r.board))).join(' ')}`);
      if (title === 'Open tasks' && moreTasks) add('p', `and ${moreTasks} more on these boards`);
    }
    const title = `Recap: ${spanLabel(span)}`;
    const ic = 'lucide:calendar-range';
    // extra.recap keeps recaps out of later recaps, collisions and duplicates.
    const b = await api.createBoard({ title, mode: 'tidy', open: false, items: holder.items, extra: { icon: ic, recap: { ...span } } });
    const meta = b && api.library().boards.find((m) => m.id === b.id);
    if (!meta) { toast('The board couldn\'t be made.'); return; }
    meta.icon = ic;
    await api.saveLibrary();
    closePage();
    await api.openBoard(b.id);
  }

  paintRange();
  load();
}

// ---------- reminder ----------
// Off by default. On the first start (or return to the window) in a new week
// it offers last week's recap. It only counts changes on this PC; AI runs when
// the user presses Write recap.

function reminderRow() {
  const input = h('input', { type: 'checkbox', class: 'switch-input', id: 'recap-reminder' });
  input.checked = settings().recapReminder === true;
  input.addEventListener('change', () => {
    settings().recapReminder = input.checked;
    settings().recapWeek = week().from; // starts with the next week
    api.saveLibrary();
  });
  return h('label', { class: 'set-row' },
    h('span', { class: 'set-text' }, h('span', { class: 'set-label' }, 'Remind me each week'),
      h('span', { class: 'set-hint' }, 'Offers last week\'s recap when you first open the app in a new week. It never runs AI on its own.')),
    input, h('span', { class: 'switch', 'aria-hidden': 'true' }));
}

let offering = false;
async function maybeOffer() {
  const s = settings();
  const now = week().from;
  if (offering || s.recapReminder !== true || s.recapWeek === now) return;
  offering = true;
  try {
    const r = await window.cn.invoke('x:insights:changes', week(1));
    s.recapWeek = now;
    api.saveLibrary();
    if (!r || !r.ok || !r.notes.length) return;
    toast(`Last week you changed ${count(r.notes.length, 'note')} on ${count(r.boards.length, 'board')}.`, 20000, { label: 'See the recap', onClick: () => openRecap('last') });
  } catch (err) { console.error(err); } finally { offering = false; }
}

export function setup() {
  registerCommand({ id: 'insight.recap', label: 'Weekly recap', icon: 'calendar-range', run: () => openRecap() });
  registerSettingsTab('recap', {
    mount: mountRecap,
    find: () => [
      { label: 'Remind me each week', hint: 'Offers last week\'s recap when you first open the app in a new week', kw: 'weekly recap reminder notification' },
      { label: 'Weekly recap', hint: 'What changed on your boards this week or last week', kw: 'summary report changes' },
    ],
  });
  setTimeout(maybeOffer, 6000);
  window.addEventListener('focus', () => maybeOffer());
}
