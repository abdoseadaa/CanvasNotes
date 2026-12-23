// Adding databases and live lists to a board, and turning a table into a
// database or back. The widget is in ../db.js.

import { api, registerCommand, registerInsert, registerItemActions } from '../api.js';
import { toast } from '../ui.js';
import { newItem } from '../model.js';
import { undoToast } from '../ai-core.js';
import { newCol, newRow, tableReader, tableWidth, PAD_W } from '../table-model.js';
import { currentView, dbFromGrid, dbGrid, dbKey } from '../db-model.js';

/** A table's columns and rows as a database. Column and item ids stay, so charts of the table go on working. */
export function tableToDb(it) {
  const read = tableReader(it);
  const cols = it.cols;
  const text = (row, c) => { const v = row.cells[c.id]; return typeof v === 'boolean' ? v : read(row, c); };
  const from = it.header ? 1 : 0;
  const head = cols.map((c) => (it.header ? String(read(it.rows[0], c) ?? '') : ''));
  const grid = [head, ...it.rows.slice(from).map((row) => cols.map((c) => text(row, c)))];
  return dbFromGrid(grid, { ids: cols.map((c) => c.id), checks: cols.map((c) => c.kind === 'check') });
}

/** Swaps an item for another in the same place. */
function swap(board, it, next) {
  const i = board.items.indexOf(it);
  if (i < 0) return;
  for (const k of ['id', 'x', 'y', 'z', 'status', 'color', 'locked', 'free']) if (it[k] !== undefined) next[k] = it[k];
  board.items[i] = next;
  api.change();
  api.rerender();
}

function toDatabase(board, it) {
  const next = newItem('db', { ...tableToDb(it) });
  next.w = Math.max(it.w || 0, 640);
  swap(board, it, next);
  undoToast('Turned into a database. Formulas became their results.');
}

function toTable(board, it) {
  const { fields, head, body } = dbGrid(it, currentView(it));
  const cols = fields.map((f) => newCol(f.w, f.kind === 'number' ? 'number' : f.kind === 'check' ? 'check' : 'text'));
  cols.forEach((c, i) => { c.id = fields[i].id; });
  const rows = [newRow(cols, head), ...body.map((r) => newRow(cols, r.map((v, i) => (fields[i].kind === 'check' ? v === '✓' : v))))];
  const next = newItem('table', { cols, rows, header: true });
  next.w = tableWidth(next) + PAD_W;
  swap(board, it, next);
  undoToast('Turned the rows on screen into a table');
}

/** A live list of the databases with this one's name. */
const listOf = (it) => newItem('dblist', { title: it.title ? `All ${it.title}` : '', from: [dbKey(it.title)], views: JSON.parse(JSON.stringify(it.views.filter((v) => v.kind === 'table').slice(0, 1))).map((v) => ({ ...v, filters: [], sort: [], hidden: [], sums: {} })) });

export function setup() {
  registerInsert({ id: 'db', label: 'Database', icon: 'database', kw: 'database db fields kanban gallery tasks tracker invoices contacts notion collection', focus: true, run: () => [newItem('db')] });
  registerInsert({ id: 'dblist', label: 'Live list', icon: 'radio', kw: 'live list database all boards linked view query filter rollup', run: () => [newItem('dblist')] });
  registerCommand({ id: 'db.new', label: 'Add a database', icon: 'database', run: () => { if (api.board()) api.insertItems([newItem('db')]); } });
  registerCommand({ id: 'db.list', label: 'Add a live list from all boards', icon: 'radio', run: () => { if (api.board()) api.insertItems([newItem('dblist')]); } });
  registerItemActions((items, { board } = {}) => {
    if (items.length !== 1) return [];
    const [it] = items;
    const b = board || api.board();
    if (it.type === 'table') return [{ label: 'Turn into a database', icon: 'database', onClick: () => toDatabase(b, it) }];
    if (it.type === 'db') {
      return [
        { label: 'Turn into a table', icon: 'table', onClick: () => toTable(b, it) },
        { label: 'Live list of all boards', icon: 'radio', onClick: () => { api.insertItems([listOf(it)]); toast('Shows rows from every database with this name.'); } },
      ];
    }
    return [];
  });
}
