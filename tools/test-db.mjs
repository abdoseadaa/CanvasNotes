// Tests for databases, without the app:  node tools/test-db.mjs
import assert from 'node:assert/strict';
import * as D from '../src/js/db-model.js';
import { addDays, isoDate } from '../src/js/due-core.js';

let count = 0;
function test(name, fn) {
  try { fn(); count++; } catch (err) { console.error(`FAIL ${name}\n`, err); process.exitCode = 1; }
}

/** Invoices: name, client, amount, status, due, tags, sent. */
function invoices(title = 'Invoices', unit = '$') {
  const f = {
    name: D.newField('text', 'Invoice', { main: true }), client: D.newField('text', 'Client'), amount: D.newField('number', 'Amount', { unit }),
    status: D.newField('select', 'Status', { options: ['Draft', 'Unpaid', 'Paid'].map(D.newOption) }), due: D.newField('date', 'Due'),
    tags: D.newField('tags', 'Tags', { options: ['web', 'print'].map(D.newOption) }), sent: D.newField('check', 'Sent'),
  };
  const [, unpaid, paid] = f.status.options.map((o) => o.id);
  const [web, print] = f.tags.options.map((o) => o.id);
  const today = isoDate();
  const row = (name, client, amount, status, due, tags, sent) => D.newRow({ [f.name.id]: name, [f.client.id]: client, [f.amount.id]: amount, [f.status.id]: status, [f.due.id]: due, [f.tags.id]: tags, [f.sent.id]: sent });
  const it = D.normalizeDb({
    type: 'db', id: `db-${title}`, title, fields: Object.values(f), views: [D.newView('table'), D.newView('kanban', 'K', { group: f.status.id })],
    rows: [
      row('A-10', 'Nile Co', 1200, unpaid, addDays(today, -3), [web], true),
      row('A-9', 'Delta', 300.5, paid, addDays(today, 3), [web, print], true),
      row('A-11', 'Nile Co', 80, unpaid, null, [], false),
      row('A-12', '', null, null, addDays(today, 40), [print], false),
    ],
  });
  return { it, f, unpaid, paid, web, print };
}
const names = (it, rows) => rows.map((r) => D.rowName(it, r));
const view = (props) => ({ ...D.newView('table'), ...props });

test('presets are valid', () => {
  for (const p of D.DB_PRESETS) {
    const it = { type: 'db', ...D.newDb(p.key) };
    const before = JSON.stringify(it);
    D.normalizeDb(it);
    assert.equal(JSON.stringify(it), before, p.key);
    assert.ok(it.fields[0].main);
    assert.ok(it.views.some((v) => v.id === it.view));
  }
  assert.ok(D.isFreshDb({ type: 'db', ...D.newDb() }));
});

test('damaged data is repaired', () => {
  const it = D.normalizeDb({ type: 'db', title: 5, fields: [{ id: 'a', kind: 'number' }, { id: 'a', kind: 'text' }, null, { id: 'b', kind: 'nope', name: 'B' }, { id: 's', kind: 'select', options: 'x' }], rows: [{ v: { a: 'text', b: 3, s: 'gone' } }, 7, { id: 'r', v: { a: 4 } }, { id: 'r' }], views: 'x' });
  assert.equal(it.title, '5');
  assert.deepEqual(it.fields.map((f) => f.id), ['b', 'a', 's']);
  assert.ok(it.fields[0].main);
  assert.equal(it.rows.length, 3);
  assert.equal(new Set(it.rows.map((r) => r.id)).size, 3);
  assert.deepEqual(it.rows[0].v, { b: '3' });
  assert.equal(it.views.length, 1);
  const none = D.normalizeDb({ type: 'db' });
  assert.equal(none.fields.length, 1);
  assert.equal(none.fields[0].kind, 'text');
});

