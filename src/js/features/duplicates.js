// Duplicate and conflicting notes: a page over the board area.
//
// Duplicates are found on this PC (main/insights/similar.js). Conflicts need
// AI: the same scan picks pairs that seem to be about the same thing, and only
// those are sent, in small batches, after the page has said how much that is.

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { api, settings, registerCommand } from '../api.js';
import { toast } from '../ui.js';
import { ensureAi, runAi } from '../ai-core.js';
import { openPage, closePage, insights, providerName, aboutChars, count, deleteNote, boardLink, boardTitle, shortDate, noteText } from './insight-common.js';

const NOTE_CHARS = 500; // sent per note
const BATCH_PAIRS = 14;
const MAX_DISMISSED = 2000;

const noteKey = (n) => `${n.id}~${n.hash}`;
/** A conflict is remembered for this wording of both notes; a duplicate for the notes themselves. */
const conflictKey = (a, b) => `c:${[noteKey(a), noteKey(b)].sort().join('|')}`;
const dupKey = (list) => `d:${list.map((n) => n.id).sort().join('|')}`;

function dismissed() {
  const s = settings();
  if (!Array.isArray(s.dupDismissed)) s.dupDismissed = [];
  return s.dupDismissed;
}
function dismiss(key) {
  const list = dismissed().filter((k) => k !== key);
  list.push(key);
  settings().dupDismissed = list.slice(-MAX_DISMISSED);
  api.saveLibrary();
}
function undismiss(key) {
  settings().dupDismissed = dismissed().filter((k) => k !== key);
  api.saveLibrary();
}

// Paid for already, so kept while the app is open.
const checked = new Set(); // conflict keys
let conflicts = []; // [{ a, b, what, kind }]

// ---------- word differences ----------

