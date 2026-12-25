// Tests for src/js/request-rows.js: node tools/test-request-rows.mjs
import assert from 'node:assert/strict';
import { readAnswer, listsIn, tableOf, tableForChart, suggest, linkDb, fillDb, fillText, columnName, keysIn } from '../src/js/request-rows.js';
import { newDb, normalizeDb, valueText, newRow } from '../src/js/db-model.js';
import { defaultConfig, buildModel, pickData } from '../src/js/chart-data.js';

let n = 0;
const test = (name, fn) => { try { fn(); n++; } catch (err) { console.error(`FAIL ${name}\n`, err); process.exitCode = 1; } };
const best = (root) => tableOf(root, listsIn(root)[0].key);
const kinds = (t) => Object.fromEntries(t.cols.map((c) => [c.id, c.kind]));
const make = (root, over = {}) => { const [l] = listsIn(root); const t = tableOf(root, l.key); const s = suggest(t); return normalizeDb({ type: 'db', ...linkDb(null, t, { request: 'r1', list: l.key, ...s, ...over }) }); };
const refill = (db, root) => fillDb(db, db.link, tableOf(root, db.link.list));
const cell = (db, row, name) => { const f = db.fields.find((x) => x.name === name); return valueText(f, db.rows[row].v[f.id], true); };

const users = { page: 1, total: 4, data: [
  { id: 1, name: 'Mona', address: { city: 'Cairo', zip: '01234' }, tags: ['a', 'b, c'], active: true, balance: '12.50', role: 'admin', createdAt: '2026-01-05T10:00:00Z', site: 'https://a.co' },
  { id: 2, name: 'Omar', address: { city: 'Giza', zip: '01235' }, tags: [], active: false, balance: '8.00', role: 'user', createdAt: '2026-02-05T10:00:00Z', site: null },
  { id: 3, name: 'Lina', address: { city: 'Cairo', zip: '01236' }, tags: ['a'], active: true, balance: '3.25', role: 'user', createdAt: '2026-03-05T10:00:00Z', site: 'https://c.co' },
  { id: 4, name: 'Sam', address: { city: 'Luxor', zip: '01237' }, tags: ['a'], active: true, balance: '3.25', role: 'user', createdAt: '2026-03-06T10:00:00Z', site: 'https://c.co' }] };

