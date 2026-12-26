// Tests how media files are sent and fetched (main/sync/files.js) against a
// stand-in for the server:  node tools/test-sync-files.mjs

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const { createFiles, namesIn, PART } = createRequire(import.meta.url)('../main/sync/files.js');
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-files-'));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const fail = (code, more) => Object.assign(new Error(code), { code, ...more });

let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log('ok  ', name); };

function server() {
  const files = new Map(); // name -> { size, hash, parts: Map, ready }
  const s = {
    files, boards: {}, log: [], before: () => {}, limit: 100e6, full: false,
    async call(method, p, body) {
      await s.before(method, p);
      if (p.includes('?board=')) { const [to, board] = p.split('?board='); return s.boards[board].call(method, to, body); }
      if (p === '/v1/files/have') { s.log.push(`have ${body.names.length}`); return { files: body.names.filter((x) => files.get(x)?.ready).map((name) => ({ name, size: files.get(name).size, hash: files.get(name).hash })) }; }
      const [, name, end] = /^\/v1\/files\/([^/]+)(\/done)?$/.exec(p);
      const f = files.get(name);
      if (end) { if (f.parts.size !== Math.ceil(f.size / PART)) throw fail('parts-missing'); f.ready = true; return { state: 'ready' }; }
      if (body.size > s.limit) throw fail('file-too-big');
      if (s.full) throw fail('files-full');
      if (!f || (!f.ready && f.hash !== body.hash)) files.set(name, { size: body.size, hash: body.hash, parts: new Map(), ready: false });
      else if (f.hash !== body.hash) throw fail('file-differs');
      return f?.ready ? { state: 'ready' } : { state: 'open', part: PART, have: [...files.get(name).parts.keys()] };
    },
    async raw(method, p, { headers, body }) {
      await s.before(method, p);
      if (p.includes('?board=')) { const [to, board] = p.split('?board='); return s.boards[board].raw(method, to, { headers, body }); }
      const [, name, , part] = /^\/v1\/files\/([^/]+)(\/parts\/(\d+))?$/.exec(p);
      const f = files.get(name);
      if (method === 'PUT') { s.log.push(`put ${name} ${part}`); if (sha(body) !== headers['X-Part-Hash']) throw fail('bad-part'); f.parts.set(Number(part), Buffer.from(body)); return Buffer.alloc(0); }
      const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(headers.Range).map(Number);
      s.log.push(`get ${name} ${a / PART}`);
      return Buffer.concat([...f.parts].sort((x, y) => x[0] - y[0]).map((x) => x[1])).subarray(a, b + 1);
    },
  };
  return s;
}

let pcs = 0;
async function pc(sv, wants) {
  const dir = path.join(root, `pc${++pcs}`);
  await fs.mkdir(dir);
  const me = { dir, known: {}, got: [], wants };
  Object.assign(me, createFiles({ call: sv.call, raw: sv.raw, dir: () => dir, known: me.known, saveKnown: async () => {}, wanted: async () => me.wants, arrived: (x) => me.got.push(x), changed: () => {} }));
  me.put = (name, bytes) => fs.writeFile(path.join(dir, name), bytes);
  me.get = (name) => fs.readFile(path.join(dir, name));
  me.list = async () => (await fs.readdir(dir)).sort();
  return me;
}

const big = crypto.randomBytes(PART * 2 + 12345);
const small = crypto.randomBytes(5000);

await test('names are found in a board, and only whole ones', () => {
  assert.deepEqual([...namesIn('{"file":"abc-12f.png","text":"see abc-99.png here","x":["mz1-0a.webm"],"p":"../a-1.png"}')], ['abc-12f.png', 'mz1-0a.webm']);
});

await test('files go up and arrive the same on another PC', async () => {
  const sv = server();
  const a = await pc(sv, ['a-1.png', 'b-2.mp4', 'missing-3.png']);
  await a.put('a-1.png', small);
  await a.put('b-2.mp4', big);
  await a.put('private-9.png', small); // nothing that syncs uses it
  await a.run();
  assert.deepEqual([...sv.files.keys()].sort(), ['a-1.png', 'b-2.mp4']);
  const b = await pc(sv, ['a-1.png', 'b-2.mp4']);
  await b.run();
  assert.deepEqual(await b.list(), ['a-1.png', 'b-2.mp4']);
  assert.ok((await b.get('b-2.mp4')).equals(big) && (await b.get('a-1.png')).equals(small));
  assert.deepEqual(b.got.sort(), ['a-1.png', 'b-2.mp4']);
  sv.log.length = 0;
  await Promise.all([a.run(), b.run()]);
  assert.deepEqual(sv.log, []); // nothing left, and nothing to ask
});

