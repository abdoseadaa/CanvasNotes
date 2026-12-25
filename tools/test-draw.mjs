// Tests for the drawing model (src/js/draw-core.js): node tools/test-draw.mjs
import assert from 'node:assert/strict';
import * as D from '../src/js/draw-core.js';
import { itemText, newItem, estimateH } from '../src/js/model.js';

let n = 0;
const test = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAILED: ${name}\n${e.stack}`); process.exitCode = 1; } };
const shape = (o) => ({ ...D.newEl(o.t || 'rect', {}, D.STYLE), ...o });

test('a new drawing', () => {
  const it = newItem('drawing');
  assert.deepEqual(it.els, []);
  assert.equal(estimateH(it), D.CARD_H);
  assert.equal(D.isScene(it), true);
  assert.equal(D.isInk(it), false);
});
test('old drawing cards become elements and keep their place', () => {
  const it = { ...newItem('drawing'), w: 640, vw: 640, vh: 280, strokes: [{ color: 'red', size: 4, pts: [[10, 20], [60, 80]] }] };
  delete it.els; delete it.height;
  assert.equal(D.isInk(it), false);
  D.toScene(it);
  assert.equal(it.els.length, 1);
  assert.equal(it.strokes, undefined);
  assert.equal(it.els[0].s, 'red');
  assert.deepEqual([it.els[0].x, it.els[0].y], [10, 20]);
  assert.deepEqual([it.cam.cx, it.cam.cy, it.height], [320, 140, 280]);
});
test('pen ink from Space stays ink', () => {
  const it = { ...newItem('drawing'), x: 5, y: 6, w: 300, vw: 300, vh: 120, strokes: [{ color: 'ink', size: 3, pts: [[1, 1], [200, 90]] }] };
  delete it.els; delete it.height;
  assert.equal(D.isInk(it), true);
  D.toScene(it);
  assert.equal(it.bare, true);
  assert.equal(D.isInk(it), true);
});
test('arrows stick to shapes and follow them', () => {
  const a = shape({ id: 'a', x: 0, y: 0, w: 100, h: 60 });
  const b = shape({ id: 'b', x: 300, y: 0, w: 100, h: 60 });
  const arrow = { ...D.newEl('arrow', {}, D.STYLE), id: 'c', x: 100, y: 30, w: 200, h: 0, pts: [[0, 0], [200, 0]], b0: { id: 'a', u: 0.5, v: 0.5 }, b1: { id: 'b', u: 0.5, v: 0.5 } };
  const map = new Map([['a', a], ['b', b], ['c', arrow]]);
  D.stick(arrow, map);
  const end = arrow.x + arrow.pts.at(-1)[0];
  assert.ok(end > 280 && end <= 300, String(end));
  b.x = 500;
  assert.equal(D.stick(arrow, map), true);
  assert.ok(arrow.x + arrow.pts.at(-1)[0] > 480);
});
test('right-angle paths only go across and down', () => {
  for (const [p, d0, d1] of [[[200, 120], 'r', 'l'], [[-200, 50], 'r', 'l'], [[30, -90], 'b', 't'], [[100, 100], undefined, undefined]]) {
    const P = D.elbow([0, 0], p, d0, d1);
    for (let i = 1; i < P.length; i++) assert.ok(Math.abs(P[i][0] - P[i - 1][0]) < 0.01 || Math.abs(P[i][1] - P[i - 1][1]) < 0.01, JSON.stringify(P));
    assert.deepEqual(P.at(-1), p);
  }
});
test('hits: an empty shape only on its line, a filled one inside too', () => {
  const s = shape({ id: 's', x: 0, y: 0, w: 100, h: 100, bg: 'none' });
  assert.equal(!!D.hits(s, 50, 50, 5), false);
  assert.equal(!!D.hits(s, 1, 50, 5), true);
  assert.equal(!!D.hits({ ...s, bg: 'red' }, 50, 50, 5), true);
});
test('only strokes that close have a background', () => {
  const open = { ...D.newEl('pen', {}, D.STYLE), id: 'p', x: 0, y: 0, w: 100, h: 50, pts: [[0, 0], [50, 50], [100, 0]], bg: 'blue' };
  const shut = { ...open, pts: [[0, 0], [100, 0], [100, 50], [0, 50], [1, 2]] };
  assert.equal(D.isClosed(open), false);
  assert.equal(D.isClosed(shut), true);
  assert.equal(D.partsOf(shut, {}).length, D.partsOf(open, {}).length + 1);
});
test('a turned shape is hit where it shows', () => {
  const s = shape({ id: 's', x: 0, y: 40, w: 100, h: 20, bg: 'red', r: Math.PI / 2 });
  assert.equal(!!D.hits(s, 50, 5, 2), true);
  assert.equal(!!D.hits(s, 5, 50, 2), false);
});
test('the same seed always draws the same line', () => {
  const s = shape({ id: 's', x: 0, y: 0, w: 100, h: 60, seed: 42 });
  assert.equal(JSON.stringify(D.partsOf(s, {})), JSON.stringify(D.partsOf({ ...s }, {})));
});
test('copies get new ids and keep their arrows', () => {
  const els = [shape({ id: 'a', x: 0, y: 0, w: 50, h: 50 }), shape({ id: 'b', x: 200, y: 0, w: 50, h: 50 }),
    { ...D.newEl('arrow', {}, D.STYLE), id: 'c', x: 50, y: 25, w: 150, h: 0, pts: [[0, 0], [150, 0]], b0: { id: 'a', u: 0.5, v: 0.5 }, b1: { id: 'gone', u: 0.5, v: 0.5 } }];
  const out = D.copyEls(els, 10, 20);
  assert.equal(new Set([...els, ...out].map((e) => e.id)).size, 6);
  assert.equal(out[2].b0.id, out[0].id);
  assert.ok(!out[2].b1);
  assert.deepEqual([out[0].x, out[0].y], [10, 20]);
});
test('the view of a card', () => {
  const els = [shape({ id: 'a', x: 0, y: 0, w: 1000, h: 200 })];
  const fit = D.camOf({ els }, els, 500, 320);
  assert.ok(fit.z < 0.5);
  const hand = { cx: 5, cy: 6, z: 2, hand: true };
  assert.deepEqual(D.camOf({ els, cam: hand }, els, 500, 320), { cx: 5, cy: 6, z: 2 });
  // Left from drawing on the card: only while everything shows.
  assert.ok(D.camOf({ els, cam: { cx: 5, cy: 6, z: 2 } }, els, 500, 320).z < 0.5);
});
test('damaged elements are dropped', () => {
  const it = { type: 'drawing', els: [null, 5, { t: 'rect' }, { id: 'x', t: 'nope', x: 0, y: 0, w: 1, h: 1 }, shape({ id: 'ok', x: 0, y: 0, w: 10, h: 10 })] };
  for (const el of D.elsOf(it)) D.partsOf(el, {});
  assert.ok(D.elsOf(it).some((e) => e.id === 'ok'));
});
test('text for search, and names', () => {
  const it = { ...newItem('drawing'), title: 'Login flow', els: [shape({ id: 'a', x: 0, y: 0, w: 90, h: 50, text: 'Sign in' })] };
  assert.match(itemText(it), /Login flow/);
  assert.match(itemText(it), /Sign in/);
  assert.equal(D.drawingName(it), 'Login flow');
  assert.equal(D.drawingName({ ...it, title: '' }), 'Sign in');
});
test('colors: named ones only, or hex', () => {
  assert.match(D.colorOf('red', 's', true), /^var\(--pen-red\)$/);
  assert.equal(D.colorOf('#12ab9f', 's', true), '#12ab9f');
  assert.ok(!/url|;/.test(D.colorOf('url(x);', 's', true)));
});

console.log(`${n} tests passed`);
