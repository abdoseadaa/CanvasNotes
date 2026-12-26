// Tests the rules of sync (src/js/sync-core.js) and undo after a merge
// (src/js/history.js), without a server:  node tools/test-sync.mjs
//
// The engine (main/sync/engine.js) is tested against a real server and
// database in the server's repository, tests/app.test.ts.

import assert from 'node:assert/strict';
import * as C from '../src/js/sync-core.js';
import { createHistory } from '../src/js/history.js';
import { intoLibrary, libraryBoard, SHARED } from '../src/js/sync-library.js';

let n = 0;
const test = (name, fn) => { fn(); n++; console.log('ok  ', name); };
const text = (id, t = id, more = {}) => ({ id, type: 'text', text: t, ...more });
const board = (items, more = {}) => ({ id: 'b', title: 'T', mode: 'tidy', createdAt: 1, updatedAt: 2, items, ...more });
const stateOf = (b) => C.apply(C.emptyState(), C.diff(C.emptyState(), b, { create: true }));
const ids = (b) => b.items.map((i) => i.id).join(' ');
/** The board after another PC changed `there`, starting from what both had. */
const merge = (base, here, there) => C.rebase(stateOf(base), here, C.apply(stateOf(base), C.diff(stateOf(base), there)));

test('order keys fit between any two, and stay short at the ends', () => {
  const pool = ['1', '01', 'V', 'V1', 'Vz', 'W', 'zzzzzz', 'zzzzzzz', '0001'];
  for (const a of ['', ...pool]) for (const b of [...pool, null]) {
    if (b !== null && !(a < b)) continue;
    const k = C.between(a, b);
    assert.ok(k > a && (b === null || k < b) && !k.endsWith('0'), `${a} ${k} ${b}`);
  }
  let k = '';
  for (let i = 0; i < 5000; i++) k = C.between(k, null);
  assert.ok(k.length <= 6);
  const many = C.keysBetween('A', 'B', 1000);
  assert.ok(many.every((x, i) => !i || x > many[i - 1]) && Math.max(...many.map((x) => x.length)) < 5);
});

test('a board comes back exactly, and then nothing is left to send', () => {
  const b = board([text('a'), { id: 'd', type: 'db', rows: [{ id: 'r', v: { x: null } }], fields: [] }, text('c', 'שלום 🧭')], { extra: { icon: 'x', deep: { list: [1, [2]] } } });
  const back = C.toBoard('b', stateOf(b));
  assert.deepEqual([back.items, back.extra, back.title], [b.items, b.extra, b.title]);
  assert.equal(C.diff(stateOf(b), back), null);
});

test('sizes measured on this PC, the view and automatic places are not changes', () => {
  const st = stateOf(board([text('a', 'a', { h: 10, x: 1, y: 1, auto: true })]));
  assert.equal(C.diff(st, board([text('a', 'a', { h: 99, x: 7, y: 9, auto: true })], { mode: 'space', view: { x: 1 } })), null);
});

test('moving one block changes only that block', () => {
  const st = stateOf(board(['a', 'b', 'c', 'd', 'e'].map((x) => text(x))));
  const d = C.diff(st, board(['a', 'd', 'b', 'c', 'e'].map((x) => text(x))));
  assert.deepEqual(d.items.map((x) => [x.op, x.id, Object.keys(x).sort().join()]), [['patch', 'd', 'id,op,order']]);
});

test('work from both sides comes together', () => {
  const base = board([text('a'), text('b'), text('c')], { extra: { icon: '1' } });
  const out = merge(base,
    board([text('a', 'mine'), text('new1'), text('b'), text('c')], { title: 'Mine', extra: { icon: '1', width: 5 } }),
    board([text('b'), text('a', 'a', { color: 'blue' }), text('c', 'theirs'), text('new2')], { extra: { icon: '2' } }));
  assert.equal(out.title, 'Mine');
  assert.deepEqual(out.extra, { icon: '2', width: 5 });
  assert.deepEqual(out.items.find((i) => i.id === 'a'), { ...text('a', 'mine'), color: 'blue' });
  assert.equal(out.items.find((i) => i.id === 'c').text, 'theirs');
  assert.deepEqual(new Set(out.items.map((i) => i.id)), new Set(['a', 'b', 'c', 'new1', 'new2']));
});

