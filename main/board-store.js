'use strict';

// Reads, writes and deletes board files: the only code that may touch them.
// It also keeps the version history and the keys of boards with a password.
// Features use it as ctx.boards. No Electron here, so tools/test-protect.mjs
// runs all of it against a temporary folder.
//
// Everything about one board runs one step at a time (exclusive), so a save
// can never land in the middle of locking, trashing or changing a password.
//
// What can go wrong, and what stops it:
// - A save that arrives after the board locked itself, or that comes from a
//   copy loaded before that: every unlock gives the board a new pass
//   (board.locked), and a save must carry the current one. Otherwise it's
//   refused; it is never written as plain text.
// - A caller that got a locked board without its notes and saves it back: the
//   pass is 'closed', so that's refused too, even after an unlock.
// - The file was locked on another PC while this one still has it open as
//   plain: the start of the file is checked before every save.
// - A crash while locking: the encrypted file goes first, then plain versions
//   and leftovers are deleted. recover() finishes that at the next start.
// - A crash while changing or removing a password: the converted versions wait
//   in history/<id>.next. The board file decides (by its salt) whether they
//   count; settle() finishes or undoes it.
// - Deleting a board while another board, the trash, a template or a version
//   still uses its media: those files stay. If anything can't be read, all stay.
// - History fails (full disk, file in use): the save itself still goes through.

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const C = require('./protect/crypto');
const H = require('./protect/history');

const fsp = fs.promises;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BUSY = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY', 'EMFILE']);

/** The page looks for this code in the message (src/js/store.js). */
function refused() {
  const e = new Error('board-locked: this board is locked');
  e.code = 'board-locked';
  return e;
}

/** OneDrive and antivirus hold files for a moment; a missing file is final. */
async function retry(fn) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (err) {
      if (i >= 5 || !BUSY.has(err.code)) throw err;
      await sleep(50 * (i + 1));
    }
  }
}
const orNull = (p) => p.catch((err) => { if (err.code === 'ENOENT') return null; throw err; });
const readFile = (f, enc) => orNull(retry(() => fsp.readFile(f, enc)));
const remove = (f) => retry(() => fsp.rm(f, { force: true }));
const removeDir = (d) => retry(() => fsp.rm(d, { recursive: true, force: true }));
const names = async (dir) => (await orNull(retry(() => fsp.readdir(dir)))) || [];
const exists = (f) => fsp.access(f).then(() => true, () => false);

/** The first bytes of a file, or null when there is none. */
async function readStart(file, bytes) {
  const fh = await orNull(retry(() => fsp.open(file, 'r')));
  if (!fh) return null;
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await fh.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead);
  } finally { await fh.close(); }
}

/**
 * paths: { LIB, BOARDS, MEDIA } · writeAtomic(file, data) · now, everyMs, cap, kdf: for tests
 */
