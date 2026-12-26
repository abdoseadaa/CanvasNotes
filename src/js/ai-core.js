// AI for feature modules: state, running a task, and the action registry behind
// the AI menus. Provider calls, keys and usage live in the main process
// (main/features/ai.js); what a task asks for is in main/ai-tasks/*.js.
//
// A feature adds a task there, then an action here:
//   registerAiAction({ key: 'summarize', label: 'Summarize', icon: 'text-quote', order: 20,
//     when: (items) => isTextual(items),
//     run: (items, info) => runOnItems('summarize', items, { ...info, where: 'after', done: 'Added a summary' }) });
// or calls runAi() itself and does what it wants with the result.

import { h } from './dom.js';
import { api } from './api.js';
import { isViewOnly } from './shared-boards.js';
import { sayViewOnly } from './view-only.js';
import { toast } from './ui.js';
import { newItem, estimateH, itemText, uid } from './model.js';
import { sanitizeHTML, htmlToText, joinContent } from './rich.js';
import { tableFromGrid, tableReader } from './table-model.js';
import { moveTask } from './due-core.js';
import { codeFence, mathFence, requestAsCode } from './code-text.js';

const TEXTUAL = ['text', 'sticky', 'checklist', 'table', 'db', 'code', 'math'];
export const isTextual = (items) => items.length > 0 && items.every((it) => TEXTUAL.includes(it.type));

/**
 * Code, equations and databases are only read, never rewritten: runOnItems() puts a result
 * after them instead of in their place. Actions that edit wording can use this
 * in `when` to stay off them.
 */
export const hasVerbatim = (items) => items.some((it) => it.type === 'code' || it.type === 'math' || it.type === 'db' || it.type === 'request');

// ---------- state ----------

let state = null; // { config, keys, usage, features, encryption, perMinute, pictures, dev }
let running = 0;
let settingsPage = () => {};

export const aiState = () => state;
export const setAiState = (s) => { state = s; };
export const aiBusy = () => running;

export async function refreshAi() {
  const r = await window.cn.invoke('x:ai:get');
  if (r && r.ok) state = r;
  return state;
}

/** A key is set for the chosen provider. */
export const aiReady = () => !!(state && state.keys[state.config.provider] && state.keys[state.config.provider].set);
/** The user hasn't switched this action off in AI settings. */
export const aiFeatureOn = (key) => !!state && state.config.features[key] !== false;

export const openAiSettings = () => settingsPage();
export const setAiSettingsPage = (fn) => { settingsPage = fn; };

// ---------- source text ----------

export const STYLE_MARK = { h1: '# ', h2: '## ', bullet: '- ', quote: '> ' };

/** Items as plain text for the model, with light Markdown marks for headings, bullets and to-dos. */
export function sourceText(items) {
  return items.map((it) => {
    if (it.type === 'text') return (STYLE_MARK[it.style] || '') + itemText(it);
    if (it.type === 'checklist') {
      return [it.title ? `${it.title}:` : '', ...(it.rows || []).map((r) => `- [${r.done ? 'x' : ' '}] ${r.text || ''}`)].filter(Boolean).join('\n');
    }
    if (it.type === 'table') {
      const read = tableReader(it); // formulas as their results
      return (it.rows || []).map((r) => (it.cols || []).map((c) => read(r, c)).join('\t')).join('\n');
    }
    if (it.type === 'code') return codeFence(it);
    if (it.type === 'request') return codeFence(requestAsCode(it));
    if (it.type === 'math') return mathFence(it);
    return itemText(it);
  }).filter((s) => s.trim()).join('\n\n');
}

/** In Tidy a bullet belongs to the list around it, so actions take the whole list. */
export function expandList(items, info) {
  if (info.mode !== 'tidy' || items.length !== 1) return items;
  const it = items[0];
  const board = info.board || api.board();
  if (!board || it.type !== 'text' || it.style !== 'bullet') return items;
  const list = board.items;
  let a = list.indexOf(it);
  let b = a;
  const isBullet = (x) => x && x.type === 'text' && x.style === 'bullet';
  while (isBullet(list[a - 1])) a--;
  while (isBullet(list[b + 1])) b++;
  return list.slice(a, b + 1);
}

