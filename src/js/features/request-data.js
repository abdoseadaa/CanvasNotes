// Answers of a request in databases and charts: "Use data" on an answer, the
// dialog that chooses what goes where, and filling again after each send.
// request-rows.js has the rules.

import { h, iconBtn } from '../dom.js';
import { icon } from '../icons.js';
import { api, emit, registerItemActions } from '../api.js';
import { newItem } from '../model.js';
import { openMenu, toast } from '../ui.js';
import { undoToast } from '../ai-core.js';
import { FIELD_KINDS, isFreshDb, kindOf, normalizeDb } from '../db-model.js';
import { dbHooks } from '../db.js';
import { answerData, live, requestName } from '../request-live.js';
import { fullUrl, sendable } from '../request-core.js';
import { fillDb, fillText, keysIn, linkDb, suggest } from '../request-rows.js';
import { dialog } from './table-tools.js';
import { ago } from './trash.js';
import { addNear, commit } from './ai-write-place.js';
import { makeChart } from './chart.js';
import { sendRequest } from './request.js';
import { askFirst } from '../ask-first.js';
import { othersWrite } from '../shared-boards.js';

const dbName = (db) => String(db.title || '').trim() || 'Untitled database';
const linked = (board, it) => board.items.filter((d) => d.type === 'db' && d.link && d.link.request === it.id);
const requestOf = (db) => { const b = api.board(); return (b && db.link && b.items.find((x) => x.type === 'request' && x.id === db.link.request)) || null; };

/** The menu of "Use data" on an answer. */
export function useMenu(it, at) {
  const board = api.board();
  if (!board) return;
  const dbs = linked(board, it);
  openMenu(at, [
    { label: 'Fill a database', icon: 'database', onClick: () => openFill(it) },
    { label: 'Make a chart', icon: 'chart-column', onClick: () => makeChart(it) },
    ...(dbs.length ? ['sep', { heading: 'Filled each time you send' }, ...dbs.map((d) => ({ label: dbName(d), icon: 'database', onClick: () => openFill(it, d) }))] : []),
  ]);
}

// ---------- filling ----------

/** Puts the answer's rows in a database. Returns the counts, or null after saying why not. */
function fill(db, data) {
  const t = data.table(db.link.list);
  const got = t && fillDb(db, db.link, t);
  if (!got) { toast(`This answer isn't like the one ${dbName(db)} was filled from, so nothing changed.`, 6000); return null; }
  db.link.at = Date.now();
  if (got.over) toast(`${dbName(db)} is full. ${got.over.toLocaleString()} rows were left out.`, 6000);
  return got;
}

/** After an answer: databases filled from the request, and charts that follow it. */
export function answered(it) {
  const board = api.board();
  if (!board || !board.items.includes(it)) return;
  const dbs = linked(board, it);
  const charts = board.items.some((c) => c.type === 'chart' && c.table === it.id);
  const data = dbs.length || charts ? answerData(it) : null;
  if (!data) return; // an error, or nothing to read: what's there stays
  api.commit();
  const said = [];
  for (const db of dbs) {
    normalizeDb(db);
    const got = fill(db, data);
    if (got && !got.over) said.push([dbName(db), fillText(got)]);
  }
  api.change(); // charts copy their numbers inside this change
  api.commit();
  for (const db of dbs) emit('db:edited', { id: db.id });
  const news = said.filter(([, t]) => t);
  if (news.length) undoToast(news.map(([n, t]) => `${n}: ${t}`).join(' · '));
  else if (said.length) toast(`${said.map(([n]) => n).join(', ')}: nothing new`, 2000);
}

// ---------- choosing what goes where ----------

const sample = (c, t) => { const r = t.rows.find((x) => x[c.i] !== null); const v = r && r[c.i]; return v === undefined ? '' : Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : c.kind === 'date' ? String(v).replace('T', ' ') : String(v); };
const pick = (label, options, value, onChange) => {
  const s = h('select', { class: 'ai-select', 'aria-label': label }, options.map(([v, l]) => h('option', { value: v }, l)));
  s.value = value;
  s.addEventListener('change', () => onChange(s.value));
  return s;
};