await test('a transfer that was cut off goes on where it stopped', async () => {
  const sv = server();
  const a = await pc(sv, ['b-2.mp4']);
  await a.put('b-2.mp4', big);
  sv.before = (m, p) => { if (p.endsWith('/parts/2')) throw fail('offline'); };
  await assert.rejects(a.run(), { code: 'offline' });
  sv.before = () => {};
  await a.run();
  assert.deepEqual(sv.log.filter((l) => l.startsWith('put')), ['put b-2.mp4 0', 'put b-2.mp4 1', 'put b-2.mp4 2']);

  const b = await pc(sv, ['b-2.mp4']);
  let gets = 0;
  sv.before = (m) => { if (m === 'GET' && ++gets === 2) throw fail('offline'); };
  await assert.rejects(b.run(), { code: 'offline' });
  assert.deepEqual(await b.list(), ['b-2.mp4.sync.tmp']); // never half a file under its own name
  sv.before = () => {};
  await b.run();
  assert.deepEqual(sv.log.filter((l) => l.startsWith('get')), ['get b-2.mp4 0', 'get b-2.mp4 1', 'get b-2.mp4 2']);
  assert.ok((await b.get('b-2.mp4')).equals(big));
});

await test('a damaged file is never kept', async () => {
  const sv = server();
  const a = await pc(sv, ['b-2.mp4']);
  await a.put('b-2.mp4', big);
  await a.run();
  sv.files.get('b-2.mp4').parts.get(1)[7] ^= 1;
  const b = await pc(sv, ['b-2.mp4']);
  await b.run();
  assert.deepEqual([await b.list(), b.status().problems], [[], { 'bad-file': 1 }]);
});

await test('one file that can\'t go does not stop the others', async () => {
  const sv = server();
  sv.limit = PART;
  const a = await pc(sv, ['b-2.mp4', 'a-1.png']);
  await a.put('b-2.mp4', big);
  await a.put('a-1.png', small);
  await a.run();
  assert.deepEqual([[...sv.files.keys()], a.status().problems], [['a-1.png'], { 'file-too-big': 1 }]);
});

await test('with the space full, files still come in', async () => {
  const sv = server();
  const a = await pc(sv, ['a-1.png']);
  await a.put('a-1.png', small);
  await a.run();
  sv.full = true;
  const b = await pc(sv, ['c-1.png', 'c-2.png', 'c-3.png', 'a-1.png']);
  for (const x of ['c-1.png', 'c-2.png', 'c-3.png']) await b.put(x, small);
  await b.run();
  assert.deepEqual(b.status().problems, { 'files-full': 3 });
  assert.ok((await b.get('a-1.png')).equals(small));
});

await test('a new picture does not wait for a long video, and joins a run that is going on', async () => {
  const sv = server();
  const a = await pc(sv, ['b-2.mp4']);
  await a.put('b-2.mp4', big);
  let go;
  const hold = new Promise((r) => { go = r; });
  sv.before = (m, p) => (p.endsWith('b-2.mp4/parts/1') ? hold : null);
  const run = a.run();
  await new Promise((r) => { setTimeout(r, 300); });
  a.wants.push('n-1.png');
  await a.put('n-1.png', small);
  a.run();
  await new Promise((r) => { setTimeout(r, 300); });
  assert.ok(sv.files.get('n-1.png').ready && !sv.files.get('b-2.mp4').ready);
  assert.deepEqual([a.status().up, a.status().down], [1, 0]);
  go();
  await run;
  assert.ok(sv.files.get('b-2.mp4').ready);
  assert.deepEqual(a.status(), { up: 0, down: 0, problems: {} });
});

await test('two long videos go one after the other', async () => {
  const sv = server();
  const a = await pc(sv, ['b-2.mp4', 'b-3.mp4', 'a-1.png']);
  for (const x of ['b-2.mp4', 'b-3.mp4']) await a.put(x, big);
  await a.put('a-1.png', small);
  let now = 0;
  let most = 0;
  sv.before = async (m, p) => { if (m !== 'PUT' || p.includes('a-1')) return; most = Math.max(most, ++now); await new Promise((r) => { setTimeout(r, 20); }); now--; };
  await a.run();
  assert.equal([...sv.files.values()].filter((f) => f.ready).length, 3);
  assert.equal(most, 1);
});

await test('a file that is still being written is not finished on the server', async () => {
  const sv = server();
  const a = await pc(sv, ['b-2.mp4']);
  await a.put('b-2.mp4', big);
  let once = false;
  sv.before = async (m, p) => { if (once || !p.endsWith('/parts/1')) return; once = true; await a.put('b-2.mp4', Buffer.concat([big, small])); };
  await a.run();
  assert.ok(!sv.files.get('b-2.mp4').ready);
  assert.deepEqual(a.status().problems, { changed: 1 });
  a.forget();
  await a.run();
  assert.ok(sv.files.get('b-2.mp4').ready);
});

