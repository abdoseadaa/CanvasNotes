// Meeting notes: from a voice note (transcribed first, which needs OpenAI) or
// from a transcript that is already text. The current provider writes a
// summary, decisions and tasks.

import { api, registerInsert, registerCommand } from '../api.js';
import { newItem, placeBelow, uid } from '../model.js';
import { toast } from '../ui.js';
import { recordVoice } from '../recorder.js';
import { editBoard } from '../other-board.js';
import {
  aiState, refreshAi, aiFeatureOn, aiCall, runAi, ensureAi, openAiSettings, registerAiAction, isTextual, sourceText, expandList, place, undoToast,
} from '../ai-core.js';

const PART = 50000; // characters sent in one request
const MAX_PARTS = 6;
const MIN_TEXT = 300; // shorter text isn't worth offering this for

const dayStr = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The day a recording was made. Media files are named after the moment they were saved. */
function dayOfFile(file) {
  const m = String(file || '').match(/^([0-9a-z]{8,9})-/);
  const t = m ? parseInt(m[1], 36) : 0;
  return dayStr(t > Date.UTC(2020, 0, 1) && t <= Date.now() ? new Date(t) : new Date());
}

/** Splits text at line or sentence ends into pieces of at most `max` characters. */
function split(text, max) {
  const out = [];
  let rest = text.trim();
  while (rest.length > max) {
    const head = rest.slice(0, max);
    let cut = Math.max(head.lastIndexOf('\n'), head.lastIndexOf('. '), head.lastIndexOf('? '), head.lastIndexOf('! '), head.lastIndexOf('。'), head.lastIndexOf('؟ '));
    if (cut < max * 0.5) cut = head.lastIndexOf(' ');
    if (cut < max * 0.5) cut = max - 1;
    out.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/** The notes for a transcript, or null (already explained). Long ones are read in parts and merged. */
async function writeNotes(transcript, date) {
  const parts = split(transcript, PART);
  if (parts.length > MAX_PARTS) { toast('This transcript is too long for meeting notes. Select part of it.'); return null; }
  if (parts.length === 1) return runAi('meeting', { text: parts[0], options: { date }, label: 'Writing meeting notes' });
  const got = [];
  for (const [i, p] of parts.entries()) {
    const r = await runAi('meeting', { text: p, options: { date, part: true }, label: `Reading part ${i + 1} of ${parts.length}` });
    if (!r) return null;
    got.push(r);
  }
  return runAi('meeting', { text: JSON.stringify(got), options: { date, merge: true }, label: 'Writing meeting notes' });
}

/** Board items for the notes. */
function noteItems(r) {
  const out = [];
  if (r.title) out.push(newItem('text', { text: r.title, style: 'h2' }));
  for (const p of r.summary) out.push(newItem('text', { text: p }));
  if (r.decisions.length) {
    out.push(newItem('text', { text: r.headings.decisions, style: 'h2' }));
    for (const d of r.decisions) out.push(newItem('text', { text: d, style: 'bullet' }));
  }
  if (r.tasks.length) {
    out.push(newItem('checklist', {
      title: r.headings.tasks,
      rows: r.tasks.map((t) => {
        const named = !t.person || t.text.toLocaleLowerCase().includes(t.person.toLocaleLowerCase());
        const row = { id: uid(), text: named ? t.text : `${t.text} (${t.person})`, done: false };
        if (t.due) row.due = t.due;
        return row;
      }),
    }));
  }
  return out;
}

const transcriptItems = (text) => text.split(/\n\s*\n/).flatMap((p) => split(p, 900)).filter(Boolean).map((t) => newItem('text', { text: t }));

/** Tells the user where the result went. */
function report(done, name, msg) {
  if (done.open) undoToast(msg);
  else toast(`${msg} to "${done.board.title || 'Untitled'}"`, 8000, { label: 'Open', onClick: () => api.openBoard(name.board, { reveal: name.item }) });
}

// ---------- from a recording ----------

/** Why a recording can't be turned into notes right now, or ''. */
function audioProblem() {
  const s = aiState();
  if (!s) return 'AI is unavailable right now.';
  if (!s.keys.openai.set) return 'Meeting notes from a recording need an OpenAI key, which is used to transcribe it.';
  if (!aiFeatureOn('transcribe')) return 'Transcription is turned off in AI settings.';
  if (!aiFeatureOn('meeting')) return 'Meeting notes are turned off in AI settings.';
  return '';
}

const settingsToast = (msg) => toast(msg, 10000, { label: 'AI settings', onClick: openAiSettings });

const working = new Set(); // recordings being worked on

export async function notesFromAudio(it) {
  if (working.has(it.id)) { toast('This recording is already being worked on.'); return; }
  if (!aiState()) await refreshAi().catch(() => {});
  const problem = audioProblem();
  if (problem) { settingsToast(problem); return; }
  if (!(await ensureAi())) return; // the provider that writes the notes
  const board = api.board();
  if (!board) return;
  const boardId = board.id;
  working.add(it.id);
  try {
    const heard = await aiCall('x:ai:transcribe', { file: it.file, duration: it.duration || 0 }, { label: 'Transcribing' });
    if (!heard) return;
    const notes = await writeNotes(heard.text, dayOfFile(it.file));
    // The transcript is kept even if the notes failed: it has been paid for.
    const made = notes ? noteItems(notes) : [];
    made.push(newItem('text', { text: notes ? notes.headings.transcript : 'Transcript', style: 'h2' }), ...transcriptItems(heard.text));
    const done = await editBoard(boardId, (b) => {
      const rec = b.items.find((x) => x.id === it.id);
      if (rec) place(b, made, { after: rec });
      else for (const n of made) { Object.assign(n, placeBelow(b)); b.items.push(n); }
    });
    if (!done) { toast('That board can\'t be changed right now, so the notes were not added.', 8000); return; }
    report(done, { board: boardId, item: made[0].id }, notes ? 'Added meeting notes' : 'Added the transcript');
  } finally {
    working.delete(it.id);
  }
}

/** Records first. Without a way to transcribe, it still records and says what is missing. */
async function recordMeeting() {
  await refreshAi().catch(() => {});
  const problem = audioProblem();
  if (problem) settingsToast(`${problem} You can record now and choose Meeting notes on the recording later.`);
  const it = await recordVoice();
  // The view adds the recording once this returns; the notes go below it.
  if (it && !problem) setTimeout(() => notesFromAudio(it).catch((err) => console.error(err)), 50);
  return it ? [it] : null;
}

// ---------- from text ----------

async function notesFromText(items) {
  if (!(await ensureAi())) return;
  const boardId = api.board().id;
  const ids = items.map((x) => x.id);
  const notes = await writeNotes(sourceText(items), dayStr(new Date()));
  if (!notes) return;
  const made = [...noteItems(notes), newItem('text', { text: notes.headings.transcript, style: 'h2' })];
  let gone = false;
  const done = await editBoard(boardId, (b) => {
    const live = b.items.filter((x) => ids.includes(x.id));
    if (!live.length) { gone = true; return false; }
    // Above the transcript, which can be long.
    const first = b.mode === 'space' ? live.reduce((p, q) => ((q.y || 0) < (p.y || 0) ? q : p)) : live[0];
    place(b, made, { before: first });
    return true;
  });
  if (!done) { toast(gone ? 'The transcript is gone, so the notes were not added.' : 'That board can\'t be changed right now, so the notes were not added.', 8000); return; }
  report(done, { board: boardId, item: made[0].id }, 'Added meeting notes');
}

const textLength = (items) => items.reduce((n, it) => n + String(it.text || '').length, 0);

export function setup() {
  registerAiAction({
    key: 'meeting', label: 'Meeting notes', icon: 'users', order: 32, parts: false,
    when: (items, info) => {
      if (items.length === 1 && items[0].type === 'audio') return true;
      if (!isTextual(items) || items.some((it) => it.type !== 'text' && it.type !== 'sticky')) return false;
      const list = expandList(items, info);
      return textLength(list) >= MIN_TEXT ? list : false;
    },
    run: (items) => (items[0].type === 'audio' ? notesFromAudio(items[0]) : notesFromText(items)),
  });
  registerInsert({ id: 'meeting', label: 'Record a meeting', icon: 'users', kw: 'record meeting notes minutes transcript audio call ai', run: recordMeeting });
  registerCommand({
    id: 'meeting.record', label: 'Record a meeting', icon: 'users',
    run: async () => {
      const board = api.board();
      const items = board && await recordMeeting();
      if (!items) return;
      if (api.board() === board) api.insertItems(items);
      else await editBoard(board.id, (b) => { Object.assign(items[0], placeBelow(b)); b.items.push(items[0]); });
    },
  });
}