test('filters', () => {
  const { it, f, unpaid, web } = invoices();
  const by = (filters, any) => names(it, D.viewRows(it, view({ filters, any })));
  assert.deepEqual(by([{ field: f.status.id, op: 'opt', value: unpaid }]), ['A-10', 'A-11']);
  assert.deepEqual(by([{ field: f.status.id, op: 'notopt', value: unpaid }]), ['A-9', 'A-12']);
  assert.deepEqual(by([{ field: f.amount.id, op: 'gt', value: '100' }]), ['A-10', 'A-9']);
  assert.deepEqual(by([{ field: f.amount.id, op: 'lt', value: '100' }]), ['A-11']);
  assert.deepEqual(by([{ field: f.tags.id, op: 'has', value: web }]), ['A-10', 'A-9']);
  assert.deepEqual(by([{ field: f.tags.id, op: 'hasnt', value: web }]), ['A-11', 'A-12']);
  assert.deepEqual(by([{ field: f.due.id, op: 'past' }]), ['A-10']);
  assert.deepEqual(by([{ field: f.due.id, op: 'week' }]), ['A-9']);
  assert.deepEqual(by([{ field: f.due.id, op: 'empty' }]), ['A-11']);
  assert.deepEqual(by([{ field: f.sent.id, op: 'unchecked' }]), ['A-11', 'A-12']);
  assert.deepEqual(by([{ field: f.client.id, op: 'contains', value: 'nile' }]), ['A-10', 'A-11']);
  assert.deepEqual(by([{ field: f.status.id, op: 'opt', value: unpaid }, { field: f.amount.id, op: 'gt', value: '100' }]), ['A-10']);
  assert.deepEqual(by([{ field: f.client.id, op: 'is', value: 'delta' }, { field: f.amount.id, op: 'lt', value: '100' }], true), ['A-9', 'A-11']);
});

test('unfinished and stale filters hide nothing', () => {
  const { it, f } = invoices();
  const n = (filters) => D.viewRows(it, view({ filters })).length;
  assert.equal(n([{ field: f.client.id, op: 'contains', value: ' ' }]), 4);
  assert.equal(n([{ field: f.amount.id, op: 'gt', value: 'abc' }]), 4);
  assert.equal(n([{ field: 'gone', op: 'filled' }]), 4);
  assert.equal(n([{ field: f.status.id, op: 'opt', value: 'gone' }]), 4);
  assert.equal(n([{ field: f.status.id, op: 'gt', value: '3' }]), 4);
});

test('rows can be kept in view', () => {
  const { it, f, unpaid } = invoices();
  const v = view({ filters: [{ field: f.status.id, op: 'opt', value: unpaid }] });
  assert.deepEqual(names(it, D.viewRows(it, v, new Set([it.rows[3].id]))), ['A-10', 'A-11', 'A-12']);
});

test('a new row gets the values its filters ask for', () => {
  const { it, f, unpaid, web } = invoices();
  const filters = [{ field: f.status.id, op: 'opt', value: unpaid }, { field: f.tags.id, op: 'has', value: web }, { field: f.sent.id, op: 'checked' }, { field: f.due.id, op: 'week' }, { field: f.amount.id, op: 'eq', value: '$1,500' }];
  const v = D.valuesFromFilters(it, view({ filters }));
  assert.equal(v[f.amount.id], 1500);
  it.rows = [D.newRow(v)];
  assert.equal(D.viewRows(it, view({ filters })).length, 1);
  assert.deepEqual(D.valuesFromFilters(it, view({ filters, any: true })), {});
});

test('sorting', () => {
  const { it, f } = invoices();
  const by = (...sort) => names(it, D.viewRows(it, view({ sort: sort.map(([field, dir]) => ({ field: field.id, dir })) })));
  assert.deepEqual(by([f.name, 1]), ['A-9', 'A-10', 'A-11', 'A-12']); // numbers in text count as numbers
  assert.deepEqual(by([f.amount, 1]), ['A-11', 'A-9', 'A-10', 'A-12']);
  assert.deepEqual(by([f.amount, -1]), ['A-10', 'A-9', 'A-11', 'A-12']); // empty last both ways
  assert.deepEqual(by([f.status, 1]), ['A-10', 'A-11', 'A-9', 'A-12']); // in the order of the options
  assert.deepEqual(by([f.client, 1], [f.amount, 1]), ['A-9', 'A-11', 'A-10', 'A-12']);
  assert.deepEqual(names(it, it.rows), ['A-10', 'A-9', 'A-11', 'A-12']); // the stored order is untouched
});

test('kanban columns', () => {
  const { it, f } = invoices();
  const cols = D.groupRows(it, it.views[1], it.rows);
  assert.deepEqual(cols.map((c) => [c.option && c.option.name, c.rows.length]), [[null, 1], ['Draft', 0], ['Unpaid', 2], ['Paid', 1]]);
  it.rows[3].v[f.status.id] = f.status.options[0].id;
  assert.equal(D.groupRows(it, it.views[1], it.rows).length, 3);
});

test('sums', () => {
  const { it, f } = invoices();
  assert.equal(D.summarize(f.amount, it.rows, 'sum').text, '$1,580.50');
  assert.equal(D.summarize(f.amount, it.rows, 'max').text, '$1,200');
  assert.equal(D.summarize(f.sent, it.rows, 'checked').text, '50%');
  assert.equal(D.summarize(f.client, it.rows, 'unique').text, '2');
  assert.equal(D.summarize(f.client, it.rows, 'sum'), null);
  assert.equal(D.summarize(f.amount, [], 'avg').text, '–');
});