await test('a file that is too big is not read again and again', async () => {
  const sv = server();
  sv.limit = 100;
  const a = await pc(sv, ['a-1.png']);
  await a.put('a-1.png', small);
  let starts = 0;
  sv.before = (m, p) => { if (p === '/v1/files/a-1.png') starts++; };
  await a.run();
  await a.run();
  assert.deepEqual([starts, a.status().problems], [1, { 'file-too-big': 1 }]);
  a.forget();
  await a.run();
  assert.equal(starts, 2);
});

await test('a busy server is asked again, and stop ends a run at once', async () => {
  const sv = server();
  const a = await pc(sv, ['a-1.png']);
  await a.put('a-1.png', small);
  let tries = 0;
  sv.before = (m) => { if (m === 'PUT' && ++tries < 2) throw fail('busy', { retryAfter: 0.05 }); };
  await a.run();
  assert.equal(tries, 2);

  const b = await pc(sv, ['b-2.mp4']);
  await b.put('b-2.mp4', small);
  sv.before = (m) => { if (m === 'PUT') throw fail('busy', { retryAfter: 60 }); };
  const run = b.run();
  setTimeout(() => b.stop(), 100);
  const t = Date.now();
  await assert.rejects(run, { code: 'stopped' });
  assert.ok(Date.now() - t < 2000);
});

await test('what the server lost is sent again, and leftovers of unused files go', async () => {
  const sv = server();
  const a = await pc(sv, ['a-1.png']);
  await a.put('a-1.png', small);
  await a.put('old-1.mp4.sync.tmp', small);
  await a.run();
  assert.deepEqual(await a.list(), ['a-1.png']);
  sv.files.clear();
  a.known['a-1.png'] -= 25 * 3600_000;
  await a.run();
  assert.ok(sv.files.get('a-1.png').ready);
});

await test('files on someone else\'s board go to its owner, and are loaded only once', async () => {
  const owner = server();
  const mine = server();
  mine.boards = { b1: owner, b2: owner };
  const e = await pc(mine, ['own-1.png', { name: 'pic-1.png', board: 'b1', up: true }]);
  await e.put('own-1.png', small); await e.put('pic-1.png', small);
  await e.run();
  assert.deepEqual([[...mine.files.keys()], [...owner.files.keys()], Object.keys(e.known).sort()], [['own-1.png'], ['pic-1.png'], ['b1/pic-1.png', 'own-1.png']]);

  // Someone who can only view it: gets the file once, also with it on two boards, and never sends one.
  const v = await pc(mine, [{ name: 'pic-1.png', board: 'b1', up: false }, { name: 'pic-1.png', board: 'b2', up: false }, { name: 'odd-1.png', board: 'b1', up: false }, 'gone-1.png']);
  await v.put('odd-1.png', small);
  owner.log.length = 0;
  await v.run();
  assert.ok((await v.get('pic-1.png')).equals(small));
  assert.deepEqual([owner.log.filter((l) => l.startsWith('get')), owner.log.filter((l) => l.startsWith('put')), [...owner.files.keys()]], [['get pic-1.png 0'], [], ['pic-1.png']]);

  // Used on a board of their own too: then it also goes to their own account.
  e.wants.push('pic-1.png');
  await e.run();
  assert.ok(mine.files.get('pic-1.png').ready);

  // Their space is full, but the owner's isn't.
  mine.full = true;
  e.wants.push('own-2.png', { name: 'pic-2.png', board: 'b1', up: true });
  await e.put('own-2.png', small); await e.put('pic-2.png', small);
  await e.run();
  assert.deepEqual([owner.files.has('pic-2.png'), e.status().problems], [true, { 'files-full': 1 }]);

  // News of a file there: it's asked for again.
  v.wants.push({ name: 'late-1.png', board: 'b1', up: false });
  await v.run();
  owner.files.set('late-1.png', { ...owner.files.get('pic-1.png') });
  await v.run();
  assert.equal((await v.list()).includes('late-1.png'), false);
  v.heard();
  await v.run();
  assert.equal((await v.list()).includes('late-1.png'), true);
});

await test('a board that was taken back stops nothing, and a name in other letters replaces nothing', async () => {
  const mine = server();
  const owner = server();
  mine.boards = { b1: owner, gone: { call: async () => { throw fail('no-board'); } } };
  const x = await pc(mine, [{ name: 'a-9.png', board: 'gone', up: true }, 'own-1.png', { name: 'ABC-1.png', board: 'b1', up: true }]);
  await x.put('a-9.png', small); await x.put('own-1.png', small); await x.put('abc-1.png', small);
  owner.files.set('ABC-1.png', { size: 3, hash: sha(Buffer.from('bad')), parts: new Map([[0, Buffer.from('bad')]]), ready: true });
  await x.run();
  assert.deepEqual([[...mine.files.keys()], (await x.get('abc-1.png')).equals(small), owner.log.filter((l) => l.startsWith('get'))], [['own-1.png'], true, []]);
});

await fs.rm(root, { recursive: true, force: true });
console.log(`${n} tests passed`);
