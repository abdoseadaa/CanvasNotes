// Due dates and tasks: the rules, with no page or Electron code. The page and
// the main process (main/features/reminders.js) both load this file, so keep
// it free of imports.
//
// A checklist row, text block or sticky can carry:
//   due       'YYYY-MM-DD' or 'YYYY-MM-DDTHH:mm', local time
//   repeat    'daily' | 'weekly' | 'monthly' (only with due)
//   repeatDay day of the month a monthly repeat aims for (31 stays 31 after February)
//   status    id of its Kanban column (see boardColumns)
//   done      true when finished

export const REPEATS = ['daily', 'weekly', 'monthly'];

const pad = (n) => String(n).padStart(2, '0');

// ---------- dates ----------

export const isoDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** A Date at noon on an ISO day (noon, so clock changes can't shift the day). */
export function dayDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d, 12);
}

export function addDays(iso, n) {
  const d = dayDate(iso);
  d.setDate(d.getDate() + n);
  return isoDate(d);
}

/** Moves by whole months, staying inside short months. `day` is the day to aim for. */
export function addMonths(iso, n, day = +iso.slice(8)) {
  const [y, m] = iso.split('-').map(Number);
  const first = new Date(y, m - 1 + n, 1, 12);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0, 12).getDate();
  first.setDate(Math.min(day, last));
  return isoDate(first);
}

/** Days from a to b. */
export const dayDiff = (a, b) => Math.round((dayDate(b) - dayDate(a)) / 864e5);

/** First day of the week `iso` is in. firstDay: 0 is Sunday. */
export const weekStart = (iso, firstDay) => addDays(iso, -((dayDate(iso).getDay() - firstDay + 7) % 7));

/** The weeks shown for a month, each an array of 7 ISO days. */
export function monthWeeks(iso, firstDay) {
  const month = iso.slice(0, 7);
  const out = [];
  let d = weekStart(`${month}-01`, firstDay);
  do {
    out.push(Array.from({ length: 7 }, (_, i) => addDays(d, i)));
    d = addDays(d, 7);
  } while (d.slice(0, 7) === month);
  return out;
}

/** Reads a stored due value: { due, date, time } or null when it isn't a real date. */
export function parseDue(v) {
  const m = typeof v === 'string' && /^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d))?$/.exec(v);
  if (!m || +m[1] < 1970 || +m[2] < 1 || +m[2] > 12 || +m[3] < 1) return null;
  if (+m[3] > new Date(+m[1], +m[2], 0, 12).getDate()) return null;
  if (m[4] && (+m[4] > 23 || +m[5] > 59)) return null;
  return { due: v, date: v.slice(0, 10), time: m[4] ? `${m[4]}:${m[5]}` : null };
}

export const repeatOf = (o) => (o && REPEATS.includes(o.repeat) && parseDue(o.due) ? o.repeat : null);

/** The moment a due date falls on; all-day ones at `allDay` ('HH:mm'). */
export function dueTime(due, allDay = '09:00') {
  const p = parseDue(due);
  if (!p) return NaN;
  const [y, mo, d] = p.date.split('-').map(Number);
  const [h, mi] = (p.time || allDay).split(':').map(Number);
  return new Date(y, mo - 1, d, h, mi).getTime();
}

/** All-day dates are overdue the day after; timed ones once the time has passed. */
export function isOverdue(due, now = new Date()) {
  const p = parseDue(due);
  if (!p) return false;
  return p.time ? dueTime(due) < now.getTime() : p.date < isoDate(now);
}

/** "Today", "Tomorrow", "Friday", "Dec 24" or "Jan 3, 2028", with the time if there is one. */
export function fmtDue(due, now = new Date()) {
  const p = parseDue(due);
  if (!p) return '';
  const n = dayDiff(isoDate(now), p.date);
  let s;
  if (n === 0) s = 'Today';
  else if (n === 1) s = 'Tomorrow';
  else if (n === -1) s = 'Yesterday';
  else if (n > 1 && n < 7) s = dayDate(p.date).toLocaleDateString(undefined, { weekday: 'long' });
  else {
    const opts = { month: 'short', day: 'numeric' };
    if (p.date.slice(0, 4) !== isoDate(now).slice(0, 4)) opts.year = 'numeric';
    s = dayDate(p.date).toLocaleDateString(undefined, opts);
  }
  return p.time ? `${s}, ${fmtTimeOf(due)}` : s;
}

export function fmtTimeOf(due) {
  const p = parseDue(due);
  return p && p.time ? new Date(dueTime(due)).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : '';
}

/** " (due Dec 24, 2026)" for exports, where "Tomorrow" would go stale. Empty without a date. */
export function dueNote(o) {
  const p = parseDue(o && o.due);
  if (!p) return '';
  const time = fmtTimeOf(o.due);
  return ` (due ${dayDate(p.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}${time ? `, ${time}` : ''})`;
}

// ---------- changing a task ----------

/** Sets or clears a due date and repeat. `repeat` undefined keeps the one it has. */
export function setDue(o, due, repeat = o.repeat) {
  const p = parseDue(due);
  if (!p) { delete o.due; delete o.repeat; delete o.repeatDay; return; }
  if (o.due !== p.due || o.repeat !== repeat) delete o.repeatDay;
  o.due = p.due;
  if (REPEATS.includes(repeat)) o.repeat = repeat; else delete o.repeat;
}

/** The next date of a repeating task that isn't in the past, or null. */
export function nextDue(o, now = new Date()) {
  const repeat = repeatOf(o);
  if (!repeat) return null;
  const p = parseDue(o.due);
  const day = repeat === 'monthly' && o.repeatDay >= 1 && o.repeatDay <= 31 ? o.repeatDay : +p.date.slice(8);
  for (let k = 1; k < 40000; k++) {
    const date = repeat === 'daily' ? addDays(p.date, k) : repeat === 'weekly' ? addDays(p.date, 7 * k) : addMonths(p.date, k, day);
    const due = p.time ? `${date}T${p.time}` : date;
    if (!isOverdue(due, now)) return { due, day };
  }
  return null;
}