test('reading what people type', () => {
  const num = D.newField('number', 'N', { unit: 'EGP' });
  assert.equal(D.parseValue(num, 'EGP 1,250'), 1250);
  assert.equal(D.parseValue(num, '1250.5'), 1250.5);
  assert.equal(D.parseValue(num, 'soon'), undefined);
  assert.equal(D.parseValue(D.newField('number', 'P', { unit: '%' }), '45%'), 45);
  assert.equal(D.fmtNumber(45, '%'), '45%');
  const date = D.newField('date', 'D');
  assert.equal(D.parseValue(date, '2026-2-5'), '2026-02-05');
  assert.equal(D.parseValue(date, '2026-02-30'), undefined);
  assert.equal(D.parseValue(date, 'Dec 24, 2026'), '2026-12-24');
  assert.equal(D.parseValue(date, '3/4/26'), undefined); // which day is it?
  const tags = D.newField('tags', 'T');
  assert.equal(D.parseValue(tags, 'a, b'), undefined);
  assert.equal(D.parseValue(tags, 'a, b, A', true).length, 2);
  assert.deepEqual(tags.options.map((o) => o.name), ['a', 'b']);
});

test('links are http, https or mail only', () => {
  assert.equal(D.safeUrl('example.com/a'), 'https://example.com/a');
  assert.equal(D.safeUrl('me@example.com'), 'mailto:me@example.com');
  for (const bad of ['javascript:alert(1)', 'file:///c:/x', 'data:text/html,x', '', 'hello']) assert.equal(D.safeUrl(bad), null, bad);
});

test('changing a field\'s kind keeps what fits', () => {
  const { it, f } = invoices();
  assert.equal(D.setFieldKind(it, f.client.id, 'select'), 0);
  const client = it.fields.find((x) => x.id === f.client.id);
  assert.deepEqual(client.options.map((o) => o.name), ['Nile Co', 'Delta']);
  assert.equal(D.setFieldKind(it, f.client.id, 'text'), 0);
  assert.equal(it.rows[0].v[f.client.id], 'Nile Co');
  assert.equal(D.setFieldKind(it, f.client.id, 'number'), 3);
  assert.equal(it.rows[0].v[f.client.id], undefined);
  assert.equal(D.setFieldKind(it, f.status.id, 'tags'), 0);
  assert.equal(it.rows[0].v[f.status.id].length, 1);
  assert.equal(it.views[1].group, undefined);
  assert.equal(D.setFieldKind(it, f.name.id, 'number'), 0); // the name stays text
  assert.equal(it.fields[0].kind, 'text');
});

test('removing fields and options cleans up after them', () => {
  const { it, f, unpaid, web } = invoices();
  it.views[0].filters = [{ field: f.status.id, op: 'opt', value: unpaid }, { field: f.tags.id, op: 'filled' }];
  it.views[0].sort = [{ field: f.status.id, dir: 1 }];
  D.removeOption(it, f.tags, web);
  assert.equal(it.rows[0].v[f.tags.id], undefined);
  assert.equal(it.rows[1].v[f.tags.id].length, 1);
  assert.ok(D.removeField(it, f.status.id));
  assert.equal(it.views[0].filters.length, 1);
  assert.equal(it.views[0].sort.length, 0);
  assert.ok(!('group' in it.views[1]));
  assert.ok(!D.removeField(it, f.name.id));
});

test('text for search', () => {
  const { it } = invoices();
  it.rows[0].note = { text: 'Call them on Monday' };
  const t = D.dbText(it);
  assert.match(t, /^Invoices\nInvoice\tClient/);
  assert.match(t, /A-10\tNile Co\t\$1,200\tUnpaid/);
  assert.match(t, /A-10: Call them on Monday/);
  assert.equal(D.dbText({ type: 'dblist', title: 'All unpaid' }), 'All unpaid');
  assert.equal(D.dbText({ type: 'db' }), '');
});

