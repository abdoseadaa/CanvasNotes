// Tests for reading boards that someone else may have written: bad items, wrong
// types, and text made to keep the app busy.
//   node tools/test-shared.mjs
import { createRequire } from 'module';
import assert from 'assert/strict';
import { estimateH, itemText } from '../src/js/model.js';
import { boardTasks } from '../src/js/due-core.js';
import { replaceTags } from '../src/js/html-text.js';

const require = createRequire(import.meta.url);
const notes = require('../main/lib/notes.js');
const tags = require('../main/lib/tags.js');
const { foreignIn } = require('../main/lib/shared-boards.js');

const quick = (what, fn, max = 300) => {
  const t = performance.now();
  const r = fn();
  const ms = performance.now() - t;
  assert.ok(ms < max, `${what} took ${Math.round(ms)} ms`);
  return r;
};
const BAD = { toString: 1 }; // String(BAD) throws

/** The same pieces of HTML in every order. */
function* mixed(parts, n) {
  let seed = 7;
  const next = (k) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * k); };
  for (let i = 0; i < n; i++) yield Array.from({ length: 1 + next(9) }, () => parts[next(parts.length)]).join('');
}

const tests = {
  'tags are read as before, in one pass'() {
    const old = (s, fn) => s.replace(/<[^>]*>/g, fn);
    const mark = (t) => `[${t.length}]`;
    for (const s of mixed(['<', '>', '<b>', '</b>', 'a', ' < 3', '<<', '<a href="x>y">', '\n', '<i\nx>'], 3000)) {
      assert.equal(replaceTags(s, mark), old(s, mark), s);
      assert.equal(tags.replaceTags(s, mark), old(s, mark), s);
      assert.deepEqual(tags.tagsNamed(s, 'b'), s.match(/<b\b[^>]*>/gi) || [], s);
    }
  },
  'links to boards are found as before'() {
    const old = (html) => [...html.matchAll(/<a\b[^>]*\bdata-board="([\w-]{1,64})"[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => m[1]);
    const parts = ['<a data-board="x1">One</a>', '<a class="l" data-board="y-2" href="#">Two <b>b</b></a>', '<a href="q">Site</a>', '<b>', '</b>', 'text ', '<br>', '&amp;', '<a data-board="z">', '</a>', '<a data-board="bad id">No</a>'];
    let n = 0;
    for (const html of mixed(parts, 2000)) {
      const text = notes.plain(html);
      const got = notes.linksIn([{ id: 'i', type: 'text', html, text }]).map((l) => l.to);
      assert.deepEqual(got, old(html), html);
      n += got.length;
    }
    assert.ok(n > 500);
    const [l] = notes.linksIn([{ id: 'i', type: 'text', html: 'a<br>see <a data-board="b">Plan</a> now<br>c', text: 'a\nsee Plan now\nc' }]);
    assert.deepEqual([l.to, l.context], ['b', 'see Plan now']);
  },
  'text made to be slow isn\'t'() {
    const M = 200000;
    for (const [name, html] of Object.entries({
      lt: '<'.repeat(M), a: '<a '.repeat(M / 3), open: '<a data-board="x">'.repeat(M / 18), board: `<a ${'data-board="'.repeat(M / 12)}>x</a>`,
      links: '<a data-board="x">y</a>'.repeat(M / 23), spaces: `${' '.repeat(M)}x`, br: '<br'.repeat(M / 3), amp: '&'.repeat(M),
    })) {
      quick(`itemText ${name}`, () => itemText({ id: 'i', type: 'text', html }));
      quick(`plain ${name}`, () => notes.plain(html));
      quick(`linksIn ${name}`, () => notes.linksIn([{ id: 'i', type: 'text', html, text: notes.plain(html) }]), 1500);
    }
  },
  'an item that isn\'t put together right has no text and some height'() {
    for (const type of ['text', 'sticky', 'checklist', 'table', 'db', 'chart', 'request', 'cards', 'drawing', 'image', 'site', 'code', 'x']) {
      for (const v of [BAD, null, 7, [null], [BAD], { rows: 1 }]) {
        const it = { id: 'i', type, text: v, html: v, title: v, rows: v, cols: v, fields: v, els: v, url: v, headers: v, cards: v, data: v, w: 300 };
        assert.equal(typeof itemText(it), 'string');
        assert.ok(Number.isFinite(estimateH(it)), type);
      }
    }
    assert.equal(estimateH({ type: 'text', h: BAD }), 40);
  },
  'one bad row doesn\'t hide the other tasks'() {
    const good = { id: 'r1', text: 'Call', due: '2026-12-26' };
    const t = boardTasks({ items: [
      null, 7, { id: 5, type: 'checklist', rows: [good] }, { id: 'a', type: 'checklist', rows: BAD }, { id: 't', type: 'text', text: BAD, due: '2026-12-26' },
      { id: 'b', type: 'checklist', title: BAD, rows: [null, { id: BAD, text: 'No id' }, { id: 'r0', text: BAD, due: BAD, repeat: BAD, status: BAD }, good] },
    ] });
    assert.deepEqual(t.map((x) => [x.key, x.text, x.list, x.due]), [['t', '', '', '2026-12-26'], ['b-1', 'No id', '', null], ['r1', 'Call', '', '2026-12-26']]);
  },
  'whose board it is comes from the library'() {
    const f = foreignIn({ boards: [null, { id: 'a' }, { id: 'b', shared: { role: 'owner', people: 2 } }, { id: 'c', shared: { role: 'edit', owner: 'x' } }, { id: 'd', shared: { role: 'view' } }] });
    assert.deepEqual([...f], [['a', false], ['b', false], ['c', true], ['d', true]]);
    assert.equal(foreignIn(null).size, 0);
  },
};

let bad = 0;
for (const [name, fn] of Object.entries(tests)) {
  try { fn(); } catch (err) { bad++; console.error(`FAIL ${name}\n`, err); }
}
const n = Object.keys(tests).length;
console.log(bad ? `${bad} of ${n} failed` : `${n} tests passed`);
process.exitCode = bad ? 1 : 0;