// ---------- building results ----------

/** A text item from one { style, html } block of a model's answer (sanitized). */
export function textFromBlock(b, style = b.style) {
  const clean = sanitizeHTML(b.html);
  const text = htmlToText(clean);
  const it = newItem('text', { style, text });
  if (/<[a-z]/i.test(clean)) it.html = clean;
  return it;
}

/**
 * Items for a task's result: { items } makes a checklist, { columns, rows } a
 * table and { blocks } text. A single sticky in `sources` stays a sticky.
 */
export function buildItems(result, sources = []) {
  if (Array.isArray(result.items)) {
    return [newItem('checklist', {
      title: result.title,
      rows: result.items.map((r) => ({ id: uid(), text: r.text, done: r.done, ...(r.due ? { due: r.due } : {}) })),
    })];
  }
  if (Array.isArray(result.columns)) {
    const grid = [result.columns, ...result.rows];
    return [newItem('table', tableFromGrid(grid))];
  }
  // Blocks: a sticky stays one sticky, everything else becomes text blocks.
  if (sources.length === 1 && sources[0].type === 'sticky') {
    const html = result.blocks.map((b) => (b.style === 'bullet' ? `• ${b.html}` : b.html)).join('<br>');
    const t = textFromBlock({ html });
    return [{ ...structuredClone(sources[0]), id: uid(), text: t.text, html: t.html }];
  }
  return result.blocks.map((b) => textFromBlock(b));
}

/**
 * Puts new items in place of `replace`, or right after `after` or before
 * `before`, in both views. Call api.change() and api.rerender() afterwards.
 */
export function place(board, newItems, { replace = [], after = null, before = null }) {
  const list = board.items;
  const anchor = replace.length ? replace : [after || before];
  const idx = Math.min(...anchor.map((it) => list.indexOf(it)).filter((i) => i >= 0));
  const x = Math.min(...anchor.map((it) => it.x || 0));
  let y = after && !replace.length ? (after.y || 0) + (after.h || estimateH(after)) + 16 : Math.min(...anchor.map((it) => it.y || 0));
  const w = Math.max(...anchor.map((it) => it.w || 0));
  for (const it of newItems) {
    it.x = x;
    it.y = y;
    if (it.type === 'text' || it.type === 'checklist') it.w = Math.max(it.w, Math.min(w, 640));
    delete it.h;
    y += estimateH(it) + 12;
  }
  // Above an item: move up by the height of what was added.
  if (before && !after && !replace.length) {
    const up = y - (before.y || 0);
    for (const it of newItems) it.y -= up + 4;
  }
  for (const it of replace) {
    const i = list.indexOf(it);
    if (i >= 0) list.splice(i, 1);
  }
  const at = after && !replace.length ? idx + 1 : Math.min(idx, list.length);
  list.splice(at, 0, ...newItems);
}

/** An item like `it` holding `content` ({ html, text }). */
function withContent(it, content, id = uid()) {
  const out = { ...structuredClone(it), id, text: content.text };
  if (content.html) out.html = content.html; else delete out.html;
  return out;
}

const LINE = { text: '\n', html: null };
const joinAll = (parts) => parts.filter((p) => p && p.text.trim()).reduce((a, b) => (a ? joinContent(joinContent(a, LINE), b) : b), null);

/**
 * Puts a result in place of the selected text. A text block is split around
 * it (the part before keeps the block's id); a sticky keeps text
 * results inside, and gets a checklist or table below it.
 */