function createBoardStore({ paths, writeAtomic, validId, now = Date.now, everyMs = H.EVERY_MS, cap = H.CAP_BYTES, kdf = C.KDF }) {
  const TRASH = path.join(paths.LIB, 'trash');
  const HISTORY = path.join(paths.LIB, 'history');
  const fileOf = (id) => path.join(paths.BOARDS, `${id}.json`);
  const trashOf = (id) => path.join(TRASH, `${id}.json`);
  const histOf = (id) => path.join(HISTORY, id);
  const nextOf = (id) => path.join(HISTORY, `${id}.next`);

  const queues = new Map();
  const sessions = new Map(); // id -> { key, salt, kdf, pass }
  const lockedIds = new Set(); // boards known to have a password
  const attempts = new Map(); // id -> { n, until }
  const newest = new Map(); // id -> { t, taken, hash? } of the newest version
  const checked = new Map(); // id -> when a save last looked at the history
  const lockListeners = [];
  const changeListeners = [];
  let total = null; // bytes of history, once counted

  function exclusive(id, fn) {
    const prev = queues.get(id) || Promise.resolve();
    const run = prev.then(fn);
    const tail = run.catch(() => {});
    queues.set(id, tail);
    tail.then(() => { if (queues.get(id) === tail) queues.delete(id); });
    return run;
  }

  function changed(id, what) {
    changeListeners.forEach((fn) => { try { fn(id, what); } catch (err) { console.error(err); } });
  }

  // ---------- reading ----------

  function note(id, locked) {
    if (locked === lockedIds.has(id)) return;
    if (locked) lockedIds.add(id); else lockedIds.delete(id);
    lockListeners.forEach((fn) => { try { fn(id, locked); } catch (err) { console.error(err); } });
  }

  /** { locked, salt } from the start of the file, or null when there is no file. */
  async function peek(file) {
    const buf = await readStart(file, C.HEAD_BYTES);
    return buf && C.peekText(buf.toString('utf8'));
  }

  /** The file's JSON, or null when it's missing or damaged. */
  async function readRaw(file) {
    const text = await readFile(file, 'utf8');
    if (text == null) return null;
    try {
      const raw = JSON.parse(text);
      return raw && typeof raw === 'object' ? raw : null;
    } catch { return null; }
  }

  function endSession(id) {
    const s = sessions.get(id);
    if (!s) return false;
    s.key.fill(0);
    sessions.delete(id);
    newest.delete(id);
    return true;
  }

  function startSession(id, s) {
    endSession(id);
    const pass = `open-${crypto.randomBytes(9).toString('hex')}`;
    sessions.set(id, { key: s.key, salt: s.salt, kdf: s.kdf, pass });
    return pass;
  }

  /** The board as it is on disk. Null when it's missing, damaged or locked. */
  async function content(id) {
    const raw = await readRaw(fileOf(id));
    if (!raw) return null;
    if (!C.isLocked(raw)) return Array.isArray(raw.items) ? { ...raw, id } : null;
    const s = sessions.get(id);
    if (!s) return null;
    try { return { ...C.openBoard(raw, s.key), id }; } catch { return null; }
  }

  /**
   * A board, or null. With a password, `locked` is set: to a pass that a save
   * must bring back, or to 'closed', and then there are no items.
   */
  function load(id) {
    return exclusive(id, async () => {
      const raw = await readRaw(fileOf(id));
      if (!raw) return null;
      note(id, C.isLocked(raw));
      if (!C.isLocked(raw)) return { ...raw, id };
      const s = sessions.get(id);
      if (s) {
        try { return { ...C.openBoard(raw, s.key), id, locked: s.pass }; } catch { endSession(id); } // the password was changed on another PC
      }
      return { id, title: String(raw.title || 'Untitled'), updatedAt: raw.updatedAt || 0, locked: 'closed' };
    });
  }

  // ---------- writing ----------

  async function write(board, s) {
    const { locked, ...plain } = board;
    await writeAtomic(fileOf(plain.id), JSON.stringify(s ? C.sealBoard(plain, s) : plain));
    note(plain.id, !!s);
    changed(plain.id, 'saved');
  }

  function save(board) {
    if (!board || !validId(board.id) || !Array.isArray(board.items)) return Promise.reject(new Error('Invalid board'));
    const { id } = board;
    return exclusive(id, async () => {
      const head = await peek(fileOf(id));
      const s = sessions.get(id);
      if ((s || board.locked || (head && head.locked)) && !(s && board.locked === s.pass)) throw refused();
      if (head) {
        try { await versionBeforeSave(id, board); } catch (err) { console.error('Version history:', err.message); }
      }
      await write(board, s);
      return true;
    });
  }

  // ---------- version history ----------

  async function listFiles(dir) {
    return (await names(dir)).map(H.parseName).filter(Boolean).sort((a, b) => b.t - a.t);
  }

  async function readHead(file) {
    for (let size = 8192; ; size *= 8) {
      const buf = await readStart(file, size);
      if (!buf) return null;
      const head = H.decodeHead(buf);
      if (head || buf.length < size) return head;
    }
  }

  /** Versions this board's current key (or none) can open, newest first. */
  async function versionsOf(id) {
    const s = sessions.get(id);
    const locked = !!s || lockedIds.has(id);
    if (locked && !s) return [];
    const out = [];
    for (const f of await listFiles(histOf(id))) {
      if (f.locked !== locked) continue;
      const head = await readHead(path.join(histOf(id), f.name));
      if (!head || !!head.enc !== locked || (s && head.enc.salt !== s.salt)) continue;
      out.push({ ...f, taken: head.taken || f.t, why: head.why || 'auto' });
    }
    return out;
  }

  async function readVersion(id, v) {
    const buf = await readFile(path.join(histOf(id), v.name));
    if (!buf) throw new Error('That version is gone');
    const s = sessions.get(id);
    return H.decodeVersion(buf, s && s.key);
  }

  async function newestOf(id) {
    let n = newest.get(id);
    if (!n) {
      const [v] = await versionsOf(id);
      n = v ? { t: v.t, taken: v.taken, v } : { t: 0, taken: 0, hash: '' };
      newest.set(id, n);
    }
    return n;
  }

  /** Keeps the board as it is on disk, unless the newest version has the same content. */
  async function takeVersion(id, why) {
    await settle(id);
    const board = await content(id);
    if (!board) return null;
    const n = await newestOf(id);
    if (n.hash === undefined) {
      try { n.hash = H.contentHash((await readVersion(id, n.v)).board); } catch { n.hash = ''; }
    }
    const hash = H.contentHash(board);
    if (hash === n.hash || (!n.t && H.isBlank(board))) return null;
    const s = sessions.get(id) || null;
    const t = Math.max(Math.min(Number(board.updatedAt) || now(), now()), n.t + 1);
    const buf = await H.encodeVersion({ id, t, taken: now(), why, board }, s);
    await fsp.mkdir(histOf(id), { recursive: true });
    await writeAtomic(path.join(histOf(id), H.fileName(t, !!s)), buf);
    newest.set(id, { t, taken: now(), hash });
    if (total != null) total += buf.length;
    await thinBoard(id);
    if (total != null && total > cap) await enforceCap();
    return t;
  }

  /**
   * Called before a save replaces the file. What's kept is the content about
   * to be replaced, so the last state before new edits is always there.
   */
  async function versionBeforeSave(id, board) {
    const n = await newestOf(id);
    const since = Math.max(n.taken || Number(board.createdAt) || 0, checked.get(id) || 0);
    if (now() - since < everyMs) return;
    checked.set(id, now());
    await takeVersion(id, 'auto');
  }

  /** The page opened a board: keep how it was, once a day. */
  function opened(id) {
    return exclusive(id, async () => {
      const n = await newestOf(id);
      if (n.taken && new Date(n.taken).toDateString() === new Date(now()).toDateString()) return null;
      return takeVersion(id, 'open');
    });
  }

  const known = (id) => !lockedIds.has(id) || sessions.has(id);

  /** [{ t, why }], newest first, or null while the board is locked. */
  function listVersions(id) {
    return exclusive(id, async () => {
      await settle(id);
      if (!known(id)) return null;
      return (await versionsOf(id)).map(({ t, why }) => ({ t, why }));
    });
  }

  async function pick(id, t) {
    const all = await versionsOf(id);
    const i = all.findIndex((v) => v.t === t);
    if (i < 0) throw new Error('That version is gone');
    return { v: all[i], before: all[i + 1] || null };
  }

  /** One version, what changed in it, how it differs from now, and which media is gone. */
  function getVersion(id, t) {
    return exclusive(id, async () => {
      if (!known(id)) return null;
      const { v, before } = await pick(id, t);
      const { board, head } = await readVersion(id, v);
      let older = null;
      if (before) { try { older = (await readVersion(id, before)).board; } catch { /* no note then */ } }
      const cur = await content(id);
      const missing = [];
      for (const f of head.media) if (!(await exists(path.join(paths.MEDIA, path.basename(f))))) missing.push(f);
      return {
        t, why: v.why, missing,
        board: { title: board.title || '', mode: board.mode, items: board.items, extra: board.extra || null },
        changes: older ? H.diff(older, board) : null,
        fromNow: cur ? H.diff(board, cur) : null,
      };
    });
  }

  /** Keeps the current state as a version, then returns the old content for the page to put back. */
  function restoreVersion(id, t) {
    return exclusive(id, async () => {
      if (!known(id)) return null;
      const { v } = await pick(id, t);
      const { board } = await readVersion(id, v);
      if (!(await content(id))) throw new Error('The board can\'t be read');
      await takeVersion(id, 'restore');
      return { title: board.title || '', items: board.items, extra: board.extra || null };
    });
  }

  /** A new board from a version. A locked board's copy gets the same password. */
  async function copyVersion(id, t) {
    const made = await exclusive(id, async () => {
      if (!known(id)) return null;
      const { board } = await readVersion(id, (await pick(id, t)).v);
      const s = sessions.get(id);
      return { board, s: s && { ...s, key: Buffer.from(s.key) } };
    });
    if (!made) return null;
    const at = now();
    const src = H.freshIds({ items: made.board.items, extra: made.board.extra || null });
    const b = {
      id: crypto.randomUUID(), title: `${made.board.title || 'Untitled'} (copy)`.slice(0, 200), mode: ['space', 'kanban', 'calendar', 'draw'].includes(made.board.mode) ? made.board.mode : 'tidy',
      createdAt: at, updatedAt: at, items: src.items,
    };
    if (src.extra) b.extra = src.extra;
    await exclusive(b.id, async () => {
      await write(b, made.s);
      if (made.s) startSession(b.id, made.s);
    });
    return { id: b.id, title: b.title, updatedAt: at, locked: !!made.s, icon: src.extra && src.extra.icon };
  }

  async function thinBoard(id) {
    const files = await listFiles(histOf(id));
    const drop = new Set(H.thin(files.map((f) => f.t), now()));
    for (const f of files) if (drop.has(f.t)) await dropVersion(id, f.name);
  }

  async function dropVersion(id, name) {
    const file = path.join(histOf(id), name);
    const st = await fsp.stat(file).catch(() => null);
    await remove(file);
    if (total != null && st) total -= st.size;
    newest.delete(id);
  }

  async function enforceCap() {
    const files = [];
    for (const id of await names(HISTORY)) {
      if (!validId(id)) continue;
      for (const f of await listFiles(histOf(id))) {
        const st = await fsp.stat(path.join(histOf(id), f.name)).catch(() => null);
        if (st) files.push({ id, name: f.name, t: f.t, size: st.size });
      }
    }
    total = files.reduce((n, f) => n + f.size, 0);
    for (const f of H.overCap(files, cap)) await dropVersion(f.id, f.name);
  }

  // ---------- passwords ----------

  const fail = (code, error, more) => ({ ok: false, code, error, ...more });
  const DAMAGED = () => fail('damaged', 'This board\'s file is damaged and can\'t be opened.');

  /** Tries a password on a locked file. Wrong ones cost a growing wait. */
  async function tryPassword(id, raw, password) {
    const a = attempts.get(id) || { n: 0, until: 0 };
    const left = Math.ceil((a.until - now()) / 1000);
    if (left > 0) return fail('wait', 'Too many tries.', { wait: left });
    let key;
    try { key = await C.deriveKey(password, raw.locked.salt, raw.locked.kdf); } catch { return DAMAGED(); }
    try {
      const board = C.openBoard(raw, key);
      attempts.delete(id);
      return { ok: true, board: { ...board, id }, s: { key, salt: raw.locked.salt, kdf: raw.locked.kdf } };
    } catch {
      key.fill(0);
      a.n += 1;
      const wait = C.retryDelay(a.n);
      a.until = now() + wait * 1000;
      attempts.set(id, a);
      return fail('wrong', 'That password isn\'t right.', { wait });
    }
  }

  async function lockedRaw(id) {
    const raw = await readRaw(fileOf(id));
    if (!raw) return { err: fail('gone', 'That board couldn\'t be read.') };
    if (!C.isLocked(raw)) { note(id, false); return { err: fail('plain', 'That board has no password.') }; }
    return { raw };
  }

  function unlock(id, password) {
    return exclusive(id, async () => {
      const { raw, err } = await lockedRaw(id);
      if (err) return err;
      const r = await tryPassword(id, raw, password);
      if (!r.ok) return r;
      note(id, true);
      startSession(id, r.s);
      return { ok: true };
    });
  }

  /** First password. The board stays open; `pass` goes on the page's copy. */
  function setPassword(id, password) {
    return exclusive(id, async () => {
      const raw = await readRaw(fileOf(id));
      if (!raw || (!C.isLocked(raw) && !Array.isArray(raw.items))) return fail('gone', 'That board couldn\'t be read.');
      if (C.isLocked(raw)) return fail('locked', 'That board already has a password.');
      const board = { ...raw, id };
      const s = await C.newKey(password, kdf);
      // Prove that the password opens it before the readable file goes away.
      const sealed = C.sealBoard(board, s);
      const back = C.openBoard(JSON.parse(JSON.stringify(sealed)), await C.deriveKey(password, s.salt, s.kdf));
      if (JSON.stringify(back) !== JSON.stringify(board)) return fail('check', 'The board couldn\'t be encrypted, so nothing was changed.');
      await writeAtomic(fileOf(id), JSON.stringify(sealed));
      const pass = startSession(id, s);
      note(id, true);
      checked.delete(id);
      const clean = await sweepPlain(id).then(() => true, (err) => { console.error('Lock cleanup:', err.message); return false; });
      return { ok: true, pass, clean };
    });
  }

  /** Deletes what's left of a locked board's time without a password. */
  async function sweepPlain(id) {
    for (const f of [`${fileOf(id)}.tmp`, `${trashOf(id)}.tmp`]) {
      const head = await peek(f);
      if (head && !head.locked) await remove(f);
    }
    const dir = histOf(id);
    for (const name of await names(dir)) {
      const v = H.parseName(name);
      if (v ? !v.locked : !/\.lock\.v\.tmp$/.test(name)) await dropVersion(id, name);
    }
    newest.delete(id);
  }

  /** Converts every version to another key (or to plain text) into <id>.next. */
  async function convertVersions(id, from, to) {
    await settle(id);
    const next = nextOf(id);
    await removeDir(next);
    const files = await listFiles(histOf(id));
    if (!files.length) return;
    await fsp.mkdir(next, { recursive: true });
    for (const f of files) {
      const buf = await readFile(path.join(histOf(id), f.name));
      if (!buf) continue;
      let v = null;
      try { v = await H.decodeVersion(buf, from.key); } catch { /* it couldn't be opened before either */ }
      if (!v) continue;
      const out = await H.encodeVersion({ id: v.head.id, t: v.head.t, taken: v.head.taken, why: v.head.why, board: v.board }, to);
      await fsp.writeFile(path.join(next, H.fileName(f.t, !!to)), out, { flush: true });
    }
  }

  /** Finishes a password change that was cut short, or throws its leftovers away. */
  async function settle(id) {
    const next = nextOf(id);
    const files = await listFiles(next);
    if (!files.length) { if (await exists(next)) await removeDir(next); return; }
    const board = (await peek(fileOf(id))) || (await peek(trashOf(id)));
    if (!board) return; // no board to compare with: leave everything alone
    const head = await readHead(path.join(next, files[0].name));
    const matches = head && (head.enc ? board.locked && head.enc.salt === board.salt : !board.locked);
    if (matches) {
      await removeDir(histOf(id));
      await retry(() => fsp.rename(next, histOf(id)));
    } else await removeDir(next);
    newest.delete(id);
  }

  /** next: the new password, or null to remove it. */
  function rekey(id, password, next) {
    return exclusive(id, async () => {
      const { raw, err } = await lockedRaw(id);
      if (err) return err;
      const r = await tryPassword(id, raw, password);
      if (!r.ok) return r;
      const wasOpen = sessions.has(id);
      const s = next == null ? null : await C.newKey(next, kdf);
      try {
        if (s) C.openBoard(JSON.parse(JSON.stringify(C.sealBoard(r.board, s))), await C.deriveKey(next, s.salt, s.kdf));
        await convertVersions(id, r.s, s);
        await write(r.board, s); // from here on the new state counts
      } catch (e) {
        await removeDir(nextOf(id)).catch(() => {});
        r.s.key.fill(0);
        console.error('Password change:', e.message);
        return fail('failed', 'That didn\'t work, so nothing was changed.');
      }
      r.s.key.fill(0);
      endSession(id);
      const pass = s && wasOpen ? startSession(id, s) : null;
      if (s && !wasOpen) s.key.fill(0);
      await settle(id).catch((e) => console.error('Version history:', e.message)); // runs again next time
      return { ok: true, pass };
    });
  }

  /** Forgets the key of one board, or of all. Saves already on their way finish first. */
  async function lock(id = null) {
    const ids = id ? [id] : [...sessions.keys()];
    const done = [];
    for (const x of ids) if (await exclusive(x, async () => endSession(x))) done.push(x);
    return done;
  }

  // ---------- deleting ----------

  /** Which of these media files nothing in the library uses. None, if anything can't be read. */
  async function unusedMedia(list) {
    let left = [...new Set(list.filter(C.isMediaName))];
    if (!left.length) return [];
    try {
      // Locked files list their media in the clear, so looking for the name works for them too.
      const files = [path.join(paths.LIB, 'library.json')];
      for (const dir of [paths.BOARDS, TRASH]) for (const n of await names(dir)) if (n.endsWith('.json')) files.push(path.join(dir, n));
      for (const f of files) {
        if (!left.length) return [];
        const text = (await readFile(f, 'utf8')) || '';
        left = left.filter((n) => !text.includes(n));
      }
      for (const id of await names(HISTORY)) {
        for (const v of await listFiles(path.join(HISTORY, id))) {
          if (!left.length) return [];
          const head = await readHead(path.join(HISTORY, id, v.name));
          if (head) left = left.filter((n) => !head.media.includes(n));
        }
      }
      return left;
    } catch (err) {
      console.error('Media check:', err.message);
      return [];
    }
  }

  async function removeMedia(list) {
    let n = 0;
    for (const name of await unusedMedia(list)) {
      await remove(path.join(paths.MEDIA, name)).then(() => { n++; }, () => {});
    }
    return n;
  }

  /** Deletes a board file (in boards/ or trash/) for good, with its history and unused media. */
  function removeForever(id, { trash = false } = {}) {
    return exclusive(id, async () => {
      const file = trash ? trashOf(id) : fileOf(id);
      const raw = await readRaw(file);
      const media = raw ? (C.isLocked(raw) ? raw.locked.media || [] : C.mediaOf(raw)) : [];
      // A board of the same id in the other place keeps the history.
      if (!(await exists(trash ? fileOf(id) : trashOf(id)))) {
        for (const dir of [histOf(id), nextOf(id)]) {
          for (const v of await listFiles(dir)) {
            const head = await readHead(path.join(dir, v.name)).catch(() => null);
            if (head) media.push(...head.media);
          }
          await removeDir(dir);
        }
        endSession(id);
        [lockedIds, attempts, newest, checked].forEach((m) => m.delete(id));
      }
      await remove(file);
      await remove(`${file}.tmp`);
      await removeMedia(media);
      changed(id, 'removed');
      return true;
    });
  }

  // ---------- start ----------

  /** Finishes what a crash cut short, then thins the history. Runs in the background at startup. */
  async function recover() {
    const ids = new Set();
    for (const n of await names(HISTORY)) { const id = n.replace(/\.next$/, ''); if (validId(id)) ids.add(id); }
    for (const dir of [paths.BOARDS, TRASH]) {
      for (const n of await names(dir)) { const m = /^(.+)\.json\.tmp$/.exec(n); if (m && validId(m[1])) ids.add(m[1]); }
    }
    for (const id of ids) {
      await exclusive(id, async () => {
        await settle(id);
        const head = (await peek(fileOf(id))) || (await peek(trashOf(id)));
        if (head && head.locked) await sweepPlain(id);
        await thinBoard(id);
      }).catch((err) => console.error('Library check:', err.message));
    }
    await enforceCap();
  }

  /** Whether a board's file has a password; null when there's no file. */
  async function checkLocked(id) {
    const head = await peek(fileOf(id));
    if (!head) return null;
    note(id, head.locked);
    return head.locked;
  }

  return {
    load, save, exclusive, removeForever, removeMedia, recover, checkLocked,
    /** Known to have a password (open or not). Cheap. */
    isLocked: (id) => lockedIds.has(id),
    /** fn(id, locked) when a board gets or loses its password. */
    onLockChange: (fn) => { lockListeners.push(fn); },
    /** fn(id, 'saved' | 'removed') after a board file was written or deleted for good. */
    onChange: (fn) => { changeListeners.push(fn); },
    /** Keeps a version of the board as it is now. why: see features/versions.js */
    keepVersion: (id, why) => exclusive(id, () => takeVersion(id, why)),
    opened, listVersions, getVersion, restoreVersion, copyVersion,
    unlock, setPassword, lock,
    changePassword: (id, password, next) => rekey(id, password, next),
    removePassword: (id, password) => rekey(id, password, null),
    unlocked: () => [...sessions.keys()],
  };
}

module.exports = { createBoardStore };