/** Chooses the rows and fields, then fills. `into`: a database to start with. */
export async function openFill(it, into = null) {
  const board = api.board();
  const data = answerData(it);
  if (!board) return;
  if (!data) { toast(live.get(it.id) && live.get(it.id).res ? 'This answer has no rows to use.' : 'Send the request first, so there are rows to choose from.', 5000); return; }
  const dbs = board.items.filter((d) => d.type === 'db').map((d) => normalizeDb(d));

  const choice = await dialog('Fill a database', 'rqf', (close) => {
    let db = into;
    let list = '';
    let t = null;
    let c = null; // { key, to, main, gone }

    const line = (label, control) => h('label', { class: 'rqf-line' }, h('span', {}, label), control);
    const where = h('div', { class: 'rqf-top' });
    const cols = h('div', { class: 'rqf-cols' });
    const how = h('div', { class: 'rqf-how' });
    const go = h('button', { class: 'btn primary', onclick: () => close({ db, list, t, c }) });

    /** The starting choices for the database and list on screen. */
    function start() {
      const l = db && db.link && db.link.request === it.id ? db.link : null;
      if (!list) list = l && data.table(l.list) ? l.list : data.lists[0].key;
      t = data.table(list);
      const old = db && !isFreshDb(db) ? db : null;
      c = { ...suggest(t, old), gone: false };
      if (l && l.list === list) {
        c.gone = l.gone;
        c.key = t.cols.some((x) => x.id === l.key) ? l.key : null;
        for (const x of t.cols) { const m = l.map.find((y) => y.p === x.id); c.to[x.id] = m ? m.f : ''; }
      }
      paint();
    }

    function paint() {
      const old = db && !isFreshDb(db) ? db : null;
      where.replaceChildren(
        line('Fill', pick('Database', [['', 'A new database'], ...dbs.map((d) => [d.id, dbName(d)])], db ? db.id : '', (id) => { db = dbs.find((d) => d.id === id) || null; list = ''; start(); })),
        ...(data.lists.length > 1 ? [line('With', pick('Rows', data.lists.map((l) => [l.key, `${l.label} (${l.count.toLocaleString()} ${l.count === 1 ? 'row' : 'rows'})`]), list, (k) => { list = k; start(); }))] : []));
      cols.replaceChildren(...t.cols.map((x) => {
        const on = h('input', { type: 'checkbox', 'aria-label': `Use ${x.name}` });
        on.checked = !!c.to[x.id];
        const to = old ? pick(`Field for ${x.name}`, [['', 'Not used'], ['new', 'A new field'], ...old.fields.filter((f) => f.kind !== 'image').map((f) => [f.id, f.name || 'Untitled'])], c.to[x.id], (v) => {
          for (const k of Object.keys(c.to)) if (v && v !== 'new' && c.to[k] === v) c.to[k] = ''; // one column a field
          c.to[x.id] = v;
          paint();
        }) : null;
        on.addEventListener('change', () => { c.to[x.id] = on.checked ? 'new' : ''; paint(); });
        const kind = FIELD_KINDS.some((k) => k.key === x.kind) ? kindOf(x.kind) : kindOf('text');
        return h('div', { class: `rqf-col${c.to[x.id] ? '' : ' off'}` }, h('label', {}, on, h('span', { title: kind.label }, icon(kind.icon, 14)), h('b', { title: x.id }, x.name), h('span', { class: 'rqf-ex', dir: 'auto' }, sample(x, t))), to);
      }));
      const keys = keysIn(t);
      how.replaceChildren(
        line('Match rows by', pick('Match rows by', [...keys.map((k) => [k.id, k.name]), ['', 'Everything in the row']], c.key || '', (v) => { c.key = v || null; paint(); })),
        h('div', { class: 'tt-note' }, c.key ? 'Each time you send the request, rows with the same value are updated and new ones are added. Your other fields and notes stay.' : 'Each time you send the request, rows that differ in any way are added as new ones.'),
        h('label', { class: 'tt-check' }, (() => { const g = h('input', { type: 'checkbox' }); g.checked = c.gone; g.addEventListener('change', () => { c.gone = g.checked; }); return g; })(), 'Remove rows that are no longer in the answer'));
      const n = Object.values(c.to).filter(Boolean).length;
      go.disabled = !n;
      go.replaceChildren(db ? 'Fill' : `Add ${t.rows.length.toLocaleString()} ${t.rows.length === 1 ? 'row' : 'rows'}`);
    }

    start();
    return { nodes: [where, cols, how, h('div', { class: 'tt-foot' }, h('span', { class: 'tt-gap' }), h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), go)], focus: go };
  });
  if (!choice) return;
  if (api.board() !== board || !board.items.includes(it)) { toast('The board changed, so nothing was filled.'); return; }

  const { db, list, t, c } = choice;
  const opts = { request: it.id, list, key: c.key, to: c.to, main: c.main, gone: c.gone };
  api.commit();
  if (!db) {
    const made = normalizeDb(newItem('db', { ...linkDb(null, t, opts), title: titleFor(it, data.lists.find((l) => l.key === list)) }));
    fill(made, data);
    made.w = Math.max(made.w || 0, 640);
    addNear(board, [it], [made]);
    commit(`Added ${made.rows.length.toLocaleString()} ${made.rows.length === 1 ? 'row' : 'rows'}. Send the request again to update them.`, made);
    return;
  }
  if (!board.items.includes(db)) return;
  if (isFreshDb(db)) { const { title, ...parts } = linkDb(null, t, opts); Object.assign(db, parts); normalizeDb(db); } else linkDb(db, t, opts);
  const got = fill(db, data);
  commit(got ? `${dbName(db)}: ${fillText(got) || 'nothing new'}` : null, db);
}