test('finds the list inside a wrapper, and what its columns hold', () => {
  assert.equal(listsIn(users)[0].key, 'objects:["data"]');
  assert.deepEqual(kinds(best(users)), { id: 'text', name: 'text', 'address.city': 'text', 'address.zip': 'text', tags: 'tags', active: 'check', balance: 'number', role: 'select', createdAt: 'date', site: 'url' });
});
test('names', () => { assert.deepEqual(['created_at', 'createdAt', 'address.city', 'userID', 'id', 'SKU'].map(columnName), ['Created at', 'Created at', 'Address city', 'User ID', 'ID', 'SKU']); });
test('ids too long for a number keep every digit', () => { const t = best(readAnswer('[{"id":9007199254740993,"n":1.5},{"id":9007199254740995,"n":2}]')); assert.deepEqual(t.rows.map((r) => r[0]), ['9007199254740993', '9007199254740995']); });
test('columns side by side (weather)', () => {
  const root = { latitude: 30, hourly_units: { time: 'iso8601' }, hourly: { time: ['2026-12-25T00:00', '2026-12-25T01:00', '2026-12-25T02:00'], temperature_2m: [12.1, 11.8, 11] } };
  assert.equal(listsIn(root)[0].key, 'columns:["hourly"]');
  const t = tableForChart(best(root));
  assert.deepEqual(t.rows[1], ['2026-12-25 01:00', '11.8']);
  const cfg = defaultConfig(t);
  assert.equal(cfg.kind, 'line');
  assert.deepEqual(buildModel({ type: 'chart', table: 'x', ...cfg, data: pickData(cfg, t) }).labels, ['00:00', '01:00', '02:00']);
});
test('newest first still draws in order', () => { const t = tableForChart(best([['2026-01-02T10:00', 2], ['2026-01-02T09:00', 1], ['2026-01-01T09:00', 0]])); const cfg = defaultConfig(t); assert.deepEqual(buildModel({ table: 'x', ...cfg, data: pickData(cfg, t) }).series[0].values, [0, 1, 2]); });
test('rates by name', () => { const root = { base: 'USD', date: '2026-12-25', rates: { EGP: 47.2, EUR: 0.9, GBP: 0.8 } }; const t = best(root); assert.deepEqual(t.rows[0], ['EGP', 47.2]); });
test('objects by name (prices)', () => { const t = best({ bitcoin: { usd: 1 }, ethereum: { usd: 2 } }); assert.deepEqual(t.rows, [['bitcoin', 1], ['ethereum', 2]]); });
test('pairs of time and value', () => { const t = best({ prices: [[1711843200000, 69702.3], [1711929600000, 71246.9]] }); assert.deepEqual(kinds(t), { 'Column 1': 'date', 'Column 2': 'number' }); });
test('a header row in lists of lists', () => { const t = best([['name', 'n'], ['a', 1], ['b', 2]]); assert.deepEqual(t.cols.map((c) => c.id), ['name', 'n']); assert.equal(t.rows.length, 2); });
test('a list after a page object', () => { assert.equal(listsIn([{ page: 1 }, [{ a: 1 }, { a: 2 }]])[0].key, 'objects:[1]'); });
test('one record is a row', () => { const t = best({ name: 'x', stars: 5, owner: { login: 'me' } }); assert.equal(t.rows.length, 1); assert.deepEqual(t.rows[0], ['x', 5, 'me']); });
test('CSV and lines of JSON', () => {
  assert.deepEqual(best(readAnswer('name,n\r\n"a, ""b""",1\r\nc,2\r\n', 'text/csv')).rows, [['a, "b"', 1], ['c', 2]]);
  assert.equal(best(readAnswer('{"a":1}\n{"a":2}\n')).rows.length, 2);
  assert.equal(readAnswer('Hello, world\nThis is, well, text', 'text/plain'), null);
  assert.equal(readAnswer('<p>a,b</p>\n<p>c,d</p>', 'text/html'), null);
  assert.equal(readAnswer('{"a":', 'application/json'), null);
});
test('days stay days in every time zone', () => { assert.deepEqual(best([{ d: '2026-01-05T00:00:00.000Z' }, { d: '2026-01-06T00:00:00Z' }]).rows.map((r) => r[0]), ['2026-01-05', '2026-01-06']); });
test('a new database', () => {
  const db = make(users);
  assert.deepEqual(refill(db, users), { added: 4, changed: 0, removed: 0, over: 0 });
  assert.equal(db.fields[0].name, 'Name');
  assert.equal(db.link.key, 'id');
  assert.equal(cell(db, 0, 'Tags'), 'a, b, c');
  assert.equal(db.fields.find((f) => f.name === 'Tags').options.length, 2);
  assert.equal(cell(db, 0, 'Balance'), '12.50'.replace('.50', '.5'));
  assert.equal(cell(db, 0, 'Active'), '✓');
});
test('sending again updates, adds, and keeps what you wrote', () => {
  const db = make(users);
  refill(db, users);
  normalizeDb(db);
  db.rows[1].note = { text: 'call back' };
  db.rows.push(newRow({ [db.fields[0].id]: 'Mine' }));
  const id = db.rows[1].id;
  assert.equal(fillText(refill(db, users)), '');
  const next = structuredClone(users);
  next.data[1].address.city = 'Aswan';
  next.data.shift();
  next.data.push({ id: 9, name: 'Nour' });
  assert.equal(fillText(refill(db, next)), '1 added, 1 changed');
  assert.equal(db.rows[1].id, id);
  assert.equal(db.rows[1].note.text, 'call back');
  assert.equal(cell(db, 1, 'Address city'), 'Aswan');
  db.link.gone = true;
  assert.equal(fillText(refill(db, next)), '1 removed');
  assert.ok(db.rows.some((r) => r.v[db.fields[0].id] === 'Mine'), 'rows of your own are never removed');
});
test('an existing database is matched by name and by key', () => {
  const db = normalizeDb({ type: 'db', ...newDb('contacts') });
  const f = (name) => db.fields.find((x) => x.name === name).id;
  db.rows = [newRow({ [f('Name')]: 'mona', [f('Phone')]: '010' }), newRow({ [f('Name')]: 'Zed' })];
  const root = [{ name: 'Mona', email: 'm@a.co' }, { name: 'Omar', email: 'o@a.co' }];
  const [l] = listsIn(root);
  const t = tableOf(root, l.key);
  const s = suggest(t, db);
  assert.deepEqual(s.to, { name: f('Name'), email: f('Email') });
  linkDb(db, t, { request: 'r1', list: l.key, ...s, key: 'name' });
  assert.equal(fillText(fillDb(db, db.link, t)), '1 added, 1 changed');
  assert.equal(db.rows.length, 3);
  assert.equal(db.rows[0].v[f('Phone')], '010');
});
test('rows without a key', () => {
  const log = [{ m: 'a', n: 1 }, { m: 'a', n: 1 }, { m: 'b', n: 2 }];
  assert.equal(keysIn(best(log)).length, 0);
  const db = make(log);
  refill(db, log);
  assert.equal(db.rows.length, 3);
  assert.equal(fillText(refill(db, log)), '');
});
test('a changed or empty answer', () => {
  const db = make(users);
  refill(db, users);
  assert.equal(tableOf({ error: 'x' }, db.link.list), null);
  assert.equal(refill(db, { data: [{ other: 1 }] }), null);
  assert.equal(fillText(refill(db, { data: [] })), '');
  assert.equal(db.rows.length, 4);
});
test('a field you changed keeps its kind', () => {
  const db = make(users);
  refill(db, users);
  const f = db.fields.find((x) => x.name === 'Balance');
  f.kind = 'text';
  db.rows.forEach((r) => { delete r.v[f.id]; });
  refill(db, users);
  assert.equal(db.rows[0].v[f.id], '12.5');
});
test('names that JavaScript uses itself', () => { const root = readAnswer('{"__proto__":{"a":1},"data":[{"constructor":"x","__proto__":"y","toString":1}]}'); const db = make(root); refill(db, root); assert.equal(db.rows.length, 1); assert.equal(tableOf({}, 'objects:["constructor"]'), null); });
test('5,000 rows at most', () => { const big = Array.from({ length: 6000 }, (_, i) => ({ id: i, v: i % 7 })); const db = make(big); const r = refill(db, big); assert.deepEqual([r.added, r.over], [5000, 1000]); const t0 = Date.now(); refill(db, big); assert.ok(Date.now() - t0 < 1500); });
test('saved links are checked', () => { const db = normalizeDb({ type: 'db', ...newDb(), link: { request: 5 } }); assert.equal(db.link, undefined); });
console.log(`${n} tests passed`);
