// node tools/test-reactions.mjs
import assert from 'node:assert/strict';
import { KINDS, mineOn, namesOf, readReactions, summary, whoReacted, withMine } from '../src/js/reactions-core.js';

let n = 0;
const test = (name, fn) => { fn(); n += 1; };
const answer = { me: 'u1', people: { u1: 'anna@example.com', u2: 'ben@example.com', u3: 'cara@example.com' }, reactions: [
  { item: 'a', who: 'u2', kind: 'love' }, { item: 'a', who: 'u3', kind: 'like' }, { item: 'a', who: 'u1', kind: 'like' }, { item: 'b', who: 'u3', kind: 'party' }] };

test('adds up, most used first', () => {
  const d = readReactions(answer);
  assert.deepEqual(summary(d, 'a'), [{ kind: 'like', n: 2, mine: true, who: ['u3', 'u1'] }, { kind: 'love', n: 1, mine: false, who: ['u2'] }]);
  assert.deepEqual(summary(d, 'nothing'), []);
  assert.deepEqual([mineOn(d, 'a'), mineOn(d, 'b')], ['like', null]);
});
test('one reaction per person', () => {
  const d = readReactions(answer);
  const d2 = withMine(d, 'a', 'love');
  assert.deepEqual(summary(d2, 'a').map((x) => [x.kind, x.n, x.mine]), [['love', 2, true], ['like', 1, false]]);
  assert.deepEqual(summary(withMine(d2, 'a', null), 'a').map((x) => [x.kind, x.n]), [['like', 1], ['love', 1]]);
  assert.equal(withMine(withMine(d, 'c', 'wow'), 'c', null).items.has('c'), false);
  assert.equal(mineOn(d, 'a'), 'like', 'the data before is left as it was');
});
test('says who', () => {
  const d = readReactions(answer);
  assert.deepEqual(whoReacted(d, 'a').map((x) => [x.mail, x.me, x.kind]), [['anna@example.com', true, 'like'], ['ben@example.com', false, 'love'], ['cara@example.com', false, 'like']]);
  assert.equal(namesOf(d, ['u3', 'u1']), 'You and cara');
  assert.equal(namesOf(d, ['u2']), 'ben');
  assert.equal(namesOf(d, Array.from({ length: 12 }, (_, i) => `x${i}`), 4), 'Someone, Someone, Someone and 9 others');
});
test('odd answers do no harm', () => {
  for (const r of [null, 5, {}, { reactions: 'x' }, { me: 1, people: null, reactions: [null, 1, { item: 5 }, { item: 'a', who: 'u', kind: 'fire' }, { item: 'a', who: 'u', kind: '__proto__' }] }]) assert.equal(readReactions(r).items.size, 0);
  assert.equal(readReactions({ reactions: [{ item: 'a', who: 'u', kind: 'like' }, { item: 'a', who: 'u', kind: 'love' }] }).items.get('a').length, 1);
  assert.equal(new Set(KINDS.map((k) => k.id)).size, KINDS.length);
});
console.log(`${n} tests passed`);