test('something changed here and deleted there stays', () => {
  const base = board([text('a'), text('b')]);
  assert.equal(ids(merge(base, board([text('a', 'edited'), text('b')]), board([]))), 'a');
  assert.equal(ids(merge(base, board([]), board([text('a', 'edited'), text('b')]))), 'a');
});

test('rows of the same list merge one by one', () => {
  const db = (rows) => board([{ id: 'd', type: 'db', rows: rows.map(([id, v]) => ({ id, v })) }]);
  const out = merge(db([['1', 'a'], ['2', 'b'], ['3', 'c']]), db([['1', 'mine'], ['2', 'b'], ['4', 'new']]), db([['1', 'a'], ['2', 'theirs'], ['3', 'c'], ['5', 'new']]));
  assert.deepEqual(Object.fromEntries(out.items[0].rows.map((r) => [r.id, r.v])), { 1: 'mine', 2: 'theirs', 4: 'new', 5: 'new' });
});

test('names a page must never set are left out', () => {
  const b = JSON.parse('{"id":"b","title":"T","items":[{"id":"a","type":"sticky","__proto__":{"x":1},"constructor":1},{"id":"__proto__","type":"text"}]}');
  const d = C.diff(C.emptyState(), b, { create: true });
  assert.deepEqual(d.items.map((x) => [x.id, Object.keys(x.data)]), [['a', ['id', 'type']]]);
  assert.equal(({}).x, undefined);
});

test('undo and redo keep what came from another PC', () => {
  const b = board([text('a', 'one')]);
  const hist = createHistory(b);
  const step = (fn) => { fn(); hist.commit(); };
  step(() => { b.items[0].text = 'two'; });
  step(() => { b.items.push(text('mine')); });
  const st = stateOf(b);
  const work = { mark: 'm2', prev: { mark: 'm1', state: st }, state: C.apply(st, C.diff(st, board([text('a', 'two', { color: 'red' }), text('mine'), text('theirs')]))) };
  b.sync = 'm1';
  const fn = C.merger(work, b);
  Object.assign(b, fn(b), { sync: 'm2' });
  hist.merged(fn);
  assert.equal(C.merger(work, b), null, 'a second time there is nothing to do');
  const now = () => [b.items.find((i) => i.id === 'a').text, b.items.find((i) => i.id === 'a').color, ids(b)];
  assert.deepEqual(now(), ['two', 'red', 'a mine theirs']);
  hist.undo(); assert.deepEqual(now(), ['two', 'red', 'a theirs']);
  hist.undo(); assert.deepEqual(now(), ['one', 'red', 'a theirs']);
  assert.equal(hist.undo(), false);
  hist.redo(); hist.redo(); assert.deepEqual(now(), ['two', 'red', 'a mine theirs']);
  hist.dispose();
});

test('a file from somewhere else deletes nothing', () => {
  const there = stateOf(board([text('a', 'new'), text('b')]));
  const fn = C.merger({ mark: 'm9', prev: { mark: 'm8', state: there }, state: there, dead: {} }, board([text('a', 'old'), text('c')], { sync: 'unknown' }));
  const out = fn(board([text('a', 'old'), text('c')]));
  assert.deepEqual([new Set(out.items.map((i) => i.id)), out.items.find((i) => i.id === 'a').text], [new Set(['a', 'b', 'c']), 'new']);
});

// ---------- the library as a board ----------