/**
 * Marks a task done or not. A repeating one moves to its next date instead of
 * staying done; then this returns the new due date, otherwise null.
 */
export function setDone(o, done, now = new Date()) {
  const next = done ? nextDue(o, now) : null;
  if (!next) { if (done || o.done !== undefined) o.done = !!done; return null; }
  if (o.repeat === 'monthly' && next.day > 28) o.repeatDay = next.day;
  o.due = next.due;
  if (o.done !== undefined) o.done = false;
  delete o.status; // back to the first column
  return next.due;
}

/** Moves the task part (done, due, column) of one row or block to another. */
export function moveTask(from, to) {
  for (const k of ['due', 'repeat', 'repeatDay', 'status', 'done']) {
    if (from[k] === undefined) continue;
    to[k] = from[k];
    if (k === 'done') from[k] = false; else delete from[k];
  }
}

// ---------- tasks on a board ----------

const words = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

/**
 * The tasks on a board: every checklist row with text, plus text blocks and
 * stickies that have a due date or were put on the Kanban board.
 * Each is { key, itemId, rowId, kind, text, due, repeat, done, status, list, o, it };
 * `o` is the row or item itself. Values of the wrong type are left out: others
 * may write on a shared board, and one bad row must not stop everything else.
 */
export function boardTasks(board) {
  const out = [];
  const add = (o, it, rowId) => {
    const p = parseDue(o.due);
    const text = words(o.text);
    if (!text.trim() && !p) return;
    out.push({
      key: rowId || it.id, itemId: it.id, rowId: rowId || null, kind: rowId ? 'row' : it.type, text,
      due: p ? p.due : null, repeat: repeatOf(o), done: !!o.done, status: typeof o.status === 'string' ? o.status : null,
      list: rowId ? words(it.title) : '', o, it,
    });
  };
  for (const it of board && Array.isArray(board.items) ? board.items : []) {
    if (!it || typeof it.id !== 'string') continue;
    if (it.type === 'checklist') {
      (Array.isArray(it.rows) ? it.rows : []).forEach((r, i) => { if (r && typeof r === 'object') add(r, it, (typeof r.id === 'string' && r.id) || `${it.id}-${i}`); });
    } else if ((it.type === 'text' || it.type === 'sticky') && (parseDue(it.due) || typeof it.status === 'string')) add(it, it, null);
  }
  return out;
}

/** Due order: dates first to last, all-day before timed, undated at the end. */
export const byDue = (a, b) => (a.due || '9').localeCompare(b.due || '9');

// ---------- typed dates ----------

/** The start of a typed date that needs another word: "next", "in 3", "dec". */
export const startsWhen = (s) => /^(in( \d{1,3})?|next|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|\d{1,2}|.+ at)$/i.test(s.trim());

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function parseTime(s) {
  const m = /^(\d{1,2})(?::(\d\d))?\s*(am|pm)?$/.exec(s);
  if (!m || (!m[2] && !m[3])) return null;
  let hr = +m[1];
  const mi = +(m[2] || 0);
  if (m[3]) { if (hr < 1 || hr > 12) return null; hr = (hr % 12) + (m[3] === 'pm' ? 12 : 0); }
  return hr > 23 || mi > 59 ? null : `${pad(hr)}:${pad(mi)}`;
}

/**
 * A typed date such as "tomorrow 3pm", "friday", "next week", "in 3 days",
 * "dec 24 at 15:00" or "2027-01-05", as a due value. Null if it's anything else.
 */
export function parseWhen(input, now = new Date()) {
  const s = String(input || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!s || s.length > 40) return null;
  const today = isoDate(now);
  const withTime = /^(.*?) (?:at )?(\d{1,2}(?::\d\d)?\s?(?:am|pm)?)$/.exec(s);
  const time = withTime && parseTime(withTime[2]);
  const day = time ? withTime[1] : s;
  let date = null;
  let m;
  if (day === 'today') date = today;
  else if (day === 'tomorrow' || day === 'tmr') date = addDays(today, 1);
  else if (day === 'next week') date = addDays(today, 7);
  else if ((m = /^in (\d{1,3}) (day|week|month)s?$/.exec(day))) date = m[2] === 'month' ? addMonths(today, +m[1]) : addDays(today, +m[1] * (m[2] === 'week' ? 7 : 1));
  else if ((m = /^(?:next )?([a-z]+)$/.exec(day)) && DAYS.includes(m[1])) date = addDays(today, ((DAYS.indexOf(m[1]) - dayDate(today).getDay() + 6) % 7) + 1);
  else if (/^\d{4}-\d\d-\d\d$/.test(day)) date = day;
  else if ((m = /^([a-z]{3,9}) (\d{1,2})$/.exec(day) || /^(\d{1,2}) ([a-z]{3,9})$/.exec(day))) {
    const [name, num] = /^\d/.test(m[1]) ? [m[2], m[1]] : [m[1], m[2]];
    const mo = MONTHS.indexOf(name.slice(0, 3));
    const full = new Date(2000, mo, 1).toLocaleDateString('en-US', { month: 'long' }).toLowerCase();
    if (mo >= 0 && full.startsWith(name)) {
      date = `${today.slice(0, 4)}-${pad(mo + 1)}-${pad(+num)}`;
      if (date < today) date = `${+today.slice(0, 4) + 1}${date.slice(4)}`;
    }
  }
  const p = date && parseDue(time ? `${date}T${time}` : date);
  return p ? p.due : null;
}