/** Text of `a` with the words that aren't in `b` (in order) marked. */
function diffText(a, b) {
  const split = (s) => s.match(/\s+|[^\s]+/g) || [];
  const A = split(a);
  const wa = A.filter((x) => x.trim());
  const wb = split(b).filter((x) => x.trim());
  if (wa.length > 250 || wb.length > 250) return [a];
  const same = (x, y) => x.toLowerCase() === y.toLowerCase();
  const L = Array.from({ length: wa.length + 1 }, () => new Uint16Array(wb.length + 1));
  for (let i = wa.length - 1; i >= 0; i--) for (let j = wb.length - 1; j >= 0; j--) L[i][j] = same(wa[i], wb[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const keep = new Set();
  for (let i = 0, j = 0; i < wa.length && j < wb.length;) {
    if (same(wa[i], wb[j])) { keep.add(i); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++;
  }
  let k = 0;
  return A.map((x) => (x.trim() && !keep.has(k++) ? h('mark', {}, x) : x));
}

// ---------- what is sent ----------

/** Splits pairs into requests: [{ pairs, text, options, notes }]. */
function batches(pairs) {
  const out = [];
  for (let i = 0; i < pairs.length; i += BATCH_PAIRS) {
    const part = pairs.slice(i, i + BATCH_PAIRS);
    const notes = [];
    const num = (n) => {
      let k = notes.findIndex((x) => x.id === n.id);
      if (k < 0) { notes.push(n); k = notes.length - 1; }
      return k + 1;
    };
    const nums = part.map((p) => [num(p.a), num(p.b)]);
    const body = notes.map((n, k) => `[${k + 1}] Board: ${n.boardTitle}${n.heading ? `. Under: ${n.heading}` : ''}\n${n.text.slice(0, NOTE_CHARS)}`).join('\n\n');
    out.push({ pairs: part, notes, options: { pairs: nums }, text: `NOTES\n${body}\n\nPAIRS TO COMPARE\n${nums.map(([a, b]) => `${a} and ${b}`).join('\n')}` });
  }
  return out;
}

// ---------- page ----------

export async function openDuplicates() {
  const body = openPage({
    name: 'duplicates', title: 'Duplicates and conflicts', icon: 'copy-check', wide: true,
    sub: 'Notes you wrote twice, and notes that disagree with each other.',
  });
  if (!body) return;
  const wait = (label) => h('div', { class: 'in-wait' }, h('span', { class: 'ai-spin' }), label);
  body.append(wait('Comparing your notes…'));

  const data = await insights('duplicates', {
    locale: navigator.language, dismissed: dismissed(), check: conflicts.flatMap((c) => [noteKey(c.a), noteKey(c.b)]),
  });
  if (!body.isConnected) return;
  if (!data) { closePage(); return; }
  const alive = new Set(data.alive);
  conflicts = conflicts.filter((c) => alive.has(noteKey(c.a)) && alive.has(noteKey(c.b)));

  const hidden = new Set(dismissed());
  const gone = new Set(); // ids of notes deleted from this page
  const all = [
    ...data.exact.map((notes) => ({ kind: 'same', notes, key: dupKey(notes) })),
    ...data.near.map((p) => ({ kind: 'near', notes: [p.a, p.b], key: dupKey([p.a, p.b]) })),
  ];
  const groups = () => all.filter((g) => !hidden.has(g.key))
    .map((g) => ({ ...g, notes: g.notes.filter((n) => !gone.has(n.id)) })).filter((g) => g.notes.length > 1);
  const open = (c) => !gone.has(c.a.id) && !gone.has(c.b.id) && !hidden.has(conflictKey(c.a, c.b));

  const dupBox = h('section', { class: 'in-section' });
  const conBox = h('section', { class: 'in-section' });
  body.replaceChildren(conBox, dupBox);

  async function remove(note) {
    const back = await deleteNote(note);
    if (!back) return;
    gone.add(note.id);
    paint();
    const title = boardTitle(note.board, note.boardTitle);
    toast(`Deleted a note on "${title}"`, 9000, {
      label: 'Undo',
      onClick: async () => {
        if (!(await back())) { toast(`"${title}" couldn't be changed.`); return; }
        gone.delete(note.id);
        if (body.isConnected) paint();
        toast(`Put the note back on "${title}"`, 3000);
      },
    });
  }

  function hide(key) {
    dismiss(key);
    hidden.add(key);
    paint();
    toast('Won\'t show this again', 5000, {
      label: 'Undo', onClick: () => { undismiss(key); hidden.delete(key); if (body.isConnected) paint(); },
    });
  }

  function noteBox(n, content) {
    return h('div', { class: 'dup-note' },
      h('div', { class: 'dup-note-head' }, boardLink(n.board, boardTitle(n.board, n.boardTitle), n.id),
        h('span', { class: 'ai-hint' }, [n.heading, shortDate(n.changedAt)].filter(Boolean).join(' · '))),
      content || noteText(n),
      h('div', { class: 'dup-note-foot' },
        h('button', { class: 'ai-link', onclick: () => { closePage(); api.openBoard(n.board, { reveal: n.id }); } }, 'Open'),
        h('button', { class: 'ai-link danger', onclick: () => remove(n) }, 'Delete')));
  }

  function groupCard(g) {
    const [a, b] = g.notes;
    const near = g.kind === 'near';
    return h('article', { class: 'dup-card' },
      h('header', { class: 'dup-head' },
        h('span', { class: 'dup-kind' }, near ? 'Almost the same' : g.notes.length > 2 ? `Same text, ${g.notes.length} times` : 'Same text'),
        h('button', { class: 'ai-link', onclick: () => hide(g.key) }, 'Dismiss')),
      h('div', { class: 'dup-pair' }, near
        ? [noteBox(a, h('div', { class: 'in-note-text' }, diffText(a.text, b.text), a.cut ? '…' : '')), noteBox(b, h('div', { class: 'in-note-text' }, diffText(b.text, a.text), b.cut ? '…' : ''))]
        : g.notes.map((n) => noteBox(n))));
  }

  function conflictCard(c) {
    return h('article', { class: 'dup-card conflict' },
      h('header', { class: 'dup-head' }, h('span', { class: 'dup-kind' }, icon('triangle-alert', 14), c.what),
        h('button', { class: 'ai-link', onclick: () => hide(conflictKey(c.a, c.b)) }, 'Dismiss')),
      h('div', { class: 'dup-pair' }, noteBox(c.a), noteBox(c.b)));
  }

  let shownGroups = 30;
  function paintDups() {
    const list = groups();
    dupBox.replaceChildren(
      h('div', { class: 'in-section-head' }, h('h2', {}, 'Duplicates'),
        h('span', { class: 'ai-hint' }, `Compared ${count(data.notes, 'note')} on ${count(data.boards, 'board')}, on this PC only. Headings and very short notes are skipped.`)),
      ...list.slice(0, shownGroups).map(groupCard),
      list.length ? '' : h('div', { class: 'in-empty' }, icon('check', 20), h('div', {}, 'No duplicates found.')),
      list.length > shownGroups ? h('button', { class: 'btn', onclick: () => { shownGroups += 30; paintDups(); } }, `Show more (${list.length - shownGroups} left)`) : '',
      data.more ? h('div', { class: 'ai-hint' }, `${count(data.more, 'more match', 'more matches')} not listed. Clear some of these and scan again.`) : '');
  }

  let run = null; // { done, total, stop }
  function paintConflicts() {
    const found = conflicts.filter(open);
    const todo = data.candidates.filter((c) => open(c) && !checked.has(conflictKey(c.a, c.b)));
    const plan = batches(todo);
    const chars = plan.reduce((n, b) => n + b.text.length, 0);
    const start = h('div', { class: 'ai-card dup-ask' });
    if (run) {
      start.append(h('div', { class: 'in-wait' }, h('span', { class: 'ai-spin' }), `Checked ${run.done} of ${count(run.total, 'pair')}…`),
        h('button', { class: 'btn', disabled: run.stop, onclick: () => { run.stop = true; paintConflicts(); } }, run.stop ? 'Stopping…' : 'Cancel'));
    } else if (todo.length) {
      start.append(
        h('p', {}, `${count(todo.length, 'pair')} of notes ${todo.length === 1 ? 'seems' : 'seem'} to be about the same thing. AI can check whether they disagree on a date, a price, a decision or anything else.`),
        h('p', { class: 'ai-hint' }, `Sends ${aboutChars(chars)} to ${providerName()} in ${count(plan.length, 'request')}: these notes (the first ${NOTE_CHARS} characters of each) with their board and heading names.`),
        h('details', { class: 'ai-details' }, h('summary', {}, 'See the pairs'),
          h('ul', { class: 'dup-list' }, todo.map((c) => h('li', {}, [c.a, c.b].map((n) => h('span', {}, h('b', {}, n.boardTitle), ` ${n.text.replace(/\s+/g, ' ').slice(0, 90)}`)))))),
        h('div', { class: 'in-actions' }, h('button', { class: 'btn primary', onclick: () => check(plan) }, icon('sparkles', 15), `Check ${count(todo.length, 'pair')}`)));
    } else {
      start.append(h('p', { class: 'ai-hint' }, data.candidates.length ? 'All pairs of related notes were checked.' : 'No two notes seem to be about the same thing, so there is nothing to check.'));
    }
    conBox.replaceChildren(
      h('div', { class: 'in-section-head' }, h('h2', {}, 'Conflicts')),
      ...found.map(conflictCard), start,
      !found.length && !run && data.candidates.length && !todo.length ? h('div', { class: 'in-empty' }, icon('check', 20), h('div', {}, 'No conflicts found.')) : '');
  }

  async function check(plan) {
    if (run || !(await ensureAi()) || !body.isConnected) return;
    run = { done: 0, total: plan.reduce((n, b) => n + b.pairs.length, 0), stop: false };
    paintConflicts();
    for (const b of plan) {
      if (run.stop || !body.isConnected) break;
      const r = await runAi('conflicts', { text: b.text, options: b.options, quiet: true });
      if (!r) break; // the reason was shown
      for (const p of b.pairs) checked.add(conflictKey(p.a, p.b));
      for (const c of r.conflicts) conflicts.push({ a: b.notes[c.a - 1], b: b.notes[c.b - 1], what: c.what, kind: c.kind });
      run.done += b.pairs.length;
      if (body.isConnected) paintConflicts();
    }
    run = null;
    if (body.isConnected) paintConflicts();
  }

  function paint() { paintConflicts(); paintDups(); }
  paint();
}

export function setupDuplicates() {
  registerCommand({ id: 'insight.duplicates', label: 'Find duplicates and conflicts', icon: 'copy-check', run: openDuplicates });
}
