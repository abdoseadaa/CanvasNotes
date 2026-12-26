'use strict';

// Keeps media files the same on this PC and on the server. No Electron here:
// the tests run it against a real server.
//
// A file never changes after it's made, and its name is unique, so there is
// nothing to merge: it's either here, there, or in both places. What is needed
// is what the synced boards and the library name.
//
// Two files go at a time. One of the two lanes takes only small files, so a new
// picture never waits for a long video.
//
// Memory: a file is never read whole. Each lane holds one part of 16 MB at a
// time, and hashes are made from a stream. A transfer that was cut short goes
// on after the last finished part: the server knows which it has, and a
// download is kept as <name>.sync.tmp until it's complete.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const fsp = fs.promises;
const PART = 16 * 1024 * 1024; // the server keeps each part as one file in its storage
const LANES = ['any', 'small'];
const ASK_AT_ONCE = 500;
const TRUST_MS = 24 * 3600_000; // after this the server is asked again whether it still has a file
const REST_MS = { 'file-too-big': 24 * 3600_000, changed: 10_000 }; // how long a file with a problem is left alone, otherwise 5 minutes
const ROOM = 1024 ** 3; // left free on this PC's disk
const TMP = '.sync.tmp';
const NAME = /^[\w-]{1,80}\.[a-z0-9]{1,8}$/i;
const IN_JSON = /"([\w-]{1,80}\.[a-z0-9]{1,8})"/gi;

/** Every text in some JSON that could be the name of a media file. */
const namesIn = (json) => { const out = new Set(); for (const m of json.matchAll(IN_JSON)) out.add(m[1]); return out; };

async function hashOf(file, signal) {
  const x = crypto.createHash('sha256');
  for await (const c of fs.createReadStream(file, { signal })) x.update(c);
  return x.digest('hex');
}

/** What went wrong with one file. The others go on. */
class FileProblem extends Error { constructor(code) { super(code); this.code = code; } }
const ONE_FILE = new Set(['file-too-big', 'files-full', 'file-differs', 'bad-file', 'bad-part', 'bad-input', 'no-file', 'parts-missing']);

/**
 * deps:
 *   call(method, path, body)                     JSON in and out; throws with a code
 *   raw(method, path, { headers, body, signal }) resolves to a Buffer; throws the same way
 *   dir()                                        the media folder
 *   known, saveKnown()                           { [name]: when the server last said it has it }
 *   wanted()                                     names in use, the most urgent first
 *   arrived(name)                                a file is here now
 *   changed()                                    status() has news
 */