test('a table becomes a database', () => {
  const grid = [['Task', 'Cost', 'Day', 'State', 'Ok', 'Site'], ['a', '$5', '2026-01-02', 'Open', true, 'https://a.com'], ['b', '$1,000.50', '2026-01-03', 'Open', false, ''], ['c', '', '', 'Shut', false, 'https://c.com'], ['d', '$7', '2026-02-03', 'Shut', true, ''], ['', '', '', '', false, '']];
  const db = D.dbFromGrid(grid, { ids: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'], checks: [false, false, false, false, true, false] });
  assert.deepEqual(db.fields.map((f) => f.kind), ['text', 'number', 'date', 'select', 'check', 'url']);
  assert.deepEqual(db.fields.map((f) => f.id), ['c1', 'c2', 'c3', 'c4', 'c5', 'c6']);
  assert.equal(db.fields[1].unit, '$');
  assert.equal(db.rows.length, 4);
  assert.equal(db.rows[1].v.c2, 1000.5);
  assert.equal(db.rows[0].v.c5, true);
  const nums = D.dbFromGrid([['x', 'y'], ['1', '2'], ['3', '4']]);
  assert.ok(nums.fields[0].main && nums.fields[0].kind === 'text');
  assert.equal(nums.fields.length, 3);
});

test('live lists join databases by name', () => {
  const a = invoices('Invoices');
  const b = invoices('invoices ');
  b.it.id = 'db-b';
  b.f.status.options.push(D.newOption('Late'));
  b.it.fields.find((f) => f.id === b.f.status.id).options.push({ id: 'late', name: 'Late', color: 'pink' });
  b.it.rows[0].v[b.f.status.id] = 'late';
  b.it.rows.push(D.newRow());
  const m = D.mergeDbs([{ boardId: 'b1', board: 'One', db: a.it }, { boardId: 'b2', board: 'Two', db: b.it }]);
  assert.equal(m.rows.length, 8); // the empty row is left out
  assert.equal(m.fields.length, 8); // seven fields and Board
  const status = m.fields.find((f) => f.name === 'Status');
  assert.deepEqual(status.options.map((o) => o.name), ['Draft', 'Unpaid', 'Paid', 'Late']);
  const unpaid = D.viewRows(m, view({ filters: [{ field: status.id, op: 'opt', value: 'unpaid' }] }));
  assert.equal(unpaid.length, 3);
  assert.equal(D.viewRows(m, view({ filters: [{ field: D.BOARD_FIELD, op: 'opt', value: 'b2' }] })).length, 4);
  // Writing back
  const own = D.fieldIn(a.it, status);
  assert.equal(own.id, a.f.status.id);
  assert.equal(D.valueIn(own, status, 'paid'), a.paid);
  const made = D.valueIn(own, status, 'late');
  assert.equal(D.optionOf(own, made).name, 'Late');
  assert.equal(D.fieldIn(a.it, { id: 'text:nothing', kind: 'text' }), null);
});

test('amounts in different currencies lose their sign when joined', () => {
  const m = D.mergeDbs([{ boardId: '1', board: 'A', db: invoices('x', '$').it }, { boardId: '2', board: 'B', db: invoices('x', '€').it }]);
  assert.equal(m.fields.find((f) => f.name === 'Amount').unit, undefined);
});

test('what charts read', () => {
  const { it, f, unpaid } = invoices();
  const src = D.dbForChart(it);
  assert.deepEqual(src.cols.map((c) => c.kind), ['text', 'text', 'number', 'text', 'date', 'tags', 'check']);
  assert.deepEqual(src.rows[1][5], ['web', 'print']);
  assert.equal(src.rows[0][2], '1200');
  assert.equal(D.dbForChart(it, view({ filters: [{ field: f.status.id, op: 'opt', value: unpaid }] })).rows.length, 2);
});

test('dates with slashes, in the order the column shows', () => {
  assert.equal(D.parseDay('31/12/2026'), '2026-12-31');
  assert.equal(D.parseDay('12/31/2026'), '2026-12-31');
  assert.equal(D.parseDay('1.2.2026', true), '2026-02-01');
  assert.equal(D.parseDay('1/2/2026', false), '2026-01-02');
  assert.equal(D.parseDay('12/31/2026 0:00', false), '2026-12-31');
  assert.equal(D.parseDay('12/31/2026 2:30 PM', false), '2026-12-31T14:30');
  assert.equal(D.parseDay('31/31/2026'), null);
  assert.equal(D.parseDay('1.5'), null);
  assert.equal(D.dayFirst(['1/2/2026', '3/14/2026']), false);
  assert.equal(D.dayFirst(['1/2/2026', '14/3/2026']), true);
  const db = D.dbFromGrid([['Job', 'When'], ['A', '1/2/2026'], ['B', '14/3/2026']]);
  assert.deepEqual(db.rows.map((r) => r.v[db.fields[1].id]), ['2026-02-01', '2026-03-14']);
});

if (process.exitCode) console.error('Some tests failed'); else console.log(`${count} tests passed`);
