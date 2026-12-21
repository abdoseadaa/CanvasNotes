// Tests for locked boards and version history, without Electron:
//   node tools/test-protect.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const C = require('../main/protect/crypto.js');
const H = require('../main/protect/history.js');
const { createBoardStore } = require('../main/board-store.js');

const fsp = fs.promises;
const SECRET = 'zebra-secret-text';
const FAST = { name: 'scrypt', N: 1024, r: 8, p: 1 };
const T0 = new Date(2026, 4, 10, 12, 0, 0).getTime();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-protect-'));
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));

let count = 0;
async function test(name, fn) {
  try { await fn(); count++; console.log(`ok   ${name}`); } catch (err) { console.error(`FAIL ${name}\n`, err); process.exitCode = 1; }
}

let n = 0;
/** A store on its own empty library, with a clock the test moves. */
function lib(over = {}) {
  const LIB = path.join(root, `lib${++n}`);
  const paths = { LIB, BOARDS: path.join(LIB, 'boards'), MEDIA: path.join(LIB, 'media') };
  fs.mkdirSync(paths.BOARDS, { recursive: true });
  fs.mkdirSync(paths.MEDIA, { recursive: true });
  const clock = { t: T0 };
  const hook = { write: null };
  const written = [];
  const writeAtomic = async (file, data) => {
    if (hook.write) await hook.write(file, data);
    written.push(Buffer.from(data));
    await fsp.writeFile(`${file}.tmp`, data);
    await fsp.rename(`${file}.tmp`, file);
  };
  const make = () => createBoardStore({ paths, writeAtomic, validId: (id) => /^[\w-]{1,64}$/.test(id), now: () => clock.t, kdf: FAST, ...over });
  const store = make();
  const file = (id) => path.join(paths.BOARDS, `${id}.json`);
  const hist = (id) => path.join(LIB, 'history', id);
  const versions = (id) => (fs.existsSync(hist(id)) ? fs.readdirSync(hist(id)) : []);
  return { LIB, paths, clock, store, make, file, hist, versions, hook, written };
}
const board = (id, text, more = {}) => ({ id, title: 'My board', mode: 'tidy', createdAt: T0 - H.DAY * 9, updatedAt: T0, items: [{ id: `${id}-a`, type: 'text', text }], ...more });

/** Every file under dir, also gunzipped where that works, must be free of the text. */
function assertNowhere(dir, text) {
  const zlib = require('zlib');
  for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const f = path.join(e.parentPath, e.name);
    const buf = fs.readFileSync(f);
    assert.ok(!buf.includes(text), `plain text in ${f}`);
    for (let i = buf.indexOf(Buffer.from([0x1f, 0x8b, 8])); i >= 0; i = buf.indexOf(Buffer.from([0x1f, 0x8b, 8]), i + 1)) {
      try { assert.ok(!zlib.gunzipSync(buf.subarray(i)).includes(text), `gzipped plain text in ${f}`); } catch (err) { if (err.code === 'ERR_ASSERTION') throw err; }
    }
  }
}

// ---------- crypto ----------

await test('seal and open, with a fresh IV each time', async () => {
  const s = await C.newKey('pässword', FAST);
  const b = board('x', SECRET);
  const one = C.sealBoard(b, s);
  const two = C.sealBoard(b, s);
  assert.deepEqual(C.openBoard(one, s.key), b);
  assert.notEqual(one.locked.iv, two.locked.iv);
  assert.ok(!JSON.stringify(one).includes(SECRET));
  assert.deepEqual(Object.keys(one), ['id', 'title', 'updatedAt', 'locked']);
  // Composed and decomposed letters are the same password.
  assert.deepEqual(C.openBoard(one, await C.deriveKey('pa\u0308ssword', s.salt, s.kdf)), b);
});

