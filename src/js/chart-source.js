// Where a chart gets its numbers: a table, a database (all its rows, or those a
// view shows), a live list of databases on every board, or the last answer to a
// request (`view` is then the list in it, see request-rows.js). A chart without a
// source has its own numbers, typed in the builder.

import { api } from './api.js';
import { readTable, syncChart } from './chart-data.js';
import { dbForChart, normalizeDb } from './db-model.js';
import { resolveList } from './db-source.js';
import { answerData, requestName } from './request-live.js';

const KINDS = { table: 'Table', db: 'Database', dblist: 'Live list', request: 'Request' };
export const isSource = (it) => !!it && it.type in KINDS;

/** The item a chart follows, or null. */
export const sourceOf = (it, board = api.board()) => (board && it.table ? board.items.find((t) => t.id === it.table && isSource(t)) : null) || null;

/** What a source is called: its title, or its first words. */
export function sourceName(t) {
  const title = String(t.title || '').trim();
  if (title) return title;
  if (t.type === 'request') return requestName(t);
  if (t.type === 'table') { const s = readTable(t).cols.map((c) => c.name).filter((n) => !/^Column \d+$/.test(n)).slice(0, 3).join(', '); return s ? `Table: ${s}` : 'Untitled table'; }
  return `Untitled ${KINDS[t.type].toLowerCase()}`;
}

/** Everything on the board a chart can follow. A request has to be sent first, unless it's the one in use. */
export const boardSources = (used = null, board = api.board()) => (board ? board.items.filter((t) => isSource(t) && (t.type !== 'request' || t.id === used || answerData(t))) : []);

/** Parts of a source a chart can be limited to: [{ key, label }]. */
export function partsOf(t) {
  if (t.type === 'request') { const d = answerData(t); return d && d.lists.length > 1 ? d.lists.map((l) => ({ key: l.key, label: `${l.label} (${l.count.toLocaleString()})` })) : []; }
  return t.type !== 'table' && Array.isArray(t.views) ? t.views.map((v) => ({ key: v.id, label: `Rows in “${v.name || 'View'}”` })) : [];
}

const viewOf = (t, id) => (id && Array.isArray(t.views) ? t.views.find((v) => v.id === id) || null : null);

/** Columns and rows of a source: { cols, rows }. Live lists have to be read from the other boards first. */
export function readSource(t, view = null) {
  if (t.type === 'table') return readTable(t);
  if (t.type === 'db') { if (!Array.isArray(t.rows) || !Array.isArray(t.fields) || !Array.isArray(t.views)) normalizeDb(t); return dbForChart(t, viewOf(t, view)); }
  if (t.type === 'request') { const d = answerData(t); return d && d.forChart(view || d.lists[0].key); } // null until it's sent, or when the answer changed shape
  return null;
}
export async function loadSource(t, view = null) {
  if (t.type !== 'dblist') return readSource(t, view);
  return dbForChart(await resolveList(t), viewOf(t, view));
}

/** Brings a chart's numbers up to date from a source on its board. True when they changed. */
export function follow(it, board = api.board()) {
  const t = sourceOf(it, board);
  const src = t && readSource(t, it.view);
  return src ? syncChart(it, src) : false;
}

/** The same for charts of a live list, whose numbers come from other boards. */
export async function followList(it, board = api.board()) {
  const t = sourceOf(it, board);
  if (!t || t.type !== 'dblist') return false;
  const src = await loadSource(t, it.view);
  return syncChart(it, src, { away: true });
}
