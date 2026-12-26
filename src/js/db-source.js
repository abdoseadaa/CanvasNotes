// Where a database view gets its rows, and where edits go.
//
//   ownSource(it, c)    a database on this board: the item itself
//   listSource(it, c)   a live list: rows from databases on every board, joined
//                       by name. Edits are written back to the board they're on.
//
// Both have: it, own, fields, rows, ready, row(id), can(row, field),
//   set(row, field, value)   change a value
//   type(row, field, value)  the same while typing: saved, but not redrawn
//   note(row, { text, html }), add(values, { after, to }), remove(row),
//   option(field, name)      a new option for a status or tags field
//   changed()                call after changing fields, options or views
//   onChange(fn), destroy()
// Rows can be replaced at any time, so keep ids, not rows.

import { api, emit, on } from './api.js';
import { toast } from './ui.js';
import { flush } from './store.js';
import { editBoard } from './other-board.js';
import { isForeign } from './shared-boards.js';
import {
  dbKey, fieldIn, isEmpty, mergeDbs, newOption, newRow, normalizeDb, valueIn, MAX_OPTIONS, MAX_ROWS,
} from './db-model.js';

const put = (row, field, v) => { if (isEmpty(field, v)) delete row.v[field.id]; else row.v[field.id] = v; };
const putNote = (row, n) => { if (n && (String(n.text || '').trim() || n.html)) row.note = { text: n.text, ...(n.html ? { html: n.html } : {}) }; else delete row.note; };

function listeners() {
  const fns = new Set();
  return { onChange: (fn) => { fns.add(fn); return () => fns.delete(fn); }, tell: () => fns.forEach((fn) => fn()), clear: () => fns.clear() };
}

// ---------- a database on this board ----------

export function ownSource(it, c) {
  const subs = listeners();
  const done = () => { c.change(); subs.tell(); };
  const src = {
    it, own: true, ready: true,
    get fields() { return it.fields; },
    get rows() { return it.rows; },
    row: (id) => it.rows.find((r) => r.id === id) || null,
    can: () => true,
    set(row, field, v) { put(row, field, v); done(); },
    type(row, field, v) { put(row, field, v); c.change(); },
    note(row, n) { putNote(row, n); c.change(); },
    async add(v = {}, { after = null, before = null } = {}) {
      if (it.rows.length >= MAX_ROWS) { toast(`A database holds up to ${MAX_ROWS.toLocaleString()} rows.`); return null; }
      const row = newRow({ ...v });
      const at = after || before ? it.rows.findIndex((r) => r.id === (after || before)) : -1;
      if (at < 0) it.rows.push(row); else it.rows.splice(after ? at + 1 : at, 0, row);
      done();
      return row.id;
    },
    remove(row) { it.rows = it.rows.filter((r) => r.id !== row.id); done(); },
    /** Puts a row before another one, or last. */
    move(id, beforeId) {
      const row = src.row(id);
      if (!row || id === beforeId) return;
      it.rows = it.rows.filter((r) => r !== row);
      const at = beforeId ? it.rows.findIndex((r) => r.id === beforeId) : -1;
      it.rows.splice(at < 0 ? it.rows.length : at, 0, row);
      done();
    },
    option(field, name) {
      if (field.options.length >= MAX_OPTIONS) { toast(`A field holds up to ${MAX_OPTIONS} options.`); return null; }
      const o = newOption(name, field.options.length);
      field.options.push(o);
      return o;
    },
    changed: done,
    onChange: subs.onChange,
  };
  const off = on('db:edited', ({ id }) => { if (id === it.id) subs.tell(); });
  src.destroy = () => { off(); subs.clear(); };
  return src;
}

// ---------- databases on all boards ----------

let others = null; // [{ boardId, board, db }] from other boards, as last read
let loading = null;
let writes = 0; // edits on their way to disk: what's read in the meantime would be old
let again = false;
const lists = new Set(); // live lists on screen