await test('wrong password, changed data and swapped boards all fail', async () => {
  const s = await C.newKey('right', FAST);
  const e = C.sealBoard(board('x', SECRET), s);
  const wrong = await C.deriveKey('wrong', s.salt, s.kdf);
  assert.throws(() => C.openBoard(e, wrong));
  assert.throws(() => C.openBoard({ ...e, id: 'y' }, s.key));
  const data = Buffer.from(e.locked.data, 'base64');
  data[5] ^= 1;
  assert.throws(() => C.openBoard({ ...e, locked: { ...e.locked, data: data.toString('base64') } }, s.key));
  assert.throws(() => C.openBoard({ ...e, locked: { ...e.locked, tag: e.locked.tag.slice(0, 8) } }, s.key));
});

await test('unreasonable key settings in a file are refused', async () => {
  const salt = Buffer.alloc(16).toString('base64');
  for (const k of [null, { name: 'scrypt', N: 2 ** 30, r: 8, p: 1 }, { name: 'scrypt', N: 1000, r: 8, p: 1 }, { name: 'md5', N: 1024, r: 8, p: 1 }]) await assert.rejects(C.deriveKey('a', salt, k));
  await assert.rejects(C.deriveKey('a', 'AAAA', FAST));
  assert.ok(C.validKdf(C.KDF));
});

await test('note text can\'t look like a locked file', () => {
  const tricky = { id: 'x', title: '"locked":{"v":1', items: [{ text: '"locked":{"v":1,"salt":"AAAA"', locked: true }] };
  assert.equal(C.peekText(JSON.stringify(tricky)).locked, false);
});

await test('the wait after wrong passwords grows to a minute', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 7, 20].map(C.retryDelay), [0, 1, 2, 4, 8, 60, 60]);
});

// ---------- thinning ----------

await test('thinning: all for a day, hourly for a week, daily for 90 days', () => {
  const now = T0;
  const times = [];
  for (let t = now - 100 * H.DAY; t <= now; t += 10 * 60000) times.push(t);
  const drop = new Set(H.thin(times, now));
  const kept = times.filter((t) => !drop.has(t));
  const between = (a, b) => kept.filter((t) => now - t > a && now - t <= b);
  assert.equal(between(-1, H.DAY).length, 145);
  assert.ok(Math.abs(between(H.DAY, 7 * H.DAY).length - 144) <= 1);
  assert.ok(Math.abs(between(7 * H.DAY, 90 * H.DAY).length - 83) <= 2);
  assert.equal(between(90 * H.DAY, Infinity).length, 0);
  assert.deepEqual(H.thin(kept, now), [], 'thinning again changes nothing');
  assert.deepEqual(H.thin([], now), []);
});

await test('thinning keeps the last version of each hour', () => {
  const h = Math.floor((T0 - 3 * H.DAY) / H.HOUR) * H.HOUR;
  assert.deepEqual(H.thin([h + 1, h + 2, h + 3], T0).sort(), [h + 1, h + 2]);
});

await test('the size cap removes the oldest first and newest versions last', () => {
  const f = (id, t, size = 10) => ({ id, t, size });
  const files = [f('a', 1), f('a', 5), f('b', 2), f('b', 3), f('c', 0)];
  assert.deepEqual(H.overCap(files, 50), []);
  assert.deepEqual(H.overCap(files, 30).map((x) => x.t), [1, 2]);
  assert.deepEqual(H.overCap(files, 10).map((x) => x.t), [1, 2, 0, 3]);
});

await test('what changed', () => {
  const a = { title: 'A', items: [{ id: '1', type: 'text', text: 'one', x: 0 }, { id: '2', type: 'text', text: 'two' }, { id: '3', type: 'text', text: 'three' }, { id: '9', type: 'text', text: '' }] };
  const b = { title: 'A', items: [{ id: '1', type: 'text', text: 'one', x: 5, h: 9 }, { id: '2', type: 'text', text: 'TWO' }, { id: '4', type: 'text', text: 'four' }] };
  assert.deepEqual(H.diff(a, b), { added: 1, removed: 1, edited: 1, moved: 1, title: false, look: false });
  assert.equal(H.contentHash({ title: 'A', items: [{ id: '1', h: 4 }], view: 1 }), H.contentHash({ title: 'A', items: [{ id: '1', h: 9 }], view: 2 }));
});

