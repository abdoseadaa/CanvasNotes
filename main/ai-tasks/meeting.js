'use strict';

// Meeting notes from a transcript: a summary, decisions and tasks.

const { AiError, COMMON, obj, arr, str } = require('./_shared');

const RESULT = obj({
  title: str,
  headings: obj({ decisions: str, tasks: str, transcript: str }),
  summary: arr(str),
  decisions: arr(str),
  tasks: arr(obj({ text: str, person: str, due: str })),
});

const line = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const lines = (v, count, max) => (Array.isArray(v) ? v : []).map((x) => line(x, max)).filter(Boolean).slice(0, count);

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A real date within five years of now, or ''. */
function cleanDay(v) {
  const s = String(v || '').trim();
  if (!DAY.test(s)) return '';
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return '';
  return Math.abs(d.getTime() - Date.now()) < 5 * 366 * 86400000 ? s : '';
}

function clean(data) {
  const hs = data.headings && typeof data.headings === 'object' ? data.headings : {};
  const out = {
    title: line(data.title, 120),
    headings: {
      decisions: line(hs.decisions, 40) || 'Decisions',
      tasks: line(hs.tasks, 40) || 'Tasks',
      transcript: line(hs.transcript, 40) || 'Transcript',
    },
    summary: lines(data.summary, 12, 2000),
    decisions: lines(data.decisions, 60, 1000),
    tasks: (Array.isArray(data.tasks) ? data.tasks : [])
      .map((t) => ({ text: line(t && t.text, 1000), person: line(t && t.person, 80), due: cleanDay(t && t.due) }))
      .filter((t) => t.text).slice(0, 100),
  };
  if (!out.summary.length && !out.decisions.length && !out.tasks.length) throw new AiError('No meeting notes could be made from this text.');
  return out;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const dayName = (s) => (DAY.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) ? `${WEEKDAYS[new Date(`${s}T00:00:00Z`).getUTCDay()]}, ${s}` : '');

exports.tasks = {
  meeting: {
    feature: { key: 'meeting', label: 'Meeting notes', hint: 'Summary, decisions and tasks from a recording or a transcript.', order: 32 },
    system: (o) => {
      const day = dayName(String(o.date || ''));
      return `${COMMON}\n${o.merge
        ? 'The note is a JSON list of meeting notes made from consecutive parts of one meeting. Merge them into one: combine the summaries, '
          + 'remove repeats, and when a later part changes a decision or a task, keep the later version.'
        : `The note is the transcript of a meeting${o.part ? ' (one part of a longer one)' : ''}. Speech recognition may have misheard words. Write its meeting notes.`}\n`
        + 'title: a short name for the meeting, up to 8 words.\n'
        + 'summary: one to four short paragraphs with what was discussed and why it matters.\n'
        + 'decisions: only what was actually agreed, one per entry. Empty if nothing was decided.\n'
        + 'tasks: what someone committed to or was asked to do. text is a short action starting with a verb, without the date. person is who does it, '
        + 'or an empty string if that is not clear. due is a YYYY-MM-DD date only when the transcript gives a clear date for it, otherwise an empty string. '
        + `${day ? `The meeting took place on ${day}, unless the transcript says otherwise; work out words like "Friday" or "tomorrow" from that.` : 'Leave due empty for relative dates.'}\n`
        + 'headings: the words "Decisions", "Tasks" and "Transcript" in the language of the transcript.\n'
        + 'Write everything in the language of the transcript, as plain text without Markdown.';
    },
    schema: RESULT,
    clean,
  },
};