const lib = () => ({
  version: 1, lastBoard: 'x', theme: 'dark', palettes: { light: '', dark: 'mint' }, sidebarCollapsed: true,
  boards: [{ id: 'x', title: 'X', updatedAt: 5, mode: 'tidy', order: 0, folder: 'f1' }, { id: 'y', title: 'Y', updatedAt: 6, mode: 'space', order: 1, pinned: 1 }],
  folders: [{ id: 'f1', name: 'Work', parent: null, collapsed: true, order: 2 }],
  stickers: { groups: [{ id: 'g1', name: 'Cats' }], list: [{ id: 's1', name: 'Cat', group: 'g1', hash: 'h', added: 1, used: 9, file: 'a-1.webp', kind: 'still', iw: 10, ih: 10, shape: 'original' }] },
  settings: { ruler: true, micId: 'mine', templates: [{ id: 't1', name: 'Plan', items: [text('a')], media: [], createdAt: 3 }] },
});
const fresh = () => ({ version: 1, boards: [], theme: 'system', lastBoard: null });
const libState = (l) => stateOf(libraryBoard(l, 'library-1'));
/** What a merge puts into a library. */
const mergeLib = (l, st) => intoLibrary(l, C.merger({ mark: 'm2', state: st, prev: null, dead: {}, mine: false }, libraryBoard(l, 'library-1'))(libraryBoard(l, 'library-1')));

test('a new PC takes over folders, stickers, templates and settings, and then has nothing to send', () => {
  const a = lib();
  const b = fresh();
  mergeLib(b, libState(a));
  assert.equal(C.diff(libState(a), libraryBoard(b, 'library-1')), null);
  assert.equal(b.theme, 'dark');
  assert.deepEqual(b.palettes, a.palettes);
  assert.deepEqual(b.folders, [{ id: 'f1', name: 'Work', parent: null, order: 2 }]);
  assert.deepEqual(b.stickers.list, [{ ...a.stickers.list[0], used: 0 }]);
  assert.deepEqual(b.settings, { ruler: true, templates: a.settings.templates });
  assert.deepEqual(b.elsewhere, { x: { folder: 'f1', order: 0 }, y: { order: 1, pinned: 1 } });
  assert.ok(!SHARED.includes('micId'));
});

test('boards this PC does not have keep their place for the others', () => {
  const b = fresh();
  mergeLib(b, libState(lib()));
  b.boards.push({ id: 'x', title: 'X', ...b.elsewhere.x });
  delete b.elsewhere.x;
  assert.equal(C.diff(libState(lib()), libraryBoard(b, 'library-1')), null);
});

test('what each PC counts or opens on its own is no change', () => {
  const a = lib();
  const st = libState(a);
  Object.assign(a.stickers.list[0], { used: 99 });
  Object.assign(a.folders[0], { collapsed: false });
  Object.assign(a, { lastBoard: 'y', sidebarCollapsed: false });
  a.settings.micId = 'other';
  a.boards.reverse();
  a.boards[0].updatedAt = 77;
  assert.equal(C.diff(st, libraryBoard(a, 'library-1')), null);
});

test('folders and settings changed on two PCs come together, and what was deleted goes', () => {
  const base = lib();
  const st = libState(base);
  const a = lib();
  a.folders.push({ id: 'f2', name: 'Home', parent: 'f1', order: 3 });
  a.stickers.list = [];
  a.settings.pageWidth = 800;
  const next = C.apply(st, C.diff(st, libraryBoard(a, 'library-1')));
  const b = lib();
  b.folders[0].name = 'Jobs';
  delete b.settings.ruler;
  const cat = b.stickers.list[0];
  const gone = intoLibrary(b, C.rebase(st, libraryBoard(b, 'library-1'), next));
  assert.deepEqual(b.folders.map((f) => [f.id, f.name, f.parent, f.collapsed]), [['f1', 'Jobs', null, true], ['f2', 'Home', 'f1', undefined]]);
  assert.deepEqual([b.settings.pageWidth, b.settings.ruler, b.settings.micId, b.stickers.list.length], [800, undefined, 'mine', 0]);
  assert.deepEqual(gone, [cat.file]);
});

console.log(`${n} tests passed`);