export function applyToPart(board, result, it, part) {
  const { before, after } = part;
  if (it.type === 'sticky') {
    if (Array.isArray(result.blocks)) {
      const inline = textFromBlock({ html: result.blocks.map((b) => (b.style === 'bullet' ? `• ${b.html}` : b.html)).join('<br>') });
      Object.assign(it, withContent(it, joinAll([before, { text: inline.text, html: inline.html || null }, after]), it.id));
      if (!it.html) delete it.html;
      return;
    }
    const made = buildItems(result);
    const rest = joinAll([before, after]);
    if (rest) {
      it.text = rest.text;
      if (rest.html) it.html = rest.html; else delete it.html;
      place(board, made, { after: it });
    } else {
      place(board, made, { replace: [it] });
    }
    return;
  }
  const made = buildItems(result);
  const pieces = [];
  if (before.text.trim()) pieces.push(withContent(it, before, it.id));
  pieces.push(...made);
  if (after.text.trim()) pieces.push(withContent(it, after));
  place(board, pieces, { replace: [it] });
}

/** The image as JPEG, at most 1568 px on the long side (what vision models use). */
export async function imageData(it) {
  const img = new Image();
  img.src = `media/${encodeURIComponent(it.file)}`;
  await img.decode();
  const k = Math.min(1, 1568 / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.naturalWidth * k));
  c.height = Math.max(1, Math.round(img.naturalHeight * k));
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  return { mediaType: 'image/jpeg', data: c.toDataURL('image/jpeg', 0.88).split(',')[1] };
}

// ---------- running ----------

/** Shows "label…" at the bottom until the returned function is called. */
export function busyPill(label) {
  const el = h('div', { class: 'ai-busy', role: 'status' }, h('span', { class: 'ai-spin', 'aria-hidden': 'true' }), `${label}…`);
  document.body.append(el);
  return () => el.remove();
}

/** Shows a failed result ({ error, code }), with a way to AI settings when that helps. */
export function aiFail(r) {
  const setup = r && (r.code === 'setup' || r.code === 'auth' || r.code === 'limit');
  toast(r && r.error ? r.error : 'Something went wrong.', setup ? 8000 : 6000,
    setup ? { label: 'AI settings', onClick: openAiSettings } : null);
}

/** Opens AI settings and returns false when no key is set up yet. */
export async function ensureAi() {
  if (aiReady()) return true;
  await refreshAi();
  if (aiReady()) return true;
  openAiSettings();
  return false;
}

/**
 * Calls one x:ai channel with the busy pill and error toasts.
 * Resolves with the response, or null when it failed (already shown).
 * onError(response) takes the place of the toast.
 */
export async function aiCall(channel, req, { label = 'Working', quiet = false, onError = aiFail } = {}) {
  running++;
  const done = quiet ? () => {} : busyPill(label);
  let r;
  try { r = await window.cn.invoke(channel, req); } catch (err) { r = { ok: false, error: String(err && err.message || err) }; } finally { running--; done(); }
  refreshAi().catch(() => {});
  if (!r || !r.ok) { onError(r); return null; }
  return r;
}

/**
 * Runs a task. Resolves with its result, or null when it failed or AI isn't
 * set up (both already shown). `options` go to the task's system(options).
 */
export async function runAi(task, { text = '', options = {}, image = null, label, quiet, onError } = {}) {
  if (!(await ensureAi())) return null;
  const r = await aiCall('x:ai:run', { task, text, options, image }, { label, quiet, onError });
  return r && r.result;
}

export const undoToast = (msg) => toast(msg, 6000, { label: 'Undo', onClick: () => api.undo() });

/**
 * Remembers the open board and some of its items while something slow runs.
 * The returned function gives { board, items } as they are now, or null (with
 * a toast) when the board was switched or the items are gone.
 */
export function holdItems(items) {
  const board = api.board();
  const ids = items.map((it) => it.id);
  return () => {
    const cur = api.board();
    if (!cur || !board || cur.id !== board.id) { toast('The board changed, so the result was not added.'); return null; }
    const live = ids.map((id) => cur.items.find((it) => it.id === id)).filter(Boolean);
    if (ids.length && !live.length) { toast('Those items are gone, so the result was not added.'); return null; }
    return { board: cur, items: live };
  };
}

