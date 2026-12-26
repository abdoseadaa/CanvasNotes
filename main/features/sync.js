'use strict';

// Sync with the server: who's signed in, when to sync, and the live connection.
// What is sent and how it's merged is in main/sync/engine.js.
//
// The page does all merging (src/js/features/sync.js), because it may have the
// board open with text nobody saved yet: x:sync:ask goes to it, and
// x:sync:answer brings the result back.
//
// userData\sync\account.json   who's signed in; the token is encrypted
// userData\sync\boards.json    what's known about each board (engine.js, recs)
// userData\sync\boards\<id>    what this PC and the server last had in common
// userData\sync\backup-<day>\  the boards as they were before the first sync

const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { app, ipcMain, net, powerMonitor, safeStorage, shell } = require('electron');
const { createEngine, SyncError } = require('../sync/engine');

const fsp = fs.promises;
const TEST = !!process.env.CANVASNOTES_USERDATA;
const SERVER = (TEST && process.env.CANVASNOTES_SYNC_URL) || 'https://cnotes.api.seada.gbstr.io';
const MIN = 60_000;
const CHECK_MS = 5 * MIN; // in case the live connection missed something
const ASK_MS = 20_000;

function register(ctx) {
  const DIR = path.join(app.getPath('userData'), 'sync');
  const ACCOUNT = path.join(DIR, 'account.json');
  const RECS = path.join(DIR, 'boards.json');
  const SHADOWS = path.join(DIR, 'boards');
  const PLACE = path.join(app.getPath('userData'), 'library-folder.json');

  let account = null; // { id, email, device, token, on, backup, at }
  let token = ''; // only in memory
  let recs = {};
  let core = null;
  let engine = null;
  let pageReady = false;
  let state = 'off'; // off | setup | idle | syncing | waiting | offline | signed-out | error

  const saveAccount = () => ctx.writeAtomic(ACCOUNT, JSON.stringify(account));

  // ---------- the server ----------

  async function call(method, p, body, ms = 90_000) {
    let res;
    let text;
    try {
      res = await net.fetch(SERVER + p, {
        method, credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(ms),
        headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body !== undefined && { 'Content-Type': 'application/json' }) },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      text = await res.text();
    } catch { throw new SyncError('offline', 'The server can\'t be reached.'); }
    if (res.status === 204) return null;
    let j = null;
    try { j = JSON.parse(text); } catch { /* not our server, such as a hotel's sign-in page */ }
    if (res.ok && j && typeof j === 'object') return j;
    const e = (j && j.error) || {};
    throw new SyncError(typeof e.code === 'string' ? e.code : 'offline', String(e.message || 'The server can\'t be reached.'), {
      refused: !!e.code && res.status >= 400 && res.status < 500 && ![401, 408, 429].includes(res.status), retryAfter: Number(e.retryAfter) || 0,
    });
  }

  // ---------- the page ----------

  const asked = new Map();
  let askId = 0;
  function ask(kind, data) {
    if (!pageReady) return Promise.resolve(null);
    return new Promise((resolve) => {
      const id = ++askId;
      const timer = setTimeout(() => { asked.delete(id); resolve(null); }, ASK_MS);
      asked.set(id, (v) => { clearTimeout(timer); asked.delete(id); resolve(v); });
      ctx.send('x:sync:ask', id, kind, data);
    });
  }
  ipcMain.handle('x:sync:answer', (_e, id, value) => { const f = asked.get(id); if (f) f(value); });
  ipcMain.handle('x:sync:ready', () => { pageReady = true; schedule(0, true); return view(); });
  ctx.onWindowCreated.push((win) => {
    pageReady = false;
    win.webContents.on('did-start-navigation', (d) => { if (d && d.isMainFrame && !d.isSameDocument) pageReady = false; });
    win.webContents.on('render-process-gone', () => { pageReady = false; });
    win.on('closed', () => { pageReady = false; });
    win.on('focus', () => { if (Date.now() - lastTry > 30_000) schedule(0, true); });
  });

  // ---------- the engine ----------

  const idsIn = async (dir) => (await fsp.readdir(dir).catch((err) => { if (err.code === 'ENOENT') return []; throw err; }))
    .filter((n) => n.endsWith('.json') && !n.endsWith('.meta.json')).map((n) => n.slice(0, -5)).filter(ctx.validId);
  const shadowOf = (id) => path.join(SHADOWS, `${id}.json`);

  async function makeEngine() {
    // The file has no imports, so it loads like this from inside the app's archive too.
    const src = await fsp.readFile(path.join(ctx.paths.SRC, 'js', 'sync-core.js'), 'utf8');
    core = core || await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
    await fsp.mkdir(SHADOWS, { recursive: true });
    recs = (await ctx.readJson(RECS)) || {};
    engine = createEngine({
      core, recs, api: call,
      saveRecs: () => ctx.writeAtomic(RECS, JSON.stringify(recs)),
      files: {
        list: () => idsIn(ctx.paths.BOARDS),
        trash: () => idsIn(path.join(ctx.paths.LIB, 'trash')),
        load: (id) => ctx.boards.load(id),
        keep: (id) => ctx.boards.keepVersion(id, 'sync').catch((err) => console.error('Sync version:', err.message)),
      },
      page: {
        apply: (work) => ask('apply', work),
        create: async (b) => (await ask('create', b)) === true,
        trash: async (id) => (await ask('trash', id)) === true,
        restore: async (id) => (await ask('restore', id)) === true,
      },
      shadows: {
        get: async (id) => { const s = await ctx.readJson(shadowOf(id)); return s && s.v === 1 ? s : null; },
        set: (id, v) => ctx.writeAtomic(shadowOf(id), JSON.stringify(v)),
        remove: (id) => ctx.writeAtomic(shadowOf(id), 'null').then(() => fsp.rm(shadowOf(id), { force: true })), // after writes still on their way
      },
    });
  }

  // ---------- when ----------

  const dirty = new Set();
  let wantAll = false;
  let running = null;
  let timer = null;
  let due = 0;
  let fails = 0;
  let lastTry = 0;

  const canRun = () => !!(engine && token && account && account.on && pageReady);

  function schedule(ms, all = false) {
    if (all) wantAll = true;
    if (!canRun()) return;
    const at = Date.now() + ms;
    if (timer && due <= at) return;
    clearTimeout(timer);
    due = at;
    timer = setTimeout(() => { timer = null; run(); }, ms);
  }

  function run() {
    if (!canRun()) return Promise.resolve();
    if (!running) running = once().finally(() => { running = null; if (dirty.size || wantAll) schedule(fails ? Math.min(MIN, 2000 * 2 ** fails) : 300); });
    return running;
  }

  async function once() {
    lastTry = Date.now();
    const full = wantAll;
    const ids = [...dirty];
    wantAll = false;
    dirty.clear();
    const slow = setTimeout(() => setState('syncing'), 350); // most rounds are over before anyone could read it
    const mine = engine;
    try {
      if (full) await mine.all(); else for (const id of ids) await mine.board(id);
      if (mine !== engine) return;
      fails = 0;
      const wait = mine.waiting();
      clearTimeout(slow);
      if (wait.length) { setTimeout(() => { wait.forEach((id) => dirty.add(id)); schedule(0); }, 2500); setState('waiting'); } else {
        account.at = Date.now();
        setState('idle');
        if (full) saveAccount().catch(() => {});
      }
      if (mine.stale()) wantAll = true;
    } catch (err) {
      clearTimeout(slow);
      if (mine !== engine) return;
      if (full) wantAll = true;
      ids.forEach((id) => dirty.add(id));
      fails = Math.min(6, fails + 1);
      if (err.code === 'signed-out') { await signedOut(); return; }
      if (!(err instanceof SyncError)) console.error('Sync failed', err);
      if (err.retryAfter) fails = Math.max(fails, Math.min(5, Math.ceil(Math.log2(err.retryAfter / 2))));
      setState(err instanceof SyncError && err.code === 'offline' ? 'offline' : 'error');
    }
  }

  ctx.boards.onChange((id, what) => {
    if (!account || !engine) return;
    if (what === 'removed') { engine.removed(id).catch((err) => console.error(err)); schedule(500, true); return; }
    dirty.add(id);
    schedule(900);
  });
  ctx.boards.onLockChange((id, locked) => { if (locked && engine) schedule(0, true); });
  ipcMain.handle('x:sync:moved', () => { schedule(300, true); }); // a board went to the trash or came back

  setInterval(() => schedule(0, true), CHECK_MS);
  powerMonitor.on('resume', () => { connect(); schedule(2000, true); });

  // ---------- live ----------

  let ws = null;
  let wsTimer = null;
  let wsFails = 0;
  function disconnect() {
    clearTimeout(wsTimer);
    const old = ws;
    ws = null;
    if (old) { try { old.close(); } catch { /* it's gone */ } }
  }
  function connect() {
    disconnect();
    if (!token || !account || !account.on) return;
    let sock;
    try { sock = new WebSocket(`${SERVER.replace(/^http/, 'ws')}/v1/live`); } catch (err) { console.error('Live sync:', err.message); return; }
    ws = sock;
    sock.addEventListener('open', () => sock.send(JSON.stringify({ type: 'hello', token })));
    sock.addEventListener('message', (e) => {
      if (sock !== ws) return;
      let m = null;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.type === 'ready') { wsFails = 0; fails = 0; schedule(0, true); return; }
      if (m.type !== 'board' || !ctx.validId(m.id) || !engine) return;
      if (engine.heard(m.id, Number(m.rev) || 0, m.deleted)) { dirty.add(m.id); schedule(50); } else schedule(50, true);
    });
    sock.addEventListener('error', () => {}); // 'close' follows
    sock.addEventListener('close', (e) => {
      if (sock !== ws) return;
      ws = null;
      if (e.code === 4003) { schedule(0, true); return; } // that round finds out about being signed out
      wsFails = Math.min(6, wsFails + 1);
      wsTimer = setTimeout(connect, Math.min(MIN, 1500 * 2 ** wsFails) * (0.7 + Math.random() * 0.6));
    });
  }

  // ---------- what the page shows ----------

  let told = '';
  function view() {
    const stopped = Object.entries(recs).filter(([, r]) => r.stopped || r.problem).map(([id, r]) => ({ id, code: r.stopped ? 'locked-elsewhere' : r.problem }));
    return {
      state: account ? state : 'off', email: account ? account.email : '', device: account ? account.device : null, at: account ? account.at || 0 : 0,
      pc: os.hostname().slice(0, 80), problems: stopped, backup: !!(account && account.backup), cloud: cloudOf(ctx.paths.LIB), lib: ctx.paths.LIB, to: account && !account.on ? newPlace() : '',
    };
  }
  function setState(s) {
    state = s;
    const v = view();
    const key = JSON.stringify({ ...v, at: s === 'idle' ? Math.floor(v.at / 20_000) : 0 });
    if (key === told) return;
    told = key;
    ctx.send('x:sync:state', v);
  }

  // ---------- signing in and out ----------

  /** Errors reach the page as an answer, with a message for the person. */
  const handle = (name, fn) => ipcMain.handle(`x:sync:${name}`, async (_e, ...args) => {
    try { return { ok: true, value: await fn(...args) }; } catch (err) {
      if (!(err instanceof SyncError)) { console.error(`Sync ${name}`, err); return { ok: false, code: 'failed', error: 'That didn\'t work. Try again.' }; }
      if (err.code === 'signed-out' && account) await signedOut();
      return { ok: false, code: err.code, error: err.message, retryAfter: err.retryAfter || 0 };
    }
  });

  const cleanMail = (v) => {
    const s = String(v || '').trim().toLowerCase();
    if (!/^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(s) || s.length > 200) throw new SyncError('email', 'Check the email address.');
    return s;
  };

  handle('state', async () => view());
  handle('code', async (email) => { await call('POST', '/v1/auth/code', { email: cleanMail(email) }, 20_000); });
  handle('sign-in', async (email, code, name) => {
    if (token) throw new SyncError('failed', 'You\'re already signed in.');
    const digits = String(code || '').replace(/\s/g, '');
    if (!/^\d{6}$/.test(digits)) throw new SyncError('wrong-code', 'The code has 6 digits.');
    if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new SyncError('failed', 'This PC can\'t encrypt the sign-in, so it wasn\'t saved.');
    const pc = String(name || '').trim().slice(0, 80) || os.hostname().slice(0, 80) || 'My PC';
    const r = await call('POST', '/v1/auth/verify', { email: cleanMail(email), code: digits, device: { name: pc, platform: process.platform } }, 20_000);
    const before = account;
    if (!before || before.id !== r.user.id) await forget();
    token = r.token;
    account = {
      id: r.user.id, email: r.user.email, device: r.device, token: (await safeStorage.encryptStringAsync(token)).toString('base64'),
      on: !!(before && before.on && before.id === r.user.id), backup: (before && before.backup) || '', at: 0,
    };
    await fsp.mkdir(DIR, { recursive: true });
    await saveAccount();
    await makeEngine();
    setState(account.on ? 'idle' : 'setup');
    if (account.on) begin(); else if (!cloudOf(ctx.paths.LIB)) await turnOn();
    return view();
  });

  /** Forgets everything about the last account except the boards themselves. */
  async function forget() {
    disconnect();
    clearTimeout(timer);
    timer = null;
    engine = null;
    token = '';
    account = null;
    recs = {};
    dirty.clear();
    wantAll = false;
    fails = 0;
    if (running) await running.catch(() => {});
    await Promise.all([ACCOUNT, RECS, SHADOWS].map((f) => fsp.rm(f, { recursive: true, force: true })));
  }
  /** The server doesn't know this PC any more. What's here stays, to go on after signing in again. */
  async function signedOut() {
    disconnect();
    token = '';
    account.token = '';
    await saveAccount();
    setState('signed-out');
  }
  handle('sign-out', async () => {
    if (token) {
      if (running) await Promise.race([running, new Promise((r) => { setTimeout(r, 5000); })]).catch(() => {});
      try { await call('DELETE', `/v1/devices/${encodeURIComponent(account.device.id)}`, undefined, 10_000); } catch (err) { if (err.code !== 'signed-out' && err.code !== 'offline') throw err; }
    }
    await forget();
    told = '';
    setState('off');
  });

  // ---------- the first sync ----------

  function begin() { connect(); schedule(0, true); }

  async function backup() {
    const day = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
    const to = path.join(DIR, `backup-${day}`);
    const { LIB, BOARDS } = ctx.paths;
    await fsp.mkdir(to, { recursive: true });
    for (const [from, name] of [[BOARDS, 'boards'], [path.join(LIB, 'trash'), 'trash']]) {
      if (fs.existsSync(from)) await fsp.cp(from, path.join(to, name), { recursive: true });
    }
    if (fs.existsSync(path.join(LIB, 'library.json'))) await fsp.copyFile(path.join(LIB, 'library.json'), path.join(to, 'library.json'));
    for (const id of await idsIn(BOARDS)) {
      const [a, b] = await Promise.all([fsp.stat(path.join(BOARDS, `${id}.json`)), fsp.stat(path.join(to, 'boards', `${id}.json`))]);
      if (a.size !== b.size) throw new Error(`The backup of ${id} is not complete`);
    }
    return to;
  }

  async function turnOn() {
    if (!account.backup) account.backup = await backup();
    account.on = true;
    await saveAccount();
    setState('idle');
    begin();
  }

  // ---------- the library's folder ----------

  /** The name of a service that syncs this folder on its own, or ''. */
  function cloudOf(dir) {
    const roots = ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial'].map((k) => process.env[k]).filter(Boolean);
    if (roots.some((r) => ctx.isInside(r, dir)) || /[\\/]OneDrive( - [^\\/]+)?[\\/]/i.test(dir)) return 'OneDrive';
    const m = /[\\/](Dropbox|Google Drive|iCloudDrive)[\\/]/i.exec(dir);
    return m ? m[1] : '';
  }
  function newPlace() {
    const home = TEST ? path.join(app.getPath('userData'), '..', 'home') : app.getPath('home');
    for (let i = 1; ; i++) { const p = path.join(home, `CanvasNotes Library${i > 1 ? ` ${i}` : ''}`); if (!fs.existsSync(p)) return p; }
  }

  async function filesIn(dir, base = dir, out = new Map()) {
    for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) await filesIn(f, base, out);
      else if (e.isFile() && !e.name.endsWith('.tmp')) { const s = await fsp.stat(f); out.set(path.relative(base, f), { size: s.size, time: s.mtimeMs }); }
    }
    return out;
  }
  const hashOf = async (f) => { const x = crypto.createHash('sha256'); for await (const c of fs.createReadStream(f)) x.update(c); return x.digest('hex'); };

  /** Copies the library to a folder nothing else syncs, checks every file, and restarts there. The old one stays. */
  async function moveOut() {
    const from = ctx.paths.LIB;
    const to = newPlace();
    const part = `${to}.part`;
    await fsp.rm(part, { recursive: true, force: true });
    const seen = new Map();
    for (let round = 0; ; round++) {
      const now = await filesIn(from);
      const todo = [...now].filter(([f, s]) => { const o = seen.get(f); return !o || o.size !== s.size || o.time !== s.time; });
      const gone = [...seen.keys()].filter((f) => !now.has(f));
      if (round && !todo.length && !gone.length) break;
      if (round > 4) throw new SyncError('failed', 'The library keeps changing, so it wasn\'t moved. Try again in a moment.');
      for (const f of gone) { await fsp.rm(path.join(part, f), { force: true }); seen.delete(f); }
      for (const [f, s] of todo) {
        const dst = path.join(part, f);
        await fsp.mkdir(path.dirname(dst), { recursive: true });
        await fsp.copyFile(path.join(from, f), dst);
        if ((await hashOf(path.join(from, f))) !== (await hashOf(dst))) throw new SyncError('failed', `${f} couldn't be copied, so nothing was moved.`);
        seen.set(f, s);
      }
    }
    await fsp.mkdir(path.join(part, 'boards'), { recursive: true });
    await fsp.rename(part, to);
    await ctx.writeAtomic(PLACE, JSON.stringify({ path: to, from }));
  }

  handle('start', async (move) => {
    if (!token || account.on) return view();
    if (move && cloudOf(ctx.paths.LIB)) {
      if (!account.backup) account.backup = await backup();
      await moveOut();
      account.on = true;
      await saveAccount();
      setTimeout(() => { ctx.setQuitting(true); app.relaunch(); app.quit(); }, 300);
      return { restarting: true };
    }
    await turnOn();
    return view();
  });

  // ---------- the rest of the page ----------

  handle('now', async () => { fails = 0; if (!ws) connect(); wantAll = true; if (running) await running; await run(); return view(); });
  handle('devices', async () => (await call('GET', '/v1/devices', undefined, 20_000)).devices);
  handle('device-remove', async (id) => { await call('DELETE', `/v1/devices/${encodeURIComponent(String(id))}`, undefined, 20_000); });
  handle('conflicts', async () => (await call('GET', '/v1/conflicts', undefined, 20_000)).conflicts);
  handle('conflicts-clear', async () => { await call('DELETE', '/v1/conflicts', undefined, 20_000); });
  handle('show-backup', async () => { if (account && account.backup) await shell.openPath(account.backup); });

  (async () => {
    const saved = await ctx.readJson(ACCOUNT);
    if (!saved || !saved.id || !saved.device) return;
    account = saved;
    state = account.on ? 'idle' : 'setup';
    await makeEngine();
    if (saved.token) {
      try {
        const { result } = await safeStorage.decryptStringAsync(Buffer.from(saved.token, 'base64'));
        token = result;
      } catch (err) { console.error('Sync sign-in can\'t be read:', err.message); }
    }
    if (!token) { state = 'signed-out'; ctx.send('x:sync:state', view()); return; }
    if (account.on) begin();
    ctx.send('x:sync:state', view());
  })().catch((err) => console.error('Sync couldn\'t start', err));
}

module.exports = { register };