function createFiles(deps) {
  const { call, raw, known } = deps;
  const misses = new Map(); // names nobody has -> when to ask again
  const problems = new Map(); // name -> { code, until }
  const hashes = new Map(); // name -> its hash, to go on without reading it again
  let queue = []; // { name, up, size, meta }
  const active = new Map(); // name -> its job
  let stop = null;
  let running = null;

  const at = (name) => path.join(deps.dir(), name);
  const sizeOf = (f) => fsp.stat(f).then((s) => (s.isFile() ? s.size : null), (err) => { if (err.code === 'ENOENT') return null; throw err; });

  const pause = (ms, signal) => new Promise((resolve, reject) => {
    const t = setTimeout(() => { signal.removeEventListener('abort', no); resolve(); }, ms);
    const no = () => { clearTimeout(t); reject(signal.reason); };
    signal.addEventListener('abort', no, { once: true });
  });
  /** The server may ask to wait when it's busy. */
  async function patient(signal, fn) {
    for (let i = 0; ; i++) {
      signal.throwIfAborted();
      try { return await fn(); } catch (err) {
        if (!['busy', 'slow-down'].includes(err.code) || i >= 8) throw err;
        await pause(Math.min(60, err.retryAfter || 2) * 1000 * (0.8 + Math.random() * 0.4), signal);
      }
    }
  }

  // ---------- one file ----------

  async function upload(name, signal, buf) {
    const url = `/v1/files/${encodeURIComponent(name)}`;
    const size = await sizeOf(at(name));
    if (!size) return; // deleted meanwhile, or empty
    // The server keeps what it got for good, so a file that is still being written must not get through.
    const stamp = async () => { const s = await fsp.stat(at(name)); return `${s.size} ${s.mtimeMs}`; };
    const first = await stamp();
    let { hash, of } = hashes.get(name) || {};
    if (of !== first) { hash = await hashOf(at(name), signal); hashes.set(name, { hash, of: first }); }
    const same = async () => { if (await stamp() !== first) { hashes.delete(name); throw new FileProblem('changed'); } };
    await same();
    for (let round = 0; ; round++) {
      const r = await patient(signal, () => call('POST', url, { size, hash }));
      if (r.state === 'ready') break;
      const have = new Set(r.have);
      const fh = await fsp.open(at(name), 'r');
      try {
        for (let n = 0; n * PART < size; n++) {
          if (have.has(n)) continue;
          const want = Math.min(PART, size - n * PART);
          let got = 0;
          while (got < want) { const { bytesRead } = await fh.read(buf, got, want - got, n * PART + got); if (!bytesRead) throw new FileProblem('changed'); got += bytesRead; }
          const body = buf.subarray(0, want);
          const sum = crypto.createHash('sha256').update(body).digest('hex');
          await patient(signal, () => raw('PUT', `${url}/parts/${n}`, { headers: { 'Content-Type': 'application/octet-stream', 'X-Part-Hash': sum }, body, signal }));
        }
      } finally { await fh.close(); }
      await same();
      try { await patient(signal, () => call('POST', `${url}/done`, {})); break; } catch (err) {
        if (!['parts-missing', 'no-file'].includes(err.code) || round >= 2) throw err;
      }
    }
    hashes.delete(name);
    known[name] = Date.now();
  }

  async function download({ name, size, hash }, signal) {
    const tmp = at(name) + TMP;
    const free = await fsp.statfs(deps.dir()).then((s) => s.bavail * s.bsize, () => Infinity);
    if (free < size + ROOM) throw new FileProblem('disk-full');
    for (let round = 0; ; round++) {
      const before = (await sizeOf(tmp)) || 0;
      let pos = before > size ? 0 : Math.floor(before / PART) * PART;
      const fh = await fsp.open(tmp, before ? 'r+' : 'w');
      try {
        if (before > size) await fh.truncate(0);
        while (pos < size) {
          const end = Math.min(size, pos + PART);
          const part = await patient(signal, () => raw('GET', `/v1/files/${encodeURIComponent(name)}`, { headers: { Range: `bytes=${pos}-${end - 1}` }, signal }));
          if (part.length !== end - pos) throw new FileProblem('bad-file');
          await fh.write(part, 0, part.length, pos);
          pos = end;
        }
        await fh.sync();
      } finally { await fh.close(); }
      if ((await hashOf(tmp, signal)) === hash) break;
      await fsp.rm(tmp, { force: true });
      if (round) throw new FileProblem('bad-file');
    }
    await fsp.rename(tmp, at(name));
    known[name] = Date.now();
    deps.arrived(name);
  }

  // ---------- all of them ----------

  /** Finds out what is missing on either side, and puts it in the queue. */
  async function plan(signal) {
    const now = Date.now();
    const names = [...new Set(await deps.wanted())].filter((n) => NAME.test(n));
    const here = new Set(await fsp.readdir(deps.dir()));
    const set = new Set(names);
    for (const f of here) if (f.endsWith(TMP) && !set.has(f.slice(0, -TMP.length))) await fsp.rm(at(f), { force: true }).catch(() => {});
    for (const n of Object.keys(known)) if (!set.has(n)) delete known[n];
    for (const n of [...problems.keys()]) if (!set.has(n)) problems.delete(n);
    queue = queue.filter((j) => set.has(j.name));

    const waiting = new Set([...queue.map((j) => j.name), ...active.keys()]);
    const ask = names.filter((n) => !waiting.has(n) && !((problems.get(n) || {}).until > now) && (here.has(n) ? !(known[n] > now - TRUST_MS) : !(misses.get(n) > now)));
    for (let i = 0; i < ask.length; i += ASK_AT_ONCE) {
      const some = ask.slice(i, i + ASK_AT_ONCE);
      const there = new Map((await patient(signal, () => call('POST', '/v1/files/have', { names: some }))).files.map((f) => [f.name, f]));
      for (const name of some) {
        const meta = there.get(name);
        if (meta) misses.delete(name);
        if (here.has(name)) {
          if (meta) { known[name] = now; problems.delete(name); continue; }
          delete known[name];
          queue.push({ name, up: true, size: (await sizeOf(at(name))) || 0 });
        } else if (meta) queue.push({ name, up: false, size: meta.size, meta });
        else misses.set(name, now + 10 * 60_000);
      }
    }
    deps.changed();
  }

  /** Works through the queue. What comes in meanwhile joins it: see run(). */
  async function work(me, signal) {
    const lanes = LANES.map(() => null);
    let failed = null;
    let full = false; // no room on the server: only downloads go on

    const next = (kind) => (kind === 'small' ? queue.findIndex((j) => j.size <= PART) : queue.length ? 0 : -1);
    async function lane(kind) {
      let buf = null;
      while (!failed) {
        const i = next(kind);
        if (i < 0) return;
        const [j] = queue.splice(i, 1);
        active.set(j.name, j);
        try {
          signal.throwIfAborted();
          if (j.up && full) throw new FileProblem('files-full');
          if (j.up) await upload(j.name, signal, buf = buf || Buffer.allocUnsafe(PART)); else await download(j.meta, signal);
          problems.delete(j.name);
        } catch (err) {
          // An error of the file system, such as a file in use, is about this file only.
          if (signal.aborted || (!(err instanceof FileProblem) && !ONE_FILE.has(err.code) && !err.syscall)) { failed = failed || err; return; }
          if (err.code === 'files-full') full = true;
          if (err.syscall) console.error('File sync:', j.name, err.message);
          const code = err.syscall ? 'failed' : err.code;
          problems.set(j.name, { code, until: Date.now() + (REST_MS[code] || 5 * 60_000) });
        } finally {
          active.delete(j.name);
          deps.changed();
        }
      }
    }

    for (;;) {
      const kicked = new Promise((r) => { me.kick = r; });
      if (me.again && !failed) { me.again = false; try { await plan(signal); } catch (err) { failed = failed || err; } }
      LANES.forEach((kind, i) => { if (!lanes[i] && !failed && next(kind) >= 0) lanes[i] = lane(kind).finally(() => { lanes[i] = null; }); });
      const busy = lanes.filter(Boolean);
      if (!busy.length && (failed || !me.again)) break;
      if (busy.length) await Promise.race([...busy, ...(failed ? [] : [kicked])]);
    }
    await deps.saveKnown();
    if (failed) throw failed;
  }

  return {
    namesIn,
    /** Brings both sides together. Called again while it runs, it looks for new files right away. */
    run() {
      if (running) { running.again = true; if (running.kick) running.kick(); return running.done; }
      const me = { again: true, kick: null };
      stop = new AbortController();
      const { signal } = stop;
      running = me;
      me.done = (async () => {
        try { await work(me, signal); } catch (err) { throw signal.aborted ? signal.reason : err; } finally { running = null; queue = []; deps.changed(); }
      })();
      return me.done;
    },
    /** Ends a run now. What was sent or loaded so far is kept. */
    async stop() { const r = running; if (!r) return; stop.abort(new FileProblem('stopped')); await r.done.catch(() => {}); },
    /** Another PC finished sending a file. */
    heard(name) { misses.delete(name); if ((problems.get(name) || {}).until) problems.get(name).until = 0; },
    /** The server may have deleted files, so nothing is taken for granted. */
    forget() { for (const n of Object.keys(known)) delete known[n]; for (const p of problems.values()) p.until = 0; misses.clear(); },
    status() {
      const count = {};
      for (const { code } of problems.values()) count[code] = (count[code] || 0) + 1;
      const all = [...queue, ...active.values()];
      const up = all.filter((j) => j.up).length;
      return { up, down: all.length - up, problems: count };
    },
  };
}

module.exports = { createFiles, namesIn, PART };