async function load() {
  if (writes) { again = true; return; }
  if (loading) { again = true; return; }
  loading = (async () => {
    await flush();
    const got = await window.cn.invoke('x:db:all', { except: api.openId() });
    if (writes) { again = true; return; }
    // One that can't be read is left out, so it can't empty the lists.
    others = got.flatMap((x) => { try { return [{ ...x, db: normalizeDb({ type: 'db', ...x.db }) }]; } catch (err) { console.warn(`A database on ${x.boardId} can't be read`, err); return []; } });
  })().catch((err) => { console.error(err); if (!others) others = []; });
  await loading;
  loading = null;
  lists.forEach((fn) => fn());
  if (again && !writes) { again = false; load(); }
}

let timer = null;
const loadSoon = () => { if (!lists.size) { others = null; return; } clearTimeout(timer); timer = setTimeout(load, 150); };
window.cn.on('x:db:changed', loadSoon);

/** Databases on the open board, live. */
function here() {
  const b = api.board();
  if (!b) return [];
  return b.items.filter((i) => i.type === 'db').flatMap((db) => {
    try {
      if (!Array.isArray(db.views) || !Array.isArray(db.rows) || !Array.isArray(db.fields) || typeof db.title !== 'string') normalizeDb(db);
      return [{ boardId: b.id, board: b.title, db }];
    } catch (err) { console.warn(`Database ${db.id} can't be read`, err); return []; }
  });
}

/**
 * Databases on someone else's board count only on that board: their rows aren't
 * this person's, and a row added to a list must not end up with them.
 */
const everywhere = () => { const id = api.openId(); return [...here(), ...(others || []).filter((x) => x.boardId !== id && !isForeign(x.boardId))]; };

/** mergeDbs, without the databases that can't be joined. */
function merge(list, keep) {
  try { return mergeDbs(list, keep); } catch (err) { console.warn('A database can\'t be joined', err); }
  return mergeDbs(list.filter((x) => { try { mergeDbs([x], keep); return true; } catch { return false; } }), keep);
}

