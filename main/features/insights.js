'use strict';

// Looks across all boards for the page's Insights features: picks two old
// notes to collide, finds duplicate notes and pairs that might conflict, and
// knows what changed in a week for the recap. Nothing here calls AI; the page
// decides what to send, after showing it.
//
// Everything is read from the board files, never from the open board (the page
// saves first). A locked board has no items on disk, so it stays out of every
// list here, unlocked in the app or not.
//
// Boards only store when they were last edited. To know which notes changed
// when, this keeps an index in userData\insights\index.json with, per note, a
// short hash of its content and the days that hash changed. It holds no note
// text. `since` is the day tracking began: older changes are not known.
//
// Channels:
//   x:insights:boards                        -> [{ id, title }] (boards that can be used)
//   x:insights:pair ({ keep, exclude })      -> { a, b, notes, boards } or { reason }
//   x:insights:duplicates ({ locale, dismissed, check })
//                                            -> { exact, near, candidates, notes, boards, more, alive }
//   x:insights:changes ({ from, to })        -> { notes, open, boards, unknown, since, partial }
// Each answers { ok: true, ... } or { ok: false, error }.

const { app, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { prepare, findDuplicates, conflictCandidates, tokensOf } = require('../insights/similar');

const fsp = fs.promises;
const DAY = 86400000;
const KEEP_DAYS = 200; // how far back changes are kept
const KEEP_GONE = 40; // days to remember a deleted board or note, in case it is restored
const COMPARE = ['text', 'sticky', 'checklist', 'table', 'shape', 'code', 'link'];
const COLLIDE = ['text', 'sticky', 'checklist', 'table', 'shape'];
const URL_RE = /\b(?:https?:\/\/|www\.)\S+/gi;

const pad = (n) => String(n).padStart(2, '0');
/** Local calendar day, YYYY-MM-DD. */
const dayOf = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const own = (o, k) => (Object.hasOwn(o, k) ? o[k] : undefined);

exports.register = (ctx) => {
  const dir = path.join(app.getPath('userData'), 'insights');
  const FILE = path.join(dir, 'index.json');

  // ---------- reading boards ----------

  let itemText = (it) => String((it && (it.text || it.title)) || '');
  // The page's own itemText(), so every item type reads the way the app shows it.
  const textReady = import(pathToFileURL(path.join(ctx.paths.SRC, 'js', 'model.js')).href)
    .then((m) => { if (typeof m.itemText === 'function') itemText = m.itemText; })
    .catch((err) => console.error('insights: item text', err));

  const cache = new Map(); // id -> { mtime, size, rec }

  function noteOf(it, heading) {
    let text = '';
    try { text = String(itemText(it) || '').slice(0, 20000); } catch { /* an item this version can't read */ }
    const rows = it.type === 'checklist' && Array.isArray(it.rows)
      ? it.rows.filter((r) => r && r.id).map((r) => ({ id: String(r.id), text: String(r.text || '').slice(0, 1000), done: !!r.done })) : null;
    // Content only: moving, resizing or coloring a card is not a change.
    const sig = [it.type, it.style || '', text, rows ? rows.map((r) => +r.done).join('') : '', it.file || '', Array.isArray(it.strokes) ? it.strokes.length : ''];
    return {
      id: it.id, type: it.type, style: it.style || '', text, rows, heading,
      hash: crypto.createHash('sha1').update(JSON.stringify(sig)).digest('base64url').slice(0, 10),
    };
  }

  /** A board as { id, title, createdAt, updatedAt, recap, notes }, or null when it can't be used (locked). */
  function recOf(b) {
    if (!b || !ctx.validId(b.id) || b.locked || !Array.isArray(b.items)) return null;
    const notes = [];
    let heading = '';
    for (const it of b.items) {
      if (!it || typeof it.id !== 'string' || typeof it.type !== 'string' || ['arrow', 'divider'].includes(it.type)) continue;
      const n = noteOf(it, heading);
      if (it.type === 'text' && (it.style === 'h1' || it.style === 'h2')) { heading = n.text.slice(0, 120); n.heading = ''; }
      if (it.type === 'text' && !n.text.trim()) continue;
      notes.push(n);
    }
    return {
      id: b.id, title: String(b.title || 'Untitled').slice(0, 200), createdAt: +b.createdAt || 0, updatedAt: +b.updatedAt || 0,
      recap: !!(b.extra && b.extra.recap), notes,
    };
  }

  async function readAll() {
    await textReady;
    const names = await fsp.readdir(ctx.paths.BOARDS).catch(() => []);
    const ids = names.filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5)).filter(ctx.validId);
    const present = new Set(ids);
    for (const id of cache.keys()) if (!present.has(id)) cache.delete(id);
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(12, ids.length) }, async () => {
      while (i < ids.length) {
        const id = ids[i++];
        const file = path.join(ctx.paths.BOARDS, `${id}.json`);
        try {
          const st = await fsp.stat(file);
          const c = cache.get(id);
          if (c && c.mtime === st.mtimeMs && c.size === st.size) continue;
          const b = await ctx.readJson(file);
          if (!b) { if (!c) continue; cache.delete(id); continue; }
          cache.set(id, { mtime: st.mtimeMs, size: st.size, locked: !!b.locked, rec: recOf(b) });
        } catch { cache.delete(id); }
      }
    }));
    return [...cache.values()].map((c) => c.rec).filter(Boolean);
  }

  // ---------- the change index ----------
  // { v, lib, since, scanned, boards: { id: { base, c, u, gone?, items: { id: { h, n, d, r?, gone? } } } } }
  //   n     day the note first appeared, or 0 if it was there when tracking began
  //   d     days its content changed later
  //   r     finished checklist rows: { rowId: day, or 0 when unknown }
  //   base  the board was there when tracking began; c and u are its created and
  //         edited times from then

  let index = null;
  let scanning = Promise.resolve();

  async function loadIndex() {
    if (index) return;
    await fsp.mkdir(dir, { recursive: true });
    const saved = await ctx.readJson(FILE);
    index = saved && saved.v === 1 && saved.lib === ctx.paths.LIB && saved.boards && typeof saved.boards === 'object'
      ? saved : { v: 1, lib: ctx.paths.LIB, since: Date.now(), scanned: 0, boards: {} };
  }

  function updateBoard(rec, now) {
    let changed = false;
    const day = dayOf(Math.min(now, rec.updatedAt || now));
    let e = own(index.boards, rec.id);
    if (!e) {
      // Made since the last look: its notes are new. Otherwise it was already
      // there (first run, or a board that was locked until now).
      const fresh = index.scanned > 0 && rec.createdAt >= index.scanned - 60000;
      e = index.boards[rec.id] = { base: !fresh, c: rec.createdAt, u: rec.updatedAt, items: {} };
      for (const n of rec.notes) {
        const it = e.items[n.id] = { h: n.hash, n: fresh ? day : 0, d: [] };
        for (const r of n.rows || []) if (r.done) (it.r = it.r || {})[r.id] = fresh ? day : 0;
      }
      return true;
    }
    if (e.gone) { delete e.gone; changed = true; }
    const seen = new Set();
    for (const n of rec.notes) {
      seen.add(n.id);
      let it = own(e.items, n.id);
      if (!it) {
        it = e.items[n.id] = { h: n.hash, n: day, d: [] };
        for (const r of n.rows || []) if (r.done) (it.r = it.r || {})[r.id] = day;
        changed = true;
        continue;
      }
      if (it.gone) { delete it.gone; changed = true; }
      if (it.h === n.hash) continue;
      changed = true;
      it.h = n.hash;
      if (it.d[it.d.length - 1] !== day) it.d.push(day);
      if (n.rows) {
        const before = it.r || {};
        const r = {};
        for (const row of n.rows) if (row.done) r[row.id] = own(before, row.id) ?? day;
        if (Object.keys(r).length) it.r = r; else delete it.r;
      }
    }
    for (const [id, it] of Object.entries(e.items)) if (!seen.has(id) && !it.gone) { it.gone = now; changed = true; }
    return changed;
  }

  function prune(now) {
    const oldest = dayOf(now - KEEP_DAYS * DAY);
    for (const [id, e] of Object.entries(index.boards)) {
      if (e.gone && now - e.gone > KEEP_GONE * DAY) { delete index.boards[id]; continue; }
      for (const [k, it] of Object.entries(e.items)) {
        if (it.gone && now - it.gone > KEEP_GONE * DAY) delete e.items[k];
        else if (it.d.length && it.d[0] < oldest) it.d = it.d.filter((d) => d >= oldest);
      }
    }
  }

  /** Reads the boards that changed and notes what is new. Resolves with all usable boards. */
  function scan() {
    const run = scanning.catch(() => {}).then(async () => {
      await loadIndex();
      const recs = await readAll();
      const now = Date.now();
      let changed = !index.scanned;
      for (const rec of recs) if (updateBoard(rec, now)) changed = true;
      for (const [id, e] of Object.entries(index.boards)) {
        const c = cache.get(id);
        // Locked boards leave no trace, not even hashes.
        if (c && c.locked) { delete index.boards[id]; changed = true; } else if (!c && !e.gone) { e.gone = now; changed = true; }
      }
      index.scanned = now;
      if (changed) {
        prune(now);
        await ctx.writeAtomic(FILE, JSON.stringify(index));
      }
      return recs;
    });
    scanning = run;
    return run;
  }

  let timer = null;
  const scanSoon = (ms) => { clearTimeout(timer); timer = setTimeout(() => scan().catch((err) => console.error('insights', err)), ms); };
  scanSoon(5000);
  try {
    fs.watch(ctx.paths.BOARDS, { persistent: false }, (_e, name) => { if (!name || String(name).endsWith('.json')) scanSoon(20000); })
      .on('error', () => {});
  } catch { /* the scan at the next start finds the changes, dated by each board's last edit */ }

  // ---------- colliding two notes ----------

  /** When a note last changed, as far as is known. */
  function changedAt(rec, n) {
    const e = own(index.boards, rec.id);
    const it = e && own(e.items, n.id);
    const day = it && (it.d[it.d.length - 1] || it.n);
    if (day) return Date.parse(`${day}T12:00:00`);
    return (e && e.base && e.u) || rec.updatedAt || rec.createdAt || Date.now();
  }

  function weighted(list, weight) {
    const w = list.map(weight);
    let x = Math.random() * w.reduce((a, b) => a + b, 0);
    for (let i = 0; i < list.length; i++) { x -= w[i]; if (x <= 0) return list[i]; }
    return list[list.length - 1];
  }

  const forPage = (rec, n, max = 1200) => ({
    id: n.id, type: n.type, style: n.style, heading: n.heading === rec.title ? '' : n.heading, board: rec.id, boardTitle: rec.title, hash: n.hash,
    text: n.text.slice(0, max), cut: n.text.length > max, changedAt: changedAt(rec, n),
  });

  async function pair({ keep, exclude } = {}) {
    const recs = (await scan()).filter((r) => !r.recap);
    const skip = new Set(Array.isArray(exclude) ? exclude.filter((x) => typeof x === 'string').slice(-400) : []);
    const usable = (n) => {
      if (!COLLIDE.includes(n.type) || n.style === 'h1' || n.style === 'h2') return false;
      const words = n.text.replace(URL_RE, ' ').trim(); // a link alone is not an idea
      return words.length >= 25 && tokensOf(words).length >= 5;
    };
    let pool = recs.map((rec) => ({ rec, notes: rec.notes.filter(usable) })).filter((p) => p.notes.length);
    const total = pool.reduce((s, p) => s + p.notes.length, 0);
    if (pool.length < 2) return { reason: pool.length ? 'one-board' : 'no-notes' };
    const now = Date.now();
    const age = (p, n) => 1 + Math.max(0, now - changedAt(p.rec, n)) / DAY;
    const pick = (list) => {
      const unseen = list.map((p) => ({ ...p, notes: p.notes.filter((n) => !skip.has(n.id)) })).filter((p) => p.notes.length);
      // Everything was shown already: start over.
      const from = unseen.length ? unseen : list;
      const p = weighted(from, (x) => Math.max(...x.notes.map((n) => age(x, n))));
      const n = weighted(p.notes, (x) => age(p, x) * (x.text.length > 60 ? 1.5 : 1));
      return { board: p.rec.id, note: forPage(p.rec, n) };
    };
    let a = null;
    if (keep && typeof keep === 'object') {
      const p = pool.find((x) => x.rec.id === keep.board);
      const n = p && p.notes.find((x) => x.id === keep.id);
      if (n) a = { board: p.rec.id, note: forPage(p.rec, n) };
    }
    a = a || pick(pool);
    pool = pool.filter((p) => p.rec.id !== a.board);
    return { a: a.note, b: pick(pool).note, notes: total, boards: pool.length + 1 };
  }

  // ---------- duplicates ----------

  async function duplicates({ locale, dismissed, check } = {}) {
    const recs = (await scan()).filter((r) => !r.recap);
    const notes = [];
    // Which of the page's earlier notes (id~hash) are still there, unchanged.
    const ask = new Set(Array.isArray(check) ? check : []);
    const alive = ask.size ? recs.flatMap((r) => r.notes.map((n) => `${n.id}~${n.hash}`)).filter((k) => ask.has(k)) : [];
    for (const rec of recs) {
      for (const n of rec.notes) {
        if (COMPARE.includes(n.type)) notes.push({ rec, n, id: n.id, text: n.text, style: n.style, heading: n.heading, board: rec.id, context: `${rec.title} ${n.heading}` });
      }
    }
    const gone = new Set(Array.isArray(dismissed) ? dismissed.filter((x) => typeof x === 'string') : []);
    const prepared = prepare(notes);
    const found = await findDuplicates(prepared);
    const page = (x) => forPage(x.rec, x.n, 800);
    const candidates = await conflictCandidates(prepared, {
      locale: /^[\w-]{2,20}$/.test(locale) ? locale : 'en',
      skip: (a, b) => gone.has(`c:${[`${a.id}~${a.n.hash}`, `${b.id}~${b.n.hash}`].sort().join('|')}`),
    });
    return {
      exact: found.exact.map((l) => l.map(page)),
      near: found.near.map((x) => ({ a: page(x.a), b: page(x.b), score: Math.round(x.score * 100) / 100 })),
      more: found.more,
      candidates: candidates.map((c) => ({ a: page(c.a), b: page(c.b) })),
      notes: prepared.length, boards: recs.length, alive,
    };
  }

  // ---------- what changed ----------

  async function changes({ from, to } = {}) {
    if (!isDay(from) || !isDay(to) || from > to) throw new Error('Choose a start date before the end date.');
    const recs = (await scan()).filter((r) => !r.recap);
    const within = (d) => !!d && d >= from && d <= to;
    const notes = [];
    const open = [];
    const unknown = [];
    const boards = [];
    for (const rec of recs) {
      const e = own(index.boards, rec.id);
      if (!e) continue;
      // Made and last edited inside the range, before tracking began: all of it is from then.
      const allNew = e.base && within(dayOf(e.c)) && within(dayOf(e.u));
      let hits = 0;
      const tasks = [];
      for (const n of rec.notes) {
        const it = own(e.items, n.id);
        if (!it) continue;
        const isNew = within(it.n) || (!it.n && allNew);
        const edited = !isNew && it.d.some(within);
        const rows = n.rows || [];
        const done = rows.filter((r) => { const d = it.r && own(it.r, r.id); return r.done && r.text.trim() && (within(d) || (d === 0 && isNew)); }).map((r) => r.text);
        for (const r of rows) if (!r.done && r.text.trim()) tasks.push({ board: rec.id, id: n.id, text: r.text, fresh: isNew || edited });
        if (!isNew && !edited) continue;
        hits++;
        notes.push({ ...forPage(rec, n, 2000), change: isNew ? 'new' : 'edited', done, open: rows.filter((r) => !r.done && r.text.trim()).map((r) => r.text) });
      }
      if (hits) { boards.push({ id: rec.id, title: rec.title, notes: hits, isNew: within(dayOf(rec.createdAt)) }); open.push(...tasks); }
      if (e.base && !allNew && within(dayOf(e.u))) unknown.push({ id: rec.id, title: rec.title });
    }
    boards.sort((a, b) => b.notes - a.notes);
    return { notes, open, boards, unknown, since: dayOf(index.since), partial: from <= dayOf(index.since) };
  }

  // ---------- IPC ----------

  const handle = (name, fn) => ipcMain.handle(`x:insights:${name}`, async (_e, req) => {
    try { return { ok: true, ...(await fn(req && typeof req === 'object' ? req : {})) }; } catch (err) {
      console.error('insights', err);
      return { ok: false, error: String((err && err.message) || err) };
    }
  });
  handle('boards', async () => ({ boards: (await readAll()).map((r) => ({ id: r.id, title: r.title })) }));
  handle('pair', pair);
  handle('duplicates', duplicates);
  handle('changes', changes);
};