/** A name for a new database: the request's, the list's, or the end of its address. */
function titleFor(it, list) {
  const own = String(it.title || '').trim();
  if (own) return own;
  const word = /^(data|items|results?|rows|records|list|entries|values|content|the whole answer|\d+)$/i;
  const end = list ? list.label.split(' › ').pop() : '';
  const path = fullUrl(it.url).split(/[?#]/)[0].split('/').slice(3).filter((s) => s && !/^(v?\d[\w.]*|api)$/i.test(s)).pop() || '';
  let s = end && !word.test(end) ? end : path;
  try { s = decodeURIComponent(s); } catch { /* as it is */ }
  s = s.replace(/\.\w{2,4}$/, '').replace(/[-_]+/g, ' ').trim();
  return (s.charAt(0).toUpperCase() + s.slice(1)).slice(0, 80);
}

// ---------- on the database ----------

/** "GET api.example.com/users" beside a database's title, with a button that sends it again. */
function linkChip(db) {
  if (!db.link) return null;
  const it = requestOf(db);
  const when = db.link.at ? `Updated ${ago(db.link.at)}` : 'Not filled yet';
  const chip = h('button', { class: 'db-frombtn', title: it ? when : 'The request is gone from this board', onclick: () => {
    const r = chip.getBoundingClientRect();
    const now = requestOf(db);
    openMenu({ x: r.right - 220, y: r.bottom + 5, flipY: r.top }, [
      { heading: now ? when : 'The request is gone from this board' },
      ...(now ? [
        { label: 'Send again', icon: 'refresh-cw', onClick: () => again(now) },
        { label: 'Change what it fills', icon: 'sliders-horizontal', onClick: () => openFill(now, db) },
        { label: 'Go to the request', icon: 'send', onClick: () => api.openBoard(api.board().id, { reveal: now.id }) },
      ] : []),
      { label: 'Stop filling from it', icon: 'unlink', onClick: () => { delete db.link; for (const row of db.rows) delete row.k; api.change(); emit('db:edited', { id: db.id }); } },
    ]);
  } }, icon(it ? 'send' : 'unlink', 13), h('span', { dir: 'auto' }, it ? requestName(it) : 'Request gone'));
  const st = it && live.get(it.id);
  return [chip, it ? iconBtn('refresh-cw', 'Send the request again', () => again(it), `db-ghost-btn rq-again${st && st.run ? ' busy' : ''}`) : null].filter(Boolean);
}

const agreed = new Set(); // what someone said yes to since the app started

/**
 * On a board others can write on, a refresh button could send anything: the
 * request itself is somewhere else. So the first one of each kind to each place
 * asks. False when it's not to be sent.
 */
async function maySend(it) {
  for (;;) {
    const id = api.openId();
    const s = sendable(it);
    if (!s.url || !othersWrite(id)) return true; // without an address nothing goes out
    const u = new URL(s.url);
    const key = `${id} ${s.method} ${u.origin}`;
    if (agreed.has(key)) return true;
    const yes = await askFirst('Send this request?', [
      h('b', {}, `${s.method} ${u.host}`), s.url.slice(0, 300),
      `Others can change this board, and with it what this button sends.${s.auth || s.headers.some((r) => r.secret) ? ' This request has a token of yours in it.' : ''}`,
    ], 'Send');
    if (!yes || api.openId() !== id) return false;
    agreed.add(key); // and look again: it may have been changed while the question was open
  }
}

/** Sends a request from somewhere else on the board, and says so when it fails. */
export async function again(it) {
  if (!(await maySend(it))) return;
  const spin = (on) => document.querySelectorAll('.rq-again').forEach((b) => b.classList.toggle('busy', on));
  spin(true);
  const r = await sendRequest(it);
  spin(false);
  if (!r) return;
  if (!r.ok) toast(r.error, 6000);
  else if (r.status < 200 || r.status > 299) toast(`${requestName(it)} answered ${r.status}${r.statusText ? ` ${r.statusText}` : ''}. Nothing was changed.`, 6000);
  else if (!answerData(it)) toast('The answer has no rows to use. Nothing was changed.', 5000);
}

export function setup() {
  dbHooks.link = linkChip;
  registerItemActions((items, { board } = {}) => {
    const b = board || api.board();
    if (items.length !== 1 || !b) return [];
    const [it] = items;
    if (it.type === 'request' && answerData(it)) return [{ label: 'Fill a database', icon: 'database', onClick: () => openFill(it) }];
    if (it.type !== 'db') return [];
    const from = b.items.filter((x) => x.type === 'request' && x.url);
    if (!from.length) return [];
    return [{ label: 'Fill from a request', icon: 'send', ...(from.length === 1 ? { onClick: () => openFill(from[0], it) } : { children: () => from.slice(0, 20).map((x) => ({ label: requestName(x), icon: 'send', onClick: () => openFill(x, it) })) }) }];
  });
}