await test('copies get new ids and keep references', () => {
  const c = H.freshIds({ items: [{ id: 'a', type: 'text' }, { id: 'arr', type: 'arrow', from: { id: 'a' }, to: { x: 1, y: 2 } }], extra: { pins: { a: 1 } } });
  assert.notEqual(c.items[0].id, 'a');
  assert.equal(c.items[1].from.id, c.items[0].id);
  assert.equal(c.extra.pins[c.items[0].id], 1);
});

// ---------- history in the store ----------

await test('versions keep the content before new edits, at most every 10 minutes', async () => {
  const L = lib();
  await L.store.save(board('b', 'one', { createdAt: T0 }));
  L.clock.t += 60000;
  await L.store.save(board('b', 'two', { createdAt: T0, updatedAt: L.clock.t }));
  assert.equal(L.versions('b').length, 0, 'a new board waits its first 10 minutes');
  L.clock.t += 11 * 60000;
  await L.store.save(board('b', 'three', { createdAt: T0, updatedAt: L.clock.t }));
  assert.equal(L.versions('b').length, 1);
  for (let i = 0; i < 30; i++) { L.clock.t += 20000; await L.store.save(board('b', `edit ${i}`, { createdAt: T0, updatedAt: L.clock.t })); }
  assert.equal(L.versions('b').length, 2);
  const list = await L.store.listVersions('b');
  assert.equal((await L.store.getVersion('b', list[1].t)).board.items[0].text, 'two');
  assert.equal(list[1].t, T0 + 60000, 'the time is when that content was saved');
});

await test('no version when the content is the same', async () => {
  const L = lib();
  await L.store.save(board('b', 'same'));
  for (let i = 0; i < 5; i++) { L.clock.t += 20 * 60000; await L.store.save({ ...board('b', 'same'), updatedAt: L.clock.t, view: { x: i } }); }
  assert.equal(L.versions('b').length, 1);
  assert.equal(await L.store.opened('b'), null);
});

await test('opening keeps one version a day, also after a restart', async () => {
  const L = lib();
  await L.store.save(board('b', 'one'));
  assert.ok(await L.store.opened('b'));
  assert.equal(await L.make().opened('b'), null);
  await L.store.save(board('b', 'two', { updatedAt: T0 + 5 }));
  L.clock.t += H.DAY;
  assert.ok(await L.make().opened('b'));
  assert.equal(L.versions('b').length, 2);
});

await test('restore keeps the current state first', async () => {
  const L = lib();
  await L.store.save(board('b', 'one'));
  await L.store.opened('b');
  L.clock.t += 60000;
  await L.store.save(board('b', 'two', { updatedAt: L.clock.t }));
  const [v] = await L.store.listVersions('b');
  const c = await L.store.restoreVersion('b', v.t);
  assert.equal(c.items[0].text, 'one');
  const list = await L.store.listVersions('b');
  assert.equal(list[0].why, 'restore');
  assert.equal((await L.store.getVersion('b', list[0].t)).board.items[0].text, 'two');
});

await test('a failing history never stops a save', async () => {
  const L = lib();
  await L.store.save(board('b', 'one'));
  L.hook.write = (f) => { if (f.includes('history')) throw new Error('disk full'); };
  L.clock.t += 20 * 60000;
  const err = console.error;
  console.error = () => {};
  try { await L.store.save(board('b', 'two')); } finally { console.error = err; }
  assert.equal((await L.store.load('b')).items[0].text, 'two');
});

