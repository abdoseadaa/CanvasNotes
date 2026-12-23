// Checks the numbers behind every chart type: node --no-warnings tools/test-charts.mjs
import assert from 'node:assert/strict';
import { CHART_TYPES, CHART_CATS, sampleChart } from '../src/js/chart-types.js';
import { buildModel, validConfig, fitConfig, defaultConfig, labelFormat, quantile, syncChart, dataOf } from '../src/js/chart-data.js';

let n = 0;
const test = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAILED: ${name}\n`, e.message); process.exitCode = 1; } };
const own = (cols, rows, cfg) => ({ id: 'x', table: null, agg: 'none', group: null, ...cfg, data: { cols: cols.map(([id, name, kind = 'text', unit]) => ({ id, name, kind, ...(unit ? { unit } : {}) })), rows } });

test('every type has a group and draws its sample', () => {
  for (const t of CHART_TYPES) {
    assert.ok(CHART_CATS.some((c) => c.key === t.cat), t.key);
    const m = buildModel({ id: t.key, ...sampleChart(t.key) });
    assert.equal(m.error, undefined, `${t.key}: ${m.error}`);
    assert.equal(m.notes.filter((x) => /left out/.test(x)).length, 0, `${t.key}: ${m.notes}`);
  }
});

test('switching to any type from any sample never throws, and keeps known columns', () => {
  for (const a of CHART_TYPES) for (const b of CHART_TYPES) {
    const it = { id: 'q', ...sampleChart(a.key) };
    const next = { ...it, ...fitConfig(b.key, it, it.data) };
    const m = buildModel(next);
    assert.ok(m.title && (m.error || m.kind === b.key), `${a.key} to ${b.key}`);
  }
});

test('dates are put in order and grouped, empty months included', () => {
  const it = own([['d', 'Due', 'date'], ['v', 'Amount', 'number', '$']], [['2026-04-02', '5'], ['2026-01-10', '10'], ['', '99'], ['2026-01-30', '1.5']], { kind: 'bar', labelCol: 'd', ys: ['v'], by: 'month' });
  const m = buildModel(it);
  assert.deepEqual(m.labels, ['2026-01', '2026-02', '2026-03', '2026-04']);
  assert.deepEqual(m.series[0].values, [11.5, 0, 0, 5]);
  assert.deepEqual(m.unit, { pre: '$', post: '' });
  assert.match(m.notes[0], /1 row without a date/);
  assert.deepEqual(buildModel({ ...it, by: 'quarter' }).labels, ['2026-Q1', '2026-Q2']);
  assert.deepEqual(buildModel({ ...it, by: 'year' }).series[0].values, [16.5]);
  const w = buildModel({ ...it, by: 'week' }).labels;
  assert.equal(w[0], '2026-01-05'); // a Monday
  assert.equal(w.length, 13);
  assert.deepEqual(buildModel({ ...it, by: undefined }).labels, ['2026-01-10', '2026-01-30', '2026-04-02']);
  assert.equal(labelFormat(['2026-Q1', '2026-Q2'])('2026-Q1'), 'Q1');
});

test('long day ranges', () => {
  const it = own([['d', 'Day', 'date'], ['v', 'N', 'number']], [['2024-12-30', '1'], ['2025-12-31', '1']], { kind: 'line', labelCol: 'd', ys: ['v'], by: 'month' });
  assert.equal(buildModel(it).labels.length, 13);
});

test('a row counts under each of its tags', () => {
  const it = own([['t', 'Tags', 'tags'], ['v', 'N', 'number']], [[['a', 'b'], '1'], [['b'], '2'], [[], '4']], { kind: 'bar', labelCol: 't', ys: ['v'], agg: 'sum' });
  const m = buildModel(it);
  assert.deepEqual(m.labels, ['a', 'b', 'No label']);
  assert.deepEqual(m.series[0].values, [1, 3, 4]);
});

test('largest, smallest and sorting', () => {
  const it = own([['a', 'A'], ['v', 'N', 'number']], [['x', '1'], ['y', '9'], ['x', '5']], { kind: 'hbar', labelCol: 'a', ys: ['v'], agg: 'max', sort: 'desc' });
  assert.deepEqual(buildModel(it).labels, ['y', 'x']);
  assert.deepEqual(buildModel({ ...it, agg: 'min', sort: 'asc' }).series[0].values, [1, 9]);
});

test('waterfall runs and ends in the total', () => {
  const m = buildModel(own([['a', 'A'], ['v', 'N', 'number']], [['in', '10'], ['out', '-4']], { kind: 'waterfall', labelCol: 'a', ys: ['v'] }));
  assert.deepEqual(m.steps.map((s) => [s.from, s.to]), [[0, 10], [10, 6], [0, 6]]);
});

test('pareto shares end at one', () => {
  const m = buildModel(own([['a', 'A'], ['v', 'N', 'number']], [['s', '1'], ['l', '3']], { kind: 'pareto', labelCol: 'a', ys: ['v'] }));
  assert.deepEqual(m.labels, ['l', 's']);
  assert.deepEqual(m.shares.map((s) => s.upTo), [0.75, 1]);
});

test('histogram counts every value once', () => {
  const vals = [1, 2, 2, 3, 4, 5, 5, 5, 9, 10];
  for (const bins of [undefined, 2, 5, 20]) {
    const m = buildModel(own([['v', 'N', 'number']], vals.map((v) => [String(v)]), { kind: 'hist', labelCol: null, ys: ['v'], bins }));
    assert.equal(m.bins.reduce((a, b) => a + b.count, 0), vals.length);
  }
  assert.equal(buildModel(own([['v', 'N', 'number']], [['5'], ['5']], { kind: 'hist', ys: ['v'] })).bins.reduce((a, b) => a + b.count, 0), 2);
  assert.equal(quantile([1, 2, 3, 4], 0.5), 2.5);
});

test('one number', () => {
  const it = own([['v', 'N', 'number']], [['10'], [''], ['30']], { kind: 'number', ys: ['v'] });
  assert.equal(buildModel({ ...it, agg: 'sum' }).value, 40);
  assert.equal(buildModel({ ...it, agg: 'avg' }).value, 20);
  assert.equal(buildModel({ ...it, agg: 'none' }).value, 30);
  assert.equal(buildModel({ ...it, agg: 'count', ys: [] }).value, 2); // a line left empty in the builder isn't a row
  assert.equal(buildModel({ ...it, table: 't', agg: 'count', ys: [] }).value, 3); // but it is one in a table
  assert.equal(buildModel({ ...it, kind: 'gauge', agg: 'sum', goal: 80 }).goal, 80);
  assert.equal(buildModel({ ...it, kind: 'gauge', agg: 'sum' }).goal, 40);
});

test('timeline takes one date or two, in either order', () => {
  const m = buildModel(own([['a', 'A'], ['s', 'S', 'date'], ['e', 'E', 'date']], [['one', '2026-02-01', ''], ['two', '2026-01-09', '2026-01-02'], ['none', '', '']], { kind: 'timeline', labelCol: 'a', ys: ['s', 'e'] }));
  assert.deepEqual(m.labels, ['two', 'one']);
  assert.equal(m.spans[0].to - m.spans[0].from, 7);
  assert.equal(buildModel({ ...own([['a', 'A'], ['s', 'S', 'date']], [['one', '2026-02-01']], { kind: 'timeline', labelCol: 'a', ys: ['s', null] }) }).error, undefined);
});

test('negative numbers are refused where they would mislead', () => {
  const it = own([['a', 'A'], ['v', 'N', 'number'], ['w', 'M', 'number']], [['x', '-1', '2'], ['y', '3', '2'], ['z', '3', '2']], { labelCol: 'a', ys: ['v'] });
  for (const kind of ['pie', 'treemap', 'full', 'hfull', 'fullarea', 'stream', 'radar', 'funnel', 'pareto', 'radial']) assert.ok(buildModel({ ...it, kind }).error, kind);
  assert.ok(buildModel({ ...it, kind: 'butterfly', ys: ['v', 'w'] }).error);
});

test('what a type needs', () => {
  const ids = ['a', 'b', 'c'];
  assert.equal(validConfig({ kind: 'dumbbell', labelCol: 'a', ys: ['b', 'b'] }, ids), null);
  assert.equal(validConfig({ kind: 'dumbbell', labelCol: 'a', ys: ['b'] }, ids), null);
  assert.equal(validConfig({ kind: 'sankey', labelCol: 'a', ys: ['b'] }, ids), null);
  assert.equal(validConfig({ kind: 'nope', labelCol: 'a', ys: ['b'] }, ids).kind, 'bar');
  assert.equal(validConfig({ kind: 'pie', labelCol: 'a', ys: ['b', 'c'], group: 'c' }, ids).ys.length, 1);
  assert.deepEqual(defaultConfig({ cols: [{ id: 'a', name: 'A', kind: 'text' }], rows: [['x'], ['x'], ['y']] }).agg, 'count');
});

test('numbers from other boards stay out of the item', () => {
  const it = own([], [], { id: 'far', table: 't', kind: 'bar', labelCol: 'a', ys: ['v'] });
  const src = { cols: [{ id: 'a', name: 'A', kind: 'text' }, { id: 'v', name: 'V', kind: 'number' }], rows: [['x', '4']] };
  assert.equal(syncChart(it, src, { away: true }), true);
  assert.equal(it.data, undefined);
  assert.deepEqual(dataOf(it).rows, [['x', '4']]);
  assert.equal(syncChart(it, src, { away: true }), false);
  assert.equal(buildModel(it).series[0].values[0], 4);
});

test('too many groups are joined', () => {
  const rows = Array.from({ length: 12 }, (_, i) => [`g${i}`, String(12 - i)]);
  const m = buildModel(own([['a', 'A'], ['v', 'N', 'number']], rows, { kind: 'donut', labelCol: 'a', ys: ['v'] }));
  assert.equal(m.slices.length, 8);
  assert.equal(m.slices[7].name, 'Other (5)');
  assert.equal(buildModel(own([['a', 'A'], ['v', 'N', 'number']], rows, { kind: 'treemap', labelCol: 'a', ys: ['v'] })).slices.length, 12);
});

console.log(`${n} tests passed`);
