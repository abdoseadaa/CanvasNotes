// Tests for table formulas, filters and sorting: node tools/test-formulas.mjs
import assert from 'node:assert/strict';
import {
  tableFromGrid, calcTable, tableText, restructure, sortRows, shownRows, setColKind, summarize, summaryTexts, newRow, normalizeTable,
} from '../src/js/table-model.js';
import { parseNumber, isFormula, shiftFormula, renameInFormula, remapFormula, positions, formulaRefs, localISO, dayNumber } from '../src/js/formula.js';

let n = 0;
const test = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAILED: ${name}\n`, e.message); process.exitCode = 1; } };
const table = (...grid) => ({ type: 'table', ...tableFromGrid(grid) });
const at = (it, a1) => {
  const [, l, r] = /^([A-Z])(\d+)$/.exec(a1);
  const row = it.rows[r - 1];
  const col = it.cols[l.charCodeAt(0) - 65];
  const c = calcTable(it);
  return { text: c.text(row, col), ...c.value(row, col), raw: row.cells[col.id] };
};
const base = () => table(['Item', 'Price', 'Qty', 'Out'], ['Pen', '$1.50', '10', ''], ['Desk', '$1,200', '2', ''], ['Lamp', '30', '', '']);
const run = (f, it = base()) => { it.rows[1].cells[it.cols[3].id] = f; return at(it, 'D2'); };
const is = (f, want, it) => test(f, () => { const x = run(f, it); assert.equal(x.err ? x.text : typeof want === 'string' ? x.text : x.v, want, x.err && x.err.msg); });

// Arithmetic
is('=1+2*3', 7); is('=(1+2)*3', 9); is('=2^3', 8); is('=-2^2', 4); is('=10/4', 2.5); is('=7-2-1', 4); is('=2^3^2', 64);
is('=50%*10', 5); is('=1.5e2', 150); is('=--3', 3); is('=0.1+0.2', '0.3'); is('=5×2−1', 9);
// References and coercion
is('=B2', 1.5); is('=B2*C2', '$15.00'); is('=B3*2', '$2,400'); is('=b2+$C$2', '$11.50'); is('=C4+1', 1); is('=A2', 'Pen');
is('=A2+1', '#VALUE'); is('=Z9', '#REF'); is('=B2/C4', '#DIV/0'); is('=D2', '#CYCLE'); is('=[Out]', '#CYCLE'); is('=SUM([Out])', '#CYCLE');
is('=[Price]*[qty]', '$15.00'); is('=SUM([Price])', '$1,231.50'); is('=SUM([Price]*[Qty])', '$2,415.00'); is('=[Price]/SUM([Price])', 1.5 / 1231.5);
is('=[Nope]', '#NAME');
// Functions
is('=SUM(B2:C3)', '$1,213.50'); is('=SUM(B2:B99)', '$1,231.50'); is('=AVERAGE(C2:C4)', 6); is('=MIN([Qty])', 2); is('=MAX([Price])', 1200);
is('=COUNT(A2:C4)', 5); is('=COUNTA([Item])', 3); is('=COUNTA([Qty])', 2); is('=ROUND(2.345, 2)', 2.35); is('=ROUND(-1.5)', -2); is('=ROUND(1234,-2)', 1200); is('=ROUND(1.005,2)', 1.01);
is('=ABS(3-5)', 2); is('=IF(C2>5,"Many","Few")', 'Many'); is('=IF(C3>5,"Many")', ''); is('=IF(1=1,1,1/0)', 1); is('=CONCAT(A2," - ",B2)', 'Pen - $1.50');
is('="a"&"b"', 'ab'); is('="A"="a"', 'Yes'); is('=1<>1', 'No'); is('="say ""hi"""', 'say "hi"'); is('=SUM(IF([Qty]>5,[Price],0))', '$1.50');
is('=AVERAGE(A2:A4)', '#DIV/0'); is('=sum(1,2;3)', 6); is('=AND(1,0)', 'No'); is('=10%+5%', '15%'); is('=SUM([Price])/COUNT([Price])', '$410.50');
test('TODAY', () => {
  const [y, m, d] = localISO().split('-').map(Number);
  assert.equal(run('=TODAY()').v, dayNumber(y, m, d));
  const it = base();
  it.rows[2].cells[it.cols[3].id] = '2026-03-01';
  assert.equal(run('=D3-1', it).v, dayNumber(2026, 2, 28));
  assert.ok(run('=D3-1', it).f.date);
  assert.equal(run('=D3-(D3-7)', it).text, '7');
});
// Mistakes
for (const [f, code] of [['=1+', '#ERROR'], ['=(1', '#ERROR'], ['="a', '#ERROR'], ['=FOO(1)', '#NAME'], ['=hello', '#NAME'], ['=SUM', '#ERROR'], ['=B2:B3', '#VALUE'],
  ['=1 2', '#ERROR'], ['=IF(1)', '#ERROR'], ['=[Price', '#ERROR'], ['=1;2', '#ERROR'], ['=9^9^9^9', '#NUM'], ['=SUM(B2:)', '#ERROR'], ['=constructor(1)', '#NAME'], ['=__proto__', '#NAME'],
  [`=${'('.repeat(5000)}1`, '#ERROR'], [`=1${'+1'.repeat(9000)}`, null]]) {
  test(f.slice(0, 30), () => { const x = run(f); if (code) { assert.equal(x.text, code); assert.ok(x.err.msg.endsWith('.')); } });
}
test('plain text that starts with =', () => { for (const s of ['=', '= ', '=>', '==', 'a=1']) assert.equal(isFormula(s), false, s); });

test('numbers', () => {
  const v = (s, d = '.') => { const x = parseNumber(s, d); return x && x.v; };
  assert.deepEqual(['$1,234.50', '12%', '-3', '-$5', '$-5', '1200 €', '.5', 'EGP 500', '1,5', '12a', '555-0142', '1-2', '', '1,23,456', '$', '1.2.3'].map((s) => v(s)),
    [1234.5, 0.12, -3, -5, -5, 1200, 0.5, 500, null, null, null, null, null, null, null, null]);
  assert.deepEqual(['1.234,50', '3,5', '1.5', '1 200', '1.234'].map((s) => v(s, ',')), [1234.5, 3.5, 1.5, 1200, 1234]);
});

test('chains and cycles', () => {
  const it = table(['N'], ...Array.from({ length: 4000 }, (_, i) => [i ? `=A${i + 1}+1` : '1']));
  assert.equal(at(it, 'A4001').v, 4000);
  it.rows[1].cells[it.cols[0].id] = '=A4001';
  assert.equal(at(it, 'A2').text, '#CYCLE');
  assert.equal(at(it, 'A3000').text, '#CYCLE');
  const e = base();
  e.rows[2].cells[e.cols[3].id] = '=A2+1';
  assert.match(run('=D3+1', e).err.msg, /^In D3:/);
});

const refs = () => {
  const it = base();
  const d = it.cols[3].id;
  it.rows[1].cells[d] = '=B2*C2';
  it.rows[2].cells[d] = '=SUM(B2:B4)';
  it.rows[3].cells[d] = '=SUM(B2:B3)';
  return { it, f: (i) => it.rows[i].cells[d] };
};
test('add and remove rows', () => {
  const { it, f } = refs();
  restructure(it, () => it.rows.splice(2, 0, newRow(it.cols)));
  assert.deepEqual([f(1), f(3), f(4)], ['=B2*C2', '=SUM(B2:B5)', '=SUM(B2:B4)']);
  restructure(it, () => it.rows.splice(1, 1));
  assert.deepEqual([f(2), f(3)], ['=SUM(B2:B4)', '=SUM(B2:B3)']);
  restructure(it, () => it.rows.splice(1, 2));
  assert.equal(f(1), '=SUM(#REF)');
  assert.equal(at(it, 'D2').text, '#REF');
});
test('move, insert and remove columns', () => {
  const { it, f } = refs();
  restructure(it, () => it.cols.unshift(it.cols.splice(1, 1)[0]));
  assert.equal(f(1), '=A2*C2');
  assert.equal(at(it, 'D2').v, 15);
  restructure(it, () => it.cols.splice(2, 1));
  assert.equal(f(1), '=A2*#REF');
  assert.equal(f(2), '=SUM(A2:A4)');
});
test('sort by result keeps references', () => {
  const it = base();
  const d = it.cols[3].id;
  for (let r = 1; r < 4; r++) it.rows[r].cells[d] = `=B${r + 1}*2`;
  sortRows(it, d, -1);
  assert.equal(tableText(it), 'Item\tPrice\tQty\tOut\nDesk\t$1,200\t2\t$2,400\nLamp\t30\t\t60\nPen\t$1.50\t10\t$3.00');
  assert.deepEqual([1, 2, 3].map((r) => it.rows[r].cells[d]), ['=B2*2', '=B3*2', '=B4*2']);
  it.rows[1].cells[d] = '=SUM(B2:B3)'; // Desk and Lamp
  sortRows(it, it.cols[0].id, -1); // Pen, Lamp, Desk
  assert.equal(it.rows[3].cells[d], '=SUM(B3:B4)');
  it.rows[3].cells[d] = '=SUM(B2:B3)'; // Pen and Lamp
  sortRows(it, it.cols[1].id, -1); // Desk, Lamp, Pen
  sortRows(it, it.cols[0].id, 1); // Desk, Lamp, Pen
  assert.equal(it.rows[1].cells[d], '=SUM(B3:B4)');
});
test('errors in text are not tags', () => {
  const it = base();
  it.rows[1].cells[it.cols[3].id] = '=1/0';
  assert.match(tableText(it), /\terror \(DIV\/0\)\n/);
});
test('ranges', () => {
  const p = (a, b) => positions([...a], [...b]);
  assert.equal(remapFormula('=SUM(A1:A3)', p('abcd', 'adbc'), null), '=SUM(A1, A3:A4)');
  assert.equal(remapFormula('=SUM( a1:A3 )+b2', p('abcd', 'xabcd'), null), '=SUM( A2:A4 )+B3');
  assert.equal(remapFormula('=SUM(A2:A9)', p('abc', 'abcx'), null), '=SUM(A2:A10)');
  assert.equal(remapFormula('="A1"&[A1]&$A$1', p('ab', 'ba'), null), '="A1"&[A1]&$A$2');
});
test('rename, shift and refs', () => {
  assert.equal(renameInFormula('=[ price ]*2+[Qty]', 'Price', 'Cost ]x'), '=[Cost ]]x]*2+[Qty]');
  assert.equal(shiftFormula('=B2*$C$2+SUM(B2:B3)', 1), '=B3*$C$2+SUM(B3:B4)');
  assert.equal(shiftFormula('=A1', -1), '=#REF');
  assert.deepEqual(formulaRefs('=A1+SUM(B3:B2)+[Price]'), [{ r1: 0, r2: 0, c1: 0, c2: 0 }, { r1: 1, r2: 2, c1: 1, c2: 1 }, { name: 'Price' }]);
});

test('filters', () => {
  const it = base();
  const names = () => shownRows(it).slice(1).map((r) => r.cells[it.cols[0].id]).join();
  const [a, b, c, d] = it.cols.map((x) => x.id);
  const f = (...list) => { it.filters = list.map(([col, op, value = '']) => ({ col, op, value })); return names(); };
  assert.equal(f([a, 'contains', 'E']), 'Pen,Desk');
  assert.equal(f([b, 'gt', '10']), 'Desk,Lamp');
  assert.equal(f([b, 'gt', '10'], [b, 'lt', '100']), 'Lamp');
  assert.equal(f([b, 'is', '1200']), 'Desk');
  assert.equal(f([a, 'isnt', 'pen']), 'Desk,Lamp');
  assert.equal(f([c, 'empty']), 'Lamp');
  assert.equal(f([c, 'filled']), 'Pen,Desk');
  assert.equal(f([a, 'contains', ' ']), 'Pen,Desk,Lamp');
  it.rows[1].cells[d] = '=B2*C2';
  assert.equal(f([d, 'is', '15']), 'Pen');
  assert.equal(it.rows.length, 4);
  it.filters.push({ col: 'gone', op: 'is', value: '1' }, null);
  normalizeTable(it);
  assert.equal(it.filters.length, 1);
});
test('summary', () => {
  const it = base();
  const body = it.rows.slice(1);
  const s = (i, sum) => { it.cols[i].sum = sum; return summarize(it.cols[i], body, calcTable(it)).text; };
  assert.deepEqual([s(1, 'sum'), s(1, 'avg'), s(1, 'max'), s(2, 'filled'), s(2, 'count'), s(0, 'sum')], ['$1,231.50', '$410.50', '$1,200.00', '2', '3', '–']);
  it.rows[1].cells[it.cols[3].id] = '="yes"';
  setColKind(it, it.cols[3].id, 'check');
  assert.equal(s(3, 'checked'), '33%');
  it.summary = true;
  assert.equal(summaryTexts(it)[3], 'Checked: 33%');
});

if (!process.exitCode) console.log(`${n} tests passed`);