await test('media used by a version, the trash or a template stays', async () => {
  const L = lib();
  const media = ['a1-b1.png', 'a2-b2.png', 'a3-b3.png', 'a4-b4.png', 'a5-b5.png'];
  media.forEach((m) => fs.writeFileSync(path.join(L.paths.MEDIA, m), 'x'));
  const img = (id, file) => ({ id, type: 'image', file });
  // Board "keep" used a1 only in an older version.
  await L.store.save(board('keep', 'x', { items: [img('i', media[0])] }));
  await L.store.opened('keep');
  await L.store.save(board('keep', 'y', { updatedAt: T0 + 1 }));
  fs.mkdirSync(path.join(L.LIB, 'trash'));
  fs.writeFileSync(path.join(L.LIB, 'trash', 't.json'), JSON.stringify(board('t', '', { items: [img('i', media[1])] })));
  fs.writeFileSync(path.join(L.LIB, 'library.json'), JSON.stringify({ settings: { templates: [{ items: [img('i', media[2])] }] } }));
  // "gone" uses the first four now and a5 only in a version.
  await L.store.save(board('gone', '', { items: [img('p', media[4]), img('q', '../../evil.png')] }));
  await L.store.opened('gone');
  await L.store.save(board('gone', '', { updatedAt: T0 + 1, items: media.slice(0, 4).map((m, i) => img(`i${i}`, m)) }));
  await L.store.removeForever('gone');
  assert.deepEqual(fs.readdirSync(L.paths.MEDIA).sort(), media.slice(0, 3));
  assert.ok(!fs.existsSync(L.hist('gone')));
  assert.ok(fs.existsSync(L.hist('keep')));
  fs.rmSync(path.join(L.paths.MEDIA, media[0]));
  const [v] = await L.store.listVersions('keep');
  assert.deepEqual((await L.store.getVersion('keep', v.t)).missing, [media[0]]);
});

// ---------- passwords in the store ----------

async function lockedLib(over) {
  const L = lib(over);
  await L.store.save(board('b', SECRET, { items: [{ id: 'i', type: 'text', text: SECRET }, { id: 'm', type: 'image', file: 'aa-bb.png' }] }));
  await L.store.opened('b');
  fs.writeFileSync(`${L.file('b')}.tmp`, JSON.stringify(board('b', SECRET)));
  L.written.length = 0;
  L.set = await L.store.setPassword('b', 'pw-one');
  return L;
}

await test('locking leaves no plain text: file, versions, .tmp', async () => {
  const L = await lockedLib();
  assert.ok(L.set.ok && L.set.clean);
  assertNowhere(L.LIB, SECRET);
  assert.ok(L.written.every((b) => !b.includes(SECRET)));
  const raw = JSON.parse(fs.readFileSync(L.file('b'), 'utf8'));
  assert.deepEqual(Object.keys(raw), ['id', 'title', 'updatedAt', 'locked']);
  assert.deepEqual(raw.locked.media, ['aa-bb.png']);
});

await test('saves and versions stay encrypted while it\'s open', async () => {
  const L = await lockedLib();
  const b = await L.store.load('b');
  assert.equal(b.locked, L.set.pass);
  for (let i = 0; i < 4; i++) {
    L.clock.t += 15 * 60000;
    b.items[0].text = `${SECRET} ${i}`;
    b.updatedAt = L.clock.t;
    await L.store.save(b);
  }
  assert.ok(L.versions('b').length >= 3 && L.versions('b').every((f) => f.endsWith('.lock.v')));
  assertNowhere(L.LIB, SECRET);
  const list = await L.store.listVersions('b');
  assert.equal((await L.store.getVersion('b', list[0].t)).board.items[0].text, `${SECRET} 2`);
});

await test('a locked board gives no notes and refuses every save', async () => {
  const L = await lockedLib();
  const open = await L.store.load('b');
  await L.store.lock('b');
  const before = fs.readFileSync(L.file('b'));
  const stub = await L.store.load('b');
  assert.deepEqual(Object.keys(stub).sort(), ['id', 'locked', 'title', 'updatedAt']);
  const refused = (b) => assert.rejects(L.store.save(b), /board-locked/);
  await refused(open); // loaded before it was locked
  await refused({ ...stub, items: [] }); // a caller that adds to what it got
  await refused(board('b', 'overwrite')); // a plain board of the same id
  assert.equal((await L.store.unlock('b', 'pw-one')).ok, true);
  await refused(open);
  await refused({ ...stub, items: [] });
  await refused(board('b', 'overwrite'));
  await assert.rejects(L.store.save({ id: 'b', locked: 'x' }), /Invalid/);
  assert.deepEqual(fs.readFileSync(L.file('b')), before);
  assert.equal(await L.store.listVersions('b').then((l) => l.length), 0);
});

