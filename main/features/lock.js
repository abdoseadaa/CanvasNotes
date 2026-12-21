'use strict';

// Boards with a password. The encryption and the files are in
// main/board-store.js; this module is the page's way in, and forgets the keys
// after a while without use. Keys stay in this process and nowhere else.
//
// Channels (requests carry { id, password, next }; answers are { ok, error, wait? }):
//   x:lock:set      first password -> { ok, pass, clean }. pass goes on board.locked.
//   x:lock:unlock   -> { ok }. Load the board again to get its notes.
//   x:lock:change   new password -> { ok, pass }
//   x:lock:remove   back to a readable file -> { ok }
//   x:lock:now      (id | null) forgets one key, or all -> [ids]
//   x:lock:state    -> { unlocked: [ids] }
//   x:lock:idle     (minutes) 0 = keep boards open until the app closes
//   x:lock:active   someone is using the app
//   x:lock:hold     the page can't lock yet (unsaved changes, a recording); ask again later
// Events:
//   x:lock:due      time to lock: the page saves, puts the boards away and calls x:lock:now
//   x:lock:locked   [ids] whose keys are gone

const path = require('path');
const { ipcMain } = require('electron');

const DEFAULT_MIN = 15;
const CHECK_MS = 5000;
const ANSWER_MS = 30000; // a page that doesn't answer this long is stuck: lock anyway
const HOLD_MS = 60000;
const MAX_LEN = 1000;

function register(ctx) {
  const { boards } = ctx;
  let idleMs = DEFAULT_MIN * 60000;
  let lastActive = Date.now();
  let dueSince = 0;
  let holdUntil = 0;

  function setIdle(min) {
    const n = Number(min);
    if (Number.isFinite(n) && n >= 0 && n <= 1440) idleMs = n * 60000;
  }
  ctx.readJson(path.join(ctx.paths.LIB, 'library.json')).then((lib) => {
    if (lib && lib.settings && lib.settings.lockIdleMinutes !== undefined) setIdle(lib.settings.lockIdleMinutes);
  });

  async function lockNow(id = null) {
    const done = await boards.lock(id);
    if (!boards.unlocked().length) dueSince = 0;
    if (done.length) ctx.send('x:lock:locked', done);
    return done;
  }

  // Compares clock times, so time asleep counts too.
  setInterval(() => {
    const now = Date.now();
    if (!boards.unlocked().length || !idleMs) { dueSince = 0; return; }
    const w = ctx.getWindow();
    // Listening to a recording is using it.
    if (w && !w.isDestroyed() && w.webContents.isCurrentlyAudible()) lastActive = now;
    if (now - lastActive < idleMs) { dueSince = 0; return; }
    if (!w || w.isDestroyed() || (dueSince && now - dueSince > ANSWER_MS)) { lockNow().catch((err) => console.error('Lock:', err.message)); return; }
    if (now < holdUntil || dueSince) return;
    dueSince = now;
    ctx.send('x:lock:due');
  }, CHECK_MS).unref();

  const okPass = (p) => typeof p === 'string' && p.length > 0 && p.length <= MAX_LEN;
  const active = () => { lastActive = Date.now(); };

  /** Checks a request, and never lets an error carry details of it. */
  function handle(channel, needs, fn) {
    ipcMain.handle(channel, async (_e, req) => {
      if (!req || !ctx.validId(req.id) || !needs.every((k) => okPass(req[k]))) return { ok: false, code: 'bad', error: 'Type a password.' };
      active();
      try { return await fn(req); } catch (err) {
        console.error(`${channel}:`, err.code || err.message);
        return { ok: false, code: 'failed', error: 'That didn\'t work. Try again.' };
      }
    });
  }
  handle('x:lock:set', ['password'], (r) => boards.setPassword(r.id, r.password));
  handle('x:lock:unlock', ['password'], (r) => boards.unlock(r.id, r.password));
  handle('x:lock:change', ['password', 'next'], (r) => boards.changePassword(r.id, r.password, r.next));
  handle('x:lock:remove', ['password'], (r) => boards.removePassword(r.id, r.password));

  ipcMain.handle('x:lock:now', (_e, id) => lockNow(ctx.validId(id) ? id : null));
  ipcMain.handle('x:lock:state', () => ({ unlocked: boards.unlocked() }));
  ipcMain.handle('x:lock:idle', (_e, min) => { setIdle(min); });
  ipcMain.handle('x:lock:active', active);
  ipcMain.handle('x:lock:hold', () => { dueSince = 0; holdUntil = Date.now() + HOLD_MS; });

  // With the window gone nobody is looking at the boards, even if the app stays in the tray.
  ctx.onWindowCreated.push((win) => win.on('closed', () => { lockNow().catch(() => {}); }));
}

module.exports = { register };
