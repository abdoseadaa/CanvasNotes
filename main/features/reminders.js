'use strict';

// Windows notifications for due dates, and the list of dated tasks on all
// boards (Upcoming and the calendar's "All boards" use it too).
//
// Only dated tasks are kept in memory. A board file is read again when the
// file watcher reports it or its size or time changed, never on a timer. One
// timer wakes at the next due time, or every minute at most so clock changes
// and sleep can't make it late.
//
// What was sent is remembered in userData\reminders.json, as task + date, so a
// reminder shows once however often the app restarts. Nothing is written to boards.
//
// Boards of someone else give no notifications. Their tasks are only listed.
//
// Channels:
//   x:reminders:list ()               -> [{ boardId, itemId, rowId, key, kind, text, due, repeat, done, status, list }]
//   x:reminders:config ({ on, time }) -> true
//   x:reminders:ready ()              -> what a clicked notification wants open, or null
// Events: x:reminders:changed, x:reminders:open ({ boardId, itemId, rowId } | { upcoming: true })

const path = require('path');
const fs = require('fs');
const { app, ipcMain, Notification, powerMonitor } = require('electron');
const { readForeign } = require('../lib/shared-boards');

const fsp = fs.promises;
const MINUTE = 60e3;
const DAY = 864e5;
const TESTING = !!process.env.CANVASNOTES_USERDATA;