await test('locked on another PC while open here as plain: not overwritten', async () => {
  const L = lib();
  await L.store.save(board('b', 'here'));
  const mine = await L.store.load('b');
  const other = await C.newKey('theirs', FAST);
  fs.writeFileSync(L.file('b'), JSON.stringify(C.sealBoard(board('b', 'there'), other)));
  await assert.rejects(L.store.save(mine), /board-locked/);
  assert.ok(C.peekText(fs.readFileSync(L.file('b'), 'utf8')).locked);
});

await test('wrong passwords wait longer each time', async () => {
  const L = await lockedLib();
  await L.store.lock();
  const r1 = await L.store.unlock('b', 'nope');
  assert.deepEqual([r1.ok, r1.code, r1.wait], [false, 'wrong', 1]);
  assert.equal((await L.store.unlock('b', 'pw-one')).code, 'wait', 'even the right one has to wait');
  L.clock.t += 1000;
  assert.equal((await L.store.unlock('b', 'nope')).wait, 2);
  L.clock.t += 2000;
  assert.equal((await L.store.unlock('b', 'nope')).wait, 4);
  L.clock.t += 4000;
  assert.equal((await L.store.unlock('b', 'pw-one')).ok, true);
});

await test('changing the password converts the versions', async () => {
  const L = await lockedLib();
  const b = await L.store.load('b');
  L.clock.t += 15 * 60000;
  await L.store.save({ ...b, updatedAt: L.clock.t, items: [{ id: 'i', type: 'text', text: 'later' }] });
  assert.equal(L.versions('b').length, 1);
  assert.equal((await L.store.changePassword('b', 'bad', 'pw-two')).code, 'wrong');
  L.clock.t += 5000;
  const r = await L.store.changePassword('b', 'pw-one', 'pw-two');
  assert.ok(r.ok && r.pass && r.pass !== b.locked);
  await assert.rejects(L.store.save(b), /board-locked/);
  assertNowhere(L.LIB, SECRET);
  const S = L.make();
  await S.checkLocked('b');
  assert.equal((await S.unlock('b', 'pw-one')).code, 'wrong');
  L.clock.t += 1000;
  assert.ok((await S.unlock('b', 'pw-two')).ok);
  const [v] = await S.listVersions('b');
  assert.equal((await S.getVersion('b', v.t)).board.items[0].text, SECRET);
  assert.equal((await S.load('b')).items[0].text, 'later');
});

await test('changing it while the board is closed leaves it closed', async () => {
  const L = await lockedLib();
  await L.store.lock();
  const r = await L.store.changePassword('b', 'pw-one', 'pw-two');
  assert.deepEqual([r.ok, r.pass], [true, null]);
  assert.equal((await L.store.load('b')).locked, 'closed');
});

await test('removing the password gives readable files back, versions too', async () => {
  const L = await lockedLib();
  const b = await L.store.load('b');
  L.clock.t += 15 * 60000;
  await L.store.save({ ...b, updatedAt: L.clock.t });
  assert.equal((await L.store.removePassword('b', 'pw-one')).ok, true);
  assert.equal(L.store.isLocked('b'), false);
  const back = await L.store.load('b');
  assert.equal(back.locked, undefined);
  assert.equal(back.items[0].text, SECRET);
  assert.ok(L.versions('b').length && L.versions('b').every((f) => !f.includes('lock')));
  assert.equal((await L.store.listVersions('b')).length, L.versions('b').length);
  await L.store.save(back);
});

await test('a crash while locking is cleaned up at the next start', async () => {
  const L = lib();
  await L.store.save(board('b', SECRET));
  await L.store.opened('b');
  const keep = path.join(L.LIB, 'copy');
  fs.cpSync(L.hist('b'), keep, { recursive: true });
  await L.store.setPassword('b', 'pw');
  // As if it had stopped right after the encrypted file was written:
  fs.cpSync(keep, L.hist('b'), { recursive: true });
  fs.rmSync(keep, { recursive: true });
  fs.writeFileSync(`${L.file('b')}.tmp`, JSON.stringify(board('b', SECRET)));
  await L.make().recover();
  assertNowhere(L.LIB, SECRET);
});

