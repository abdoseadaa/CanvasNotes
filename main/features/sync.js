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
// userData\sync\files.json     which media files the server has (main/sync/files.js)
// userData\sync\backup-<day>\  the boards as they were before the first sync

const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { app, dialog, ipcMain, net, powerMonitor, safeStorage, shell } = require('electron');
const { createEngine, SyncError } = require('../sync/engine');
const { createFiles, namesIn } = require('../sync/files');
const { createPages } = require('../sync/pages');

const fsp = fs.promises;
const TEST = !!process.env.CANVASNOTES_USERDATA;
const SERVER = (TEST && process.env.CANVASNOTES_SYNC_URL) || 'https://cnotes.api.seada.gbstr.io';
const MIN = 60_000;
const CHECK_MS = 5 * MIN; // in case the live connection missed something
const ASK_MS = 20_000;
const PART_MS = 15 * MIN; // one part of a file, on a slow line
const EXPORT_MS = 60 * MIN;

function register(ctx) {
  const DIR = path.join(app.getPath('userData'), 'sync');
  const ACCOUNT = path.join(DIR, 'account.json');
  const RECS = path.join(DIR, 'boards.json');
  const SHADOWS = path.join(DIR, 'boards');
  const FILES = path.join(DIR, 'files.json');
  const PLACE = path.join(app.getPath('userData'), 'library-folder.json');

  let account = null; // { id, email, device, token, on, backup, at }
  let token = ''; // only in memory
  let recs = {};
  let core = null;
  let shelf = null; // src/js/sync-library.js
  let engine = null;
  let media = null;
  let pages = null; // the pages behind web links
  let invites = []; // boards others offered to this person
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
    const j = jsonOf(text);
    if (res.ok && j) return j;
    throw refusal(res, j);
  }
  /** null when it's not our server, such as a hotel's sign-in page. */
  function jsonOf(text) { try { const j = JSON.parse(text); return j && typeof j === 'object' ? j : null; } catch { return null; } }
  function refusal(res, j) {
    const e = (j && j.error) || {};
    return new SyncError(typeof e.code === 'string' ? e.code : 'offline', String(e.message || 'The server can\'t be reached.'), {
      refused: !!e.code && res.status >= 400 && res.status < 500 && ![401, 408, 429].includes(res.status), retryAfter: Number(e.retryAfter) || 0,
    });
  }

  /** One part of a file, up or down. */
  async function raw(method, p, { headers, body, signal }) {
    let res;
    let buf;
    try {
      res = await net.fetch(SERVER + p, {
        method, credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(PART_MS)]),
        headers: { Authorization: `Bearer ${token}`, ...headers }, ...(body && { body }),
      });
      buf = Buffer.from(await res.arrayBuffer());
    } catch { throw new SyncError('offline', 'The server can\'t be reached.'); }
    if (!res.ok) throw refusal(res, jsonOf(buf.toString('utf8')));
    if (method === 'GET' && !res.headers.get('x-file-hash')) throw new SyncError('offline', 'The server can\'t be reached.');
    return buf;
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
    // Only once another page is there: one the app refuses to open starts too, and this page stays.
    win.webContents.on('did-navigate', () => { pageReady = false; });
    win.webContents.on('render-process-gone', () => { pageReady = false; });
    win.on('closed', () => { pageReady = false; });
    win.on('focus', () => { if (Date.now() - lastTry > 30_000) schedule(0, true); });
  });

  // ---------- the engine ----------

  const idsIn = async (dir) => (await fsp.readdir(dir).catch((err) => { if (err.code === 'ENOENT') return []; throw err; }))
    .filter((n) => n.endsWith('.json') && !n.endsWith('.meta.json')).map((n) => n.slice(0, -5)).filter(ctx.validId);
  const shadowOf = (id) => path.join(SHADOWS, `${id}.json`);

  // These files have no imports, so they load like this from inside the app's archive too.
  const pageModule = async (name) => import(`data:text/javascript;charset=utf-8,${encodeURIComponent(await fsp.readFile(path.join(ctx.paths.SRC, 'js', name), 'utf8'))}`);
  const readLibrary = () => ctx.readJson(path.join(ctx.paths.LIB, 'library.json'));

  async function makeEngine() {
    core = core || await pageModule('sync-core.js');
    shelf = shelf || await pageModule('sync-library.js');
    await fsp.mkdir(SHADOWS, { recursive: true });
    recs = (await ctx.readJson(RECS)) || {};
    const library = `library-${account.id}`;
    // Signed in again, maybe as someone else: boards of others are still theirs.
    for (const m of ((await readLibrary()) || {}).boards || []) if (m && m.shared && ['edit', 'view'].includes(m.shared.role) && !recs[m.id]) recs[m.id] = { shared: m.shared.role };
    media = await makeFiles();
    engine = createEngine({
      core, recs, library, api: call,
      saveRecs: () => ctx.writeAtomic(RECS, JSON.stringify(recs)),
      files: {
        list: () => idsIn(ctx.paths.BOARDS),
        trash: () => idsIn(path.join(ctx.paths.LIB, 'trash')),
        load: async (id) => {
          if (id !== library) return ctx.boards.load(id);
          const lib = await readLibrary();
          return lib && Array.isArray(lib.boards) ? shelf.libraryBoard(lib, library) : null;
        },
        keep: async (id) => id !== library && ctx.boards.keepVersion(id, 'sync').catch((err) => console.error('Sync version:', err.message)),
      },
      page: {
        apply: (work) => ask('apply', work),
        create: async (b, shared) => (await ask('create', { board: b, shared })) === true,
        trash: async (id, why) => (await ask('trash', { id, why })) === true,
        restore: async (id) => (await ask('restore', id)) === true,
      },
      shadows: {
        get: async (id) => { const s = await ctx.readJson(shadowOf(id)); return s && s.v === 1 ? s : null; },
        set: (id, v) => ctx.writeAtomic(shadowOf(id), JSON.stringify(v)),
        remove: (id) => ctx.writeAtomic(shadowOf(id), 'null').then(() => fsp.rm(shadowOf(id), { force: true })), // after writes still on their way
      },
    });
  }

  // ---------- web links ----------

  function makePages() {
    const mine = engine;
    return createPages({
      old: () => (mine === engine && canRun() ? mine.oldPages() : []),
      first: (id) => !((mine.shares() || {})[id] || {}).shown,
      ready: (id, rev) => mine.upTo(id, rev),
      board: (id) => ask('page', id),
      draw: (board) => ctx.boardPage(board),
      send: async (id, page) => { await call('PUT', `/v1/boards/${encodeURIComponent(id)}/link`, page); mine.pageSent(id, page.token, page.rev); },
      changed: () => tellSoon(),
    });
  }

  // ---------- media files ----------

  const seen = new Map(); // board id -> { stamp, names }; boards are read again only when their file changed

  /** The files that boards which sync and the library use, the open board's first. Those on boards of others belong there. */
  async function wanted() {
    const lib = (await readLibrary()) || {};
    const { stickers, settings = {} } = lib;
    const shared = [...namesIn(JSON.stringify([stickers, settings.templates, settings.background, settings.backgroundImages]))];
    const boards = [];
    for (const id of await idsIn(ctx.paths.BOARDS)) {
      if (recs[id] && recs[id].stopped) continue;
      const file = path.join(ctx.paths.BOARDS, `${id}.json`);
      try {
        const s = await fsp.stat(file);
        const stamp = `${s.mtimeMs} ${s.size}`;
        let b = seen.get(id);
        if (!b || b.stamp !== stamp) {
          const names = [...namesIn(await fsp.readFile(file, 'utf8'))];
          // Asked after reading: the file of a board with a password lists its media too, and those never go up.
          b = { stamp, names: names.length && (await ctx.boards.checkLocked(id)) !== false ? [] : names };
          seen.set(id, b);
        }
        const role = recs[id] && recs[id].shared;
        boards.push({ id, at: s.mtimeMs, names: role ? b.names.map((name) => ({ name, board: id, up: role === 'edit' })) : b.names });
      } catch (err) { if (err.code !== 'ENOENT') throw err; }
    }
    boards.sort((a, b) => (b.id === lib.lastBoard) - (a.id === lib.lastBoard) || b.at - a.at);
    const [first, ...rest] = boards.map((b) => b.names);
    return [...(first || []), ...shared, ...rest.flat()];
  }

  async function makeFiles() {
    const saved = (await ctx.readJson(FILES)) || {};
    const known = Object.fromEntries(Object.entries(saved).filter(([, t]) => Number.isFinite(t)));
    let wrote = JSON.stringify(known);
    return createFiles({
      call, raw, known, wanted,
      dir: () => ctx.paths.MEDIA,
      saveKnown: async () => { const s = JSON.stringify(known); if (s !== wrote) { await ctx.writeAtomic(FILES, s); wrote = s; } },
      arrived: (name) => ctx.send('x:sync:file', name),
      changed: () => tellSoon(),
    });
  }

  let fileTimer = null;
  let fileDue = 0;
  let fileFails = 0;
  let fileWait = 0; // not before this time, after something went wrong
  let fileError = '';

  function filesSoon(ms = 1500) {
    if (!canRun() || !media) return;
    const at = Math.max(Date.now() + ms, fileWait);
    if (fileTimer && fileDue <= at) return;
    clearTimeout(fileTimer);
    fileDue = at;
    fileTimer = setTimeout(() => { fileTimer = null; runFiles(); }, at - Date.now());
  }

  async function runFiles() {
    const mine = media;
    if (!mine || !canRun()) return;
    try {
      await mine.run();
      if (mine !== media) return;
      fileFails = 0;
      fileError = '';
    } catch (err) {
      if (mine !== media || err.code === 'stopped') return;
      if (err.code === 'signed-out') { await signedOut(); return; }
      if (!(err instanceof SyncError)) console.error('File sync failed', err);
      fileFails = Math.min(7, fileFails + 1);
      fileError = err.code || 'failed';
      fileWait = Date.now() + (fileError === 'files-off' ? 60 * MIN : Math.max((err.retryAfter || 0) * 1000, 3000 * 2 ** fileFails));
      filesSoon();
    }
    tellSoon();
  }

  /** Ends what is being sent or loaded. It goes on from there the next time. */
  async function stopFiles() {
    clearTimeout(fileTimer);
    fileTimer = null;
    fileWait = 0;
    if (media) await media.stop();
  }

  let telling = null;
  function tellSoon() { telling = telling || setTimeout(() => { telling = null; if (account) setState(state); }, 250); }

  // ---------- when ----------

  const dirty = new Set();
  let wantAll = false;
  let running = null;
  let timer = null;
  let due = 0;
  let fails = 0;
  let lastTry = 0;
  let stales = 0;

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
      if (full) await askInvites();
      fails = 0;
      const wait = mine.waiting();
      clearTimeout(slow);
      if (wait.length) { setTimeout(() => { wait.forEach((id) => dirty.add(id)); schedule(0); }, 2500); setState('waiting'); } else {
        account.at = Date.now();
        setState('idle');
        if (full) saveAccount().catch(() => {});
      }
      filesSoon();
      // The list may keep saying something this PC can't do right now, such as while someone types. Then not at once again.
      stales = mine.stale() ? stales + 1 : 0;
      if (stales > 2) setTimeout(() => schedule(0, true), 3000); else if (stales) wantAll = true;
      pages.check();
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

  /** Asked along with the list of boards. Without an answer the last one stays. */
  async function askInvites() {
    try { invites = (await call('GET', '/v1/invites', undefined, 20_000)).invites.filter((i) => i && ctx.validId(i.board) && typeof i.id === 'string'); } catch (err) { if (err.code === 'signed-out') throw err; }
  }

  ctx.boards.onChange((id, what) => {
    if (!account || !engine) return;
    if (what === 'removed') { engine.removed(id).catch((err) => console.error(err)); schedule(500, true); return; }
    dirty.add(id);
    schedule(900);
  });
  ctx.onLibrarySaved.push(() => { if (account && engine) { dirty.add(`library-${account.id}`); schedule(900); } });
  // Its files may be on their way right now.
  ctx.boards.onLockChange((id, locked) => { if (locked && engine) { stopFiles(); schedule(0, true); } });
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
      if (m.type === 'ready') { wsFails = 0; fails = 0; schedule(0, true); ctx.send('x:sync:reacted', null); return; }
      if (m.type === 'reactions') { if (ctx.validId(m.id)) ctx.send('x:sync:reacted', m.id); return; }
      if (m.type === 'file') { if (media && typeof m.name === 'string') { media.heard(m.name); filesSoon(300); } return; }
      if (m.type === 'files') { if (media) { media.heard(); filesSoon(300); } return; }
      if (m.type === 'shared') { schedule(50, true); return; }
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
      pc: os.hostname().slice(0, 80), problems: stopped, backup: !!(account && account.backup), cloud: cloudOf(ctx.paths.LIB), lib: ctx.paths.LIB,
      files: account && media ? { ...media.status(), error: fileError } : null, to: account && !account.on ? newPlace() : '',
      account: account ? account.id : '', site: SERVER, shares: account && engine && token ? engine.shares() : null, invites: account && token ? invites : [], pages: pages ? pages.trouble() : {},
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
    pages = makePages();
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
    await stopFiles();
    media = null;
    if (pages) pages.stop();
    pages = null;
    invites = [];
    seen.clear();
    fileFails = 0;
    fileError = '';
    token = '';
    account = null;
    recs = {};
    dirty.clear();
    wantAll = false;
    fails = 0;
    if (running) await running.catch(() => {});
    await Promise.all([ACCOUNT, RECS, SHADOWS, FILES].map((f) => fsp.rm(f, { recursive: true, force: true })));
  }
  /** The server doesn't know this PC any more. What's here stays, to go on after signing in again. */
  async function signedOut() {
    disconnect();
    stopFiles();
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

  // ---------- the whole account ----------

  /** Saves everything the server has about the account as a JSON file. It goes straight to the disk, because it can be big. */
  handle('export', async (testTo) => {
    let to = TEST && testTo ? String(testTo) : '';
    if (!to) {
      const day = new Date().toISOString().slice(0, 10);
      const r = await dialog.showSaveDialog(ctx.getWindow(), { defaultPath: path.join(app.getPath('downloads'), `CanvasNotes account ${day}.json`), filters: [{ name: 'JSON', extensions: ['json'] }] });
      if (r.canceled || !r.filePath) return { canceled: true };
      to = r.filePath;
    }
    const tmp = `${to}.part`;
    try {
      let res;
      try {
        res = await net.fetch(`${SERVER}/v1/account/export`, { credentials: 'omit', cache: 'no-store', redirect: 'error', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(EXPORT_MS) });
      } catch { throw new SyncError('offline', 'The server can\'t be reached.'); }
      if (!res.ok) throw refusal(res, jsonOf(await res.text()));
      const out = fs.createWriteStream(tmp);
      try { await pipeline(Readable.fromWeb(res.body), out); } catch (err) {
        if (err.syscall) throw new SyncError('failed', 'The file couldn\'t be saved there. Try another folder.');
        throw new SyncError('offline', 'The server can\'t be reached.');
      }
      // The end is missing when the server broke off.
      const fh = await fsp.open(tmp, 'r');
      let end;
      try { const { size } = await fh.stat(); end = Buffer.alloc(Math.min(3, size)); await fh.read(end, 0, end.length, size - end.length); } finally { await fh.close(); }
      if (end.toString() !== ']}\n') throw new SyncError('failed', 'The file didn\'t arrive whole. Try again.');
      await fsp.rename(tmp, to);
    } catch (err) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw err; }
    if (!TEST) shell.showItemInFolder(to);
    return { path: to };
  });

  handle('delete-code', async () => { await call('POST', '/v1/account/delete-code', {}, 30_000); });

  /** Deletes the account from the server. The boards on this PC stay as they are. */
  handle('delete-account', async (code) => {
    const digits = String(code || '').replace(/\s/g, '');
    if (!token) throw new SyncError('failed', 'Sign in first.');
    if (!/^\d{6}$/.test(digits)) throw new SyncError('wrong-code', 'The code has 6 digits.');
    const { id } = account;
    await call('POST', '/v1/account/delete', { code: digits }, 60_000);
    // The live connection may have heard of it first, and signed this PC out.
    if (account && account.id === id) await forget();
    told = '';
    setState('off');
    return view();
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

  // ---------- sharing ----------

  const boardPath = (id, end) => {
    if (!ctx.validId(id)) throw new SyncError('failed', 'That board can\'t be shared.');
    if (!canRun()) throw new SyncError('off', 'Sign in and turn on sync first.');
    return `/v1/boards/${encodeURIComponent(id)}${end}`;
  };
  const idText = (v) => encodeURIComponent(String(v));
  const roleText = (v) => (v === 'edit' ? 'edit' : 'view');
  async function syncAll() { wantAll = true; if (running) await running; wantAll = true; await run(); }
  /** For a board that was just made here, and that the server may not have yet. */
  async function there(fn) {
    try { return await fn(); } catch (err) {
      if (err.code !== 'no-board') throw err;
      await syncAll();
      return fn();
    }
  }
  handle('people', async (id) => { const p = boardPath(id, '/people'); return there(() => call('GET', p, undefined, 20_000)); });
  handle('invite', async (id, email, role) => {
    const p = boardPath(id, '/people');
    const body = { email: cleanMail(email), role: roleText(role) };
    return there(() => call('POST', p, body, 30_000));
  });
  handle('person-role', async (id, who, role) => { await call('PATCH', boardPath(id, `/people/${idText(who)}`), { role: roleText(role) }, 20_000); });
  handle('person-remove', async (id, who) => { await call('DELETE', boardPath(id, `/people/${idText(who)}`), undefined, 20_000); schedule(0, true); });
  handle('accept', async (id) => {
    const { board } = await call('POST', `/v1/invites/${idText(id)}/accept`, undefined, 20_000);
    invites = invites.filter((i) => i.id !== id);
    await syncAll();
    return board;
  });
  handle('decline', async (id) => { await call('DELETE', `/v1/invites/${idText(id)}`, undefined, 20_000); invites = invites.filter((i) => i.id !== id); tellSoon(); });
  // Reactions stay on the server, and the page has what it last heard (features/reactions.js).
  handle('reactions', async (id) => call('GET', boardPath(id, '/reactions'), undefined, 20_000));
  handle('react', async (id, item, kind) => {
    const p = boardPath(id, `/reactions/${idText(item)}`);
    const go = () => (kind ? call('PUT', p, { kind: String(kind) }, 20_000) : call('DELETE', p, undefined, 20_000));
    try { await go(); } catch (err) {
      if (err.code !== 'no-item') throw err;
      await syncAll(); // made a moment ago
      await go();
    }
  });
  handle('link-on', async (id) => { const p = boardPath(id, '/link'); await there(() => call('POST', p, undefined, 20_000)); await syncAll(); return view(); });
  handle('link-off', async (id) => { await call('DELETE', boardPath(id, '/link'), undefined, 20_000); await syncAll(); return view(); });

  // ---------- the rest of the page ----------

  handle('now', async () => { fails = 0; fileWait = 0; if (media) media.forget(); if (pages) pages.retry(); if (!ws) connect(); wantAll = true; if (running) await running; await run(); return view(); });
  handle('devices', async () => (await call('GET', '/v1/devices', undefined, 20_000)).devices);
  handle('device-remove', async (id) => { await call('DELETE', `/v1/devices/${encodeURIComponent(String(id))}`, undefined, 20_000); });
  handle('storage', async () => call('GET', '/v1/files', undefined, 20_000));
  handle('conflicts', async () => (await call('GET', '/v1/conflicts', undefined, 20_000)).conflicts);
  handle('conflicts-clear', async () => { await call('DELETE', '/v1/conflicts', undefined, 20_000); });
  handle('show-backup', async () => { if (account && account.backup) await shell.openPath(account.backup); });

  (async () => {
    const saved = await ctx.readJson(ACCOUNT);
    if (!saved || !saved.id || !saved.device) return;
    account = saved;
    state = account.on ? 'idle' : 'setup';
    await makeEngine();
    pages = makePages();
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