/**
 * Runs a task on items and puts the result on the board as one undo step.
 *   part    selected text of items[0] (from the menu info); only that is sent
 *   where   'replace' (default) | 'after' | 'before' the items
 *   build   (result, items) => new items; default buildItems
 *   options, text, image, label (while busy), done (toast text)
 * Resolves with the result, or null.
 */
export async function runOnItems(task, items, { part = null, where = 'replace', build: make = buildItems, options = {}, text, image = null, label, done = 'Done' } = {}) {
  if (isViewOnly(api.openId())) { sayViewOnly(true); return null; }
  if (!items.length || !(await ensureAi())) return null;
  if (where === 'replace' && !part && hasVerbatim(items)) where = 'after';
  const held = holdItems(items);
  if (text == null) text = part ? (items[0].type === 'text' ? STYLE_MARK[items[0].style] || '' : '') + part.mid.text : sourceText(items);
  const result = await runAi(task, { text, options, image, label });
  if (!result) return null;
  const now = held();
  if (!now) return null;
  const { board, items: live } = now;
  if (part && where === 'replace') {
    if ((live[0].text || '') !== part.all.text) { toast('The text changed while AI was working, so the result was not added.'); return null; }
    applyToPart(board, result, live[0], part);
  } else {
    const made = make(result, where === 'replace' ? live : []);
    if (!made || !made.length) return null;
    // A rewritten block keeps its due date and Kanban column.
    if (where === 'replace' && live.length === 1 && made.length === 1 && made[0].type === 'text') moveTask(live[0], made[0]);
    const order = [...live].sort((a, b) => board.items.indexOf(a) - board.items.indexOf(b));
    // After several cards in Space: below the lowest one.
    const lowest = api.mode() === 'space' ? live.reduce((a, b) => ((b.y || 0) + estimateH(b) > (a.y || 0) + estimateH(a) ? b : a)) : order[order.length - 1];
    const highest = api.mode() === 'space' ? live.reduce((a, b) => ((b.y || 0) < (a.y || 0) ? b : a)) : order[0];
    place(board, made, where === 'after' ? { after: lowest } : where === 'before' ? { before: highest } : { replace: live });
  }
  api.change();
  api.rerender();
  undoToast(done);
  return result;
}

// ---------- action registry ----------

const actions = [];

/**
 * Adds an entry to the AI menus (block menu, block selection, Space selection
 * and the text formatting bar).
 *   key       feature key from the task: its switch in AI settings hides the entry
 *   label, icon, order   order: 10s turn into, 20s write, 30s read and learn, 40s space, 90s media
 *   when(items, info)    show it for these items? Called often; keep it cheap.
 *                        Return an array to run on those items instead.
 *   run(items, info)     info: { part, mode, board }. part is the selected text
 *                        of items[0] ({ before, mid, after, all }), or null
 *   children(items, info)  menu entries for a submenu, instead of run
 *   parts     false when the action can't work on selected text (default true)
 */
export function registerAiAction(a) {
  const i = actions.findIndex((x) => x.label === a.label && x.key === a.key);
  if (i >= 0) actions[i] = a; else actions.push(a);
  actions.sort((x, y) => (x.order ?? 50) - (y.order ?? 50));
}

/** Menu entries for items, or for the selected text `part` of items[0]. */
export function aiEntries(items, info = {}, part = null) {
  if (!state || !items.length) return [];
  const full = { ...info, part };
  const entries = [];
  for (const a of actions) {
    if (!aiFeatureOn(a.key) || (part && a.parts === false)) continue;
    let ok;
    try { ok = a.when ? a.when(items, full) : isTextual(items); } catch (err) { console.error(err); continue; }
    if (!ok) continue;
    const list = Array.isArray(ok) ? ok : items;
    const base = { label: a.label, icon: a.icon };
    entries.push(a.children ? { ...base, children: () => a.children(list, full) } : { ...base, onClick: () => a.run(list, full) });
  }
  if (!entries.length) return [];
  if (!aiReady()) return [{ heading: 'AI' }, { label: 'Set up AI…', icon: 'sparkles', onClick: openAiSettings }];
  return [{ heading: part ? 'AI on selected text' : 'AI' }, ...entries];
}