function register(ctx) {
  const { LIB, BOARDS, SRC } = ctx.paths;
  const SENT = path.join(app.getPath('userData'), 'reminders.json');
  const index = new Map(); // board id -> { mtime, size, title, tasks }
  const dirty = new Set();
  const live = new Set(); // notifications on screen; dropping them would lose their click
  let core = null; // src/js/due-core.js
  let sent = {}; // "board:task:due" -> when
  let config = { on: true, time: '09:00' };
  let started = false;
  let timer = null;
  let debounce = null;
  let chain = Promise.resolve();
  let pageReady = false;
  let toOpen = null;
  let foreign = new Map(); // board id -> true when it's someone else's, from the library

  // One thing at a time, so a scan and a check never see half of each other's work.
  const queue = (fn) => { const p = chain.then(fn); chain = p.catch((err) => console.error('Reminders', err)); return p; };
  const keyOf = (boardId, t) => `${boardId}:${t.key}:${t.due}`;
  // A board that isn't in the library yet has just arrived: what it is comes with the next save of the library.
  const mine = (boardId) => foreign.get(boardId) === false;
  const readShared = async () => { foreign = (await readForeign(ctx)) || foreign; };

  // ---------- index ----------

  function readTasks(b, rec) {
    rec.title = (typeof b.title === 'string' && b.title ? b.title : 'Untitled').slice(0, 200);
    rec.tasks = core.boardTasks(b).filter((t) => t.due).map(({ o, it, ...t }) => ({ ...t, text: t.text.slice(0, 500), list: t.list.slice(0, 200) }));
    // Rows carried over to a newer daily note (daily.js): the old ones are out of date.
    for (const it of Array.isArray(b.items) ? b.items : []) for (const r of (it && it.type === 'checklist' && Array.isArray(it.rows) ? it.rows : [])) if (r && typeof r.from === 'string') rec.replaced.push(r.from);
  }

  async function readBoard(id) {
    const file = path.join(BOARDS, `${id}.json`);
    const old = index.get(id);
    let st;
    let raw;
    try { st = await fsp.stat(file); raw = await fsp.readFile(file, 'utf8'); } catch { index.delete(id); return; }
    const rec = { mtime: st.mtimeMs, size: st.size, title: 'Untitled', tasks: [], replaced: [] };
    if (raw.includes('"due"') || raw.includes('"from":"')) {
      let b = null;
      // Half-written or damaged: keep what we had until the file changes again.
      try { b = JSON.parse(raw); } catch { if (old) index.set(id, { ...old, mtime: 0 }); return; }
      // One board that isn't put together right must not stop the reminders of the others.
      try { if (b && !b.locked) readTasks(b, rec); } catch (err) { console.error(`Reminders: board ${id}`, err); rec.tasks = []; }
    }
    index.set(id, rec);
    // A date set in the past while the app runs isn't a missed reminder.
    if (started) {
      const known = new Set((old ? old.tasks : []).map((t) => keyOf(id, t)));
      for (const t of rec.tasks) {
        const k = keyOf(id, t);
        if (!known.has(k) && !sent[k] && core.dueTime(t.due, config.time) < Date.now() - MINUTE) markSent(k);
      }
    }
  }

  /** Reads boards that are new or changed. Costs one stat per board when nothing is. */
  async function refreshAll() {
    await readShared();
    const names = await fsp.readdir(BOARDS).catch(() => []);
    const ids = names.filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5)).filter(ctx.validId);
    const present = new Set(ids);
    let changed = false;
    for (const id of [...index.keys()]) if (!present.has(id)) { index.delete(id); changed = true; }
    for (const id of ids) {
      const st = await fsp.stat(path.join(BOARDS, `${id}.json`)).catch(() => null);
      const rec = index.get(id);
      if (st && rec && rec.mtime === st.mtimeMs && rec.size === st.size) continue;
      await readBoard(id);
      changed = true;
    }
    dirty.clear();
    return changed;
  }

  async function refreshDirty() {
    const ids = [...dirty];
    dirty.clear();
    for (const id of ids) await readBoard(id);
    return ids.length > 0;
  }

  function watch() {
    try {
      const w = fs.watch(BOARDS, { persistent: false }, (_ev, name) => {
        const id = String(name || '').replace(/\.json$/, '');
        if (!String(name || '').endsWith('.json') || !ctx.validId(id)) return;
        dirty.add(id);
        clearTimeout(debounce);
        debounce = setTimeout(() => queue(async () => {
          if (await refreshDirty()) { arm(); saveSent(); ctx.send('x:reminders:changed'); }
        }), 300);
      });
      w.on('error', () => {});
    } catch { /* the full pass every half hour still finds changes */ }
  }

  // ---------- what was sent ----------

  let sentChanged = false;
  function markSent(k) { sent[k] = Date.now(); sentChanged = true; }

  async function saveSent() {
    if (!sentChanged) return;
    sentChanged = false;
    await ctx.writeAtomic(SENT, JSON.stringify({ sent }));
  }

  /** Forgets old entries, except for tasks that still have that date. */
  function prune() {
    const current = new Set();
    for (const [id, rec] of index) for (const t of rec.tasks) current.add(keyOf(id, t));
    for (const [k, at] of Object.entries(sent)) if (!current.has(k) && Date.now() - at > 60 * DAY) { delete sent[k]; sentChanged = true; }
  }

  /** Every dated task as [boardId, record, task], without rows that were carried over. */
  function* current() {
    // Someone else's board can only say so about its own rows.
    const old = new Set([...index].flatMap(([id, rec]) => (foreign.get(id) ? [] : rec.replaced)));
    for (const [id, rec] of index) {
      const gone = foreign.get(id) ? new Set(rec.replaced) : old;
      for (const t of rec.tasks) if (!gone.has(t.key)) yield [id, rec, t];
    }
  }

  // ---------- notifying ----------

  function dueNow() {
    const now = Date.now();
    const out = [];
    for (const [boardId, rec, t] of current()) {
      if (!t.done && mine(boardId) && !sent[keyOf(boardId, t)] && core.dueTime(t.due, config.time) <= now) out.push({ ...t, boardId, title: rec.title });
    }
    return out.sort((a, b) => core.dueTime(a.due, config.time) - core.dueTime(b.due, config.time));
  }

  /** Sleeps until the next due time, a minute at most. */
  function arm() {
    clearTimeout(timer);
    if (!started) return;
    let next = Infinity;
    for (const [boardId, , t] of current()) if (!t.done && mine(boardId) && !sent[keyOf(boardId, t)]) next = Math.min(next, core.dueTime(t.due, config.time));
    timer = setTimeout(() => queue(() => check(false)), Math.max(200, Math.min(MINUTE, next - Date.now())));
  }

  async function check(startup) {
    await readShared();
    let batch = dueNow();
    if (batch.length) {
      // Read those boards once more: the task may have been ticked or moved a moment ago.
      for (const id of new Set(batch.map((t) => t.boardId))) await readBoard(id);
      batch = dueNow();
    }
    if (batch.length) {
      // Remembered before it's shown, so a crash can't make it show twice.
      batch.forEach((t) => markSent(keyOf(t.boardId, t)));
      await saveSent();
      if (config.on) show(batch, startup);
      ctx.send('x:reminders:changed');
    }
    arm();
  }

  function show(batch, startup) {
    const one = (t) => notify(line(t), `${core.fmtDue(t.due)} · ${t.title}`, { boardId: t.boardId, itemId: t.itemId, rowId: t.rowId });
    const many = (list, title) => notify(title, `${list.slice(0, 3).map(line).join('\n')}${list.length > 3 ? `\nand ${list.length - 3} more` : ''}`, { upcoming: true });
    if (startup) {
      if (batch.length === 1) one(batch[0]);
      else many(batch, `${batch.length} reminders while CanvasNotes was closed`);
      return;
    }
    // Several at once (all-day ones, or after sleep) come as one notification.
    const allDay = batch.filter((t) => !core.parseDue(t.due).time);
    const timed = batch.filter((t) => core.parseDue(t.due).time);
    if (allDay.length === 1) one(allDay[0]); else if (allDay.length) many(allDay, `${allDay.length} things due today`);
    if (timed.length > 3) many(timed, `${timed.length} reminders`); else timed.forEach(one);
  }

  const line = (t) => { const s = t.text.trim().replace(/\s+/g, ' ') || 'Untitled'; return s.length > 100 ? `${s.slice(0, 99)}…` : s; };

  function notify(title, body, target) {
    if (TESTING) console.log(`[reminder] ${JSON.stringify({ title, body, target })}`);
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body, icon: path.join(SRC, 'icon.png') });
    live.add(n);
    if (live.size > 50) live.delete(live.values().next().value);
    n.on('click', () => { live.delete(n); open(target); });
    n.on('failed', (_e, err) => { live.delete(n); console.error('Notification failed', err); });
    if (TESTING) n.on('show', () => console.log('[reminder] shown'));
    n.show();
  }

  function open(target) {
    toOpen = target;
    ctx.showWindow();
    if (pageReady) { ctx.send('x:reminders:open', target); toOpen = null; }
  }

  // ---------- page ----------

  const cleanConfig = (c) => ({
    on: !(c && c.on === false),
    time: c && /^([01]\d|2[0-3]):[0-5]\d$/.test(c.time) ? c.time : '09:00',
  });

  ipcMain.handle('x:reminders:list', () => queue(async () => {
    if (!core) return [];
    await refreshAll();
    arm();
    const out = [];
    for (const [boardId, , t] of current()) out.push({ ...t, boardId });
    return out;
  }));

  ipcMain.handle('x:reminders:config', (_e, c) => queue(async () => {
    const next = cleanConfig(c);
    if (started && next.time !== config.time) {
      // An earlier hour that has already passed today shouldn't fire everything at once.
      config = next;
      dueNow().forEach((t) => markSent(keyOf(t.boardId, t)));
      await saveSent();
    }
    config = next;
    arm();
    return true;
  }));

  ipcMain.handle('x:reminders:ready', (e) => {
    const w = ctx.getWindow();
    if (!w || e.sender !== w.webContents) return null;
    pageReady = true;
    const t = toOpen;
    toOpen = null;
    return t;
  });

  // ---------- start ----------

  ctx.onWindowCreated.push((win) => {
    pageReady = false;
    win.webContents.on('did-navigate', () => { pageReady = false; }); // not at the start of one: the app may refuse it, and this page stays
    win.webContents.on('render-process-gone', () => { pageReady = false; });
    win.on('closed', () => { pageReady = false; });
  });

  queue(async () => {
    const src = await fsp.readFile(path.join(SRC, 'js', 'due-core.js'), 'utf8');
    core = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
    const saved = await ctx.readJson(SENT);
    if (saved && saved.sent && typeof saved.sent === 'object') sent = saved.sent;
    const lib = await ctx.readJson(path.join(LIB, 'library.json'));
    config = cleanConfig(lib && lib.settings && lib.settings.reminders);
    watch();
    await refreshAll();
    prune();
    started = true;
    await check(true);
    ctx.send('x:reminders:changed');
  });

  // Sharing changed, or a board that just arrived is in the library now.
  ctx.onLibrarySaved.push(() => queue(async () => {
    if (!started) return;
    const was = JSON.stringify([...foreign]);
    await readShared();
    if (JSON.stringify([...foreign]) !== was) arm();
  }));

  powerMonitor.on('resume', () => queue(async () => { await refreshAll(); await check(false); }));
  setInterval(() => queue(async () => { if (await refreshAll()) { arm(); ctx.send('x:reminders:changed'); } }), 30 * MINUTE);
}

module.exports = { register };