for (const [name, next] of [['changing', 'pw-two'], ['removing', null]]) {
  for (const after of [false, true]) {
    await test(`a crash while ${name} the password, ${after ? 'after' : 'before'} the board file is written`, async () => {
      const L = await lockedLib();
      const b = await L.store.load('b');
      L.clock.t += 15 * 60000;
      await L.store.save({ ...b, updatedAt: L.clock.t });
      const s0 = JSON.parse(fs.readFileSync(L.file('b'), 'utf8'));
      const old = path.join(root, `old${n}`);
      fs.cpSync(L.hist('b'), old, { recursive: true });
      await (next ? L.store.changePassword('b', 'pw-one', next) : L.store.removePassword('b', 'pw-one'));
      fs.renameSync(L.hist('b'), `${L.hist('b')}.next`);
      fs.cpSync(old, L.hist('b'), { recursive: true });
      if (!after) fs.writeFileSync(L.file('b'), JSON.stringify(s0));
      const S = L.make();
      await S.checkLocked('b');
      await S.recover();
      assert.ok(!fs.existsSync(`${L.hist('b')}.next`));
      if (!after) assertNowhere(L.LIB, SECRET);
      if (!after || next) assert.ok((await S.unlock('b', after ? next : 'pw-one')).ok);
      const [v] = await S.listVersions('b');
      assert.equal((await S.getVersion('b', v.t)).board.items[0].text, SECRET);
    });
  }
}

await test('if the board file can\'t be written, locking changes nothing', async () => {
  const L = lib();
  await L.store.save(board('b', SECRET));
  await L.store.opened('b');
  L.hook.write = () => { throw new Error('disk full'); };
  await assert.rejects(L.store.setPassword('b', 'pw'));
  L.hook.write = null;
  assert.equal((await L.store.load('b')).items[0].text, SECRET);
  assert.equal(L.versions('b').length, 1);
  await L.store.save(board('b', 'still saves'));
});

await test('saves racing with locking never end up as plain text', async () => {
  const L = lib();
  await L.store.save(board('b', SECRET));
  const jobs = [L.store.save(board('b', `${SECRET} 1`)), L.store.setPassword('b', 'pw'), L.store.save(board('b', `${SECRET} 2`)), L.store.lock('b'), L.store.save(board('b', `${SECRET} 3`))];
  const res = await Promise.allSettled(jobs);
  assert.deepEqual(res.map((r) => r.status), ['fulfilled', 'fulfilled', 'rejected', 'fulfilled', 'rejected']);
  assertNowhere(L.LIB, SECRET);
  assert.ok((await L.store.unlock('b', 'pw')).ok);
  assert.equal((await L.store.load('b')).items[0].text, `${SECRET} 1`);
});

await test('a copy of a locked version has the same password', async () => {
  const L = await lockedLib();
  const b = await L.store.load('b');
  L.clock.t += 15 * 60000;
  await L.store.save({ ...b, updatedAt: L.clock.t });
  const [v] = await L.store.listVersions('b');
  const meta = await L.store.copyVersion('b', v.t);
  assert.equal(meta.locked, true);
  assertNowhere(L.LIB, SECRET);
  assert.equal((await L.store.load(meta.id)).items[0].text, SECRET);
  await L.store.lock();
  assert.ok((await L.store.unlock(meta.id, 'pw-one')).ok);
  assert.equal((await L.store.load(meta.id)).items[0].text, SECRET);
  assert.equal((await L.store.load('b')).locked, 'closed');
});

await test('media of a closed locked board is known, so deleting others keeps it', async () => {
  const L = await lockedLib();
  fs.writeFileSync(path.join(L.paths.MEDIA, 'aa-bb.png'), 'x');
  await L.store.save(board('c', '', { items: [{ id: 'z', type: 'image', file: 'aa-bb.png' }] }));
  await L.store.lock();
  await L.store.removeForever('c');
  assert.ok(fs.existsSync(path.join(L.paths.MEDIA, 'aa-bb.png')));
  await L.store.removeForever('b');
  assert.ok(!fs.existsSync(path.join(L.paths.MEDIA, 'aa-bb.png')));
  assert.ok(!fs.existsSync(L.file('b')));
});

console.log(process.exitCode ? 'Some tests failed' : `${count} tests passed`);