/** Database names with how many there are: [{ key, name, count, boards }]. */
export async function databaseNames() {
  if (!others) await load();
  const by = new Map();
  for (const { db, board } of everywhere()) {
    const key = dbKey(db.title);
    const e = by.get(key) || { key, name: db.title.trim() || 'Untitled database', count: 0, boards: [] };
    e.count++;
    if (!e.boards.includes(board || 'Untitled')) e.boards.push(board || 'Untitled');
    by.set(key, e);
  }
  return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const pick = (it, list) => (it.all ? list : list.filter((x) => it.from.includes(dbKey(x.db.title))));

/** The joined rows of a live list, once: for exports and charts. */
export async function resolveList(it) {
  if (it.snap) return it.snap;
  if (!others) await load();
  return merge(pick(normalizeDb(it), everywhere()));
}

export function listSource(it, c) {
  const subs = listeners();
  const keep = new Set(); // rows made here that are still empty
  let data = it.snap || mergeDbs([]);
  const build = () => { if (!it.snap) data = merge(pick(it, everywhere()), keep); };
  const redo = () => { build(); subs.tell(); };

  /** Runs fn(db) on the database a row is in. fn returns false when there's nothing to change. */
  async function edit({ boardId, dbId }, fn) {
    const on = (db) => fn(db);
    const open = api.board();
    if (open && open.id === boardId) {
      const db = open.items.find((i) => i.id === dbId);
      if (!db || on(db) === false) { redo(); return false; }
      c.change();
      emit('db:edited', { id: dbId });
      redo();
      return true;
    }
    // Show it at once, then write it.
    const seen = (others || []).find((x) => x.boardId === boardId && x.db.id === dbId);
    if (seen) { on(seen.db); redo(); }
    writes++;
    let ok = false;
    try {
      ok = !!(await editBoard(boardId, (b) => {
        const db = b.items.find((i) => i && i.id === dbId && i.type === 'db');
        return db ? on(normalizeDb(db)) : false;
      }));
    } catch (err) { console.error(err); }
    writes--;
    if (!ok) toast('That couldn\'t be saved. The board may be locked or gone.');
    if (!ok || again) { again = false; load(); }
    return ok;
  }

  const rowIn = (db, row) => db.rows.find((r) => r.id === row.src.rowId);
  const elsewhere = (row) => row.src.boardId !== api.openId();

  const src = {
    it, own: false,
    get ready() { return !!it.snap || !!others; },
    get fields() { return data.fields; },
    get rows() { return data.rows; },
    row: (id) => data.rows.find((r) => r.id === id) || null,
    /** A row can only have the fields its own database has. */
    can(row, field) {
      if (field.readOnly || it.snap) return false;
      const e = everywhere().find((x) => x.boardId === row.src.boardId && x.db.id === row.src.dbId);
      return !!e && !!fieldIn(e.db, field);
    },
    async set(row, field, v) {
      let old;
      const write = (value, keepOld) => (db) => {
        const r = rowIn(db, row);
        const own = fieldIn(db, field);
        if (!r || !own) return false;
        if (keepOld) old = r.v[own.id];
        put(r, own, value === undefined ? old : valueIn(own, field, value));
        return true;
      };
      const away = elsewhere(row);
      // The first call sees the old value; the second one, for the file, writes the same again.
      let first = true;
      const ok = await edit(row.src, (db) => { const res = write(v, first)(db); first = false; return res; });
      if (ok && away) {
        toast(`Changed on “${row.src.board}”`, 4200, { label: 'Undo', onClick: () => edit(row.src, (db) => {
          const r = rowIn(db, row);
          const own = fieldIn(db, field);
          if (!r || !own) return false;
          put(r, own, old);
          return true;
        }) });
      }
    },
    type() {}, // saved when the cell is left: every key would write a file
    note(row, n) {
      clearTimeout(src.noteTimer);
      const write = () => { src.noteNow = null; edit(row.src, (db) => { const r = rowIn(db, row); if (!r) return false; putNote(r, n); return true; }); };
      src.noteNow = write;
      src.noteTimer = setTimeout(write, elsewhere(row) ? 700 : 0);
    },
    /** `to` says which database: one of targets(). */
    async add(v = {}, { to } = {}) {
      const target = to || src.targets()[0];
      if (!target) return null;
      const row = newRow();
      const id = `${target.boardId}/${target.db.id}/${row.id}`;
      keep.add(id);
      const ok = await edit({ boardId: target.boardId, dbId: target.db.id }, (db) => {
        if (db.rows.some((r) => r.id === row.id)) return true;
        const mine = { ...row, v: {} };
        for (const [fid, x] of Object.entries(v)) {
          const field = data.fields.find((f) => f.id === fid);
          const own = field && fieldIn(db, field);
          if (own) put(mine, own, valueIn(own, field, x));
        }
        db.rows.push(mine);
        return true;
      });
      return ok ? id : null;
    },
    /** Databases a new row could go into. */
    targets: () => (it.snap ? [] : pick(it, everywhere())),
    async remove(row) {
      let gone = null;
      let at = 0;
      const ok = await edit(row.src, (db) => {
        const i = db.rows.findIndex((r) => r.id === row.src.rowId);
        if (i < 0) return false;
        gone = db.rows[i];
        at = i;
        db.rows.splice(i, 1);
        return true;
      });
      if (ok) toast(`Deleted from “${row.src.board}”`, 6000, { label: 'Undo', onClick: () => edit(row.src, (db) => {
        if (rowIn(db, row)) return false;
        db.rows.splice(at, 0, JSON.parse(JSON.stringify(gone)));
        return true;
      }) });
    },
    /** Only in the joined list for now: valueIn() makes it in the database when it's used. */
    option(field, name) {
      const o = { ...newOption(name, field.options.length), id: dbKey(name) };
      field.options.push(o);
      return o;
    },
    changed() { build(); c.change(); subs.tell(); },
    onChange: subs.onChange,
    reload: load,
  };
  build();
  const offs = [];
  if (!it.snap) {
    lists.add(redo);
    let t = null;
    offs.push(() => lists.delete(redo), on('board:changed', () => { clearTimeout(t); t = setTimeout(redo, 200); }), () => clearTimeout(t));
    load();
  }
  src.destroy = () => { if (src.noteNow) src.noteNow(); offs.forEach((fn) => fn()); subs.clear(); };
  return src;
}
