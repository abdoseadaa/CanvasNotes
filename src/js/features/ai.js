// AI actions on board items, and the AI settings page.
//
// Text actions (format, checklist, bullet points, table) replace the items
// they were run on, or just the selected text when started from the
// formatting bar; Read image and Transcribe add text below the item. Each
// result is one change, so Ctrl+Z undoes it. The provider calls, API keys and
// usage tracking live in main/features/ai.js (x:ai:* channels).

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, registerItemActions, registerSettingsRow, registerCommand } from '../api.js';
import { toast, openMenu } from '../ui.js';
import { newItem, estimateH, itemText, uid } from '../model.js';
import { sanitizeHTML, htmlToText, joinContent, addBarButton } from '../rich.js';
import { tableFromGrid, cellStr } from '../table-model.js';

const TEXTUAL = ['text', 'sticky', 'checklist', 'table'];
const TASK_LABEL = {
  format: 'Format', points: 'Bullet points', todo: 'Checklist', table: 'Table', image: 'Read image', transcribe: 'Transcribe',
};
const PROVIDER_NAME = { anthropic: 'Anthropic', openai: 'OpenAI' };

let state = null; // { config, keys, usage, encryption, perMinute, dev }
let busy = 0;

async function refresh() {
  const r = await window.cn.invoke('x:ai:get');
  if (r && r.ok) state = r;
  return state;
}

const ready = () => !!(state && state.keys[state.config.provider] && state.keys[state.config.provider].set);

// ---------- source text ----------

const STYLE_MARK = { h1: '# ', h2: '## ', bullet: '- ', quote: '> ' };

function sourceText(items) {
  return items.map((it) => {
    if (it.type === 'text') return (STYLE_MARK[it.style] || '') + itemText(it);
    if (it.type === 'checklist') {
      return [it.title ? `${it.title}:` : '', ...(it.rows || []).map((r) => `- [${r.done ? 'x' : ' '}] ${r.text || ''}`)].filter(Boolean).join('\n');
    }
    if (it.type === 'table') {
      return (it.rows || []).map((r) => (it.cols || []).map((c) => cellStr(r.cells ? r.cells[c.id] : '')).join('\t')).join('\n');
    }
    return itemText(it);
  }).filter((s) => s.trim()).join('\n\n');
}

/** In Tidy a bullet belongs to the list around it, so actions take the whole list. */
function expand(items, info) {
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

function textFromBlock(b, style = b.style) {
  const clean = sanitizeHTML(b.html);
  const text = htmlToText(clean);
  const it = newItem('text', { style, text });
  if (/<[a-z]/i.test(clean)) it.html = clean;
  return it;
}

function buildItems(task, result, sources) {
  if (task === 'todo') {
    return [newItem('checklist', {
      title: result.title,
      rows: result.items.map((r) => ({ id: uid(), text: r.text, done: r.done })),
    })];
  }
  if (task === 'table') {
    const grid = [result.columns, ...result.rows];
    return [newItem('table', tableFromGrid(grid))];
  }
  // Blocks: a sticky stays one sticky, everything else becomes text blocks.
  if (sources.length === 1 && sources[0].type === 'sticky' && task !== 'image') {
    const html = result.blocks.map((b) => (b.style === 'bullet' ? `• ${b.html}` : b.html)).join('<br>');
    const t = textFromBlock({ html });
    return [{ ...structuredClone(sources[0]), id: uid(), text: t.text, html: t.html }];
  }
  return result.blocks.map((b) => textFromBlock(b));
}

/** Puts new items in place of `replace` (or after `after`), in both views. */
function place(board, newItems, { replace = [], after = null }) {
  const list = board.items;
  const anchor = replace.length ? replace : [after];
  const idx = Math.min(...anchor.map((it) => list.indexOf(it)).filter((i) => i >= 0));
  const x = Math.min(...anchor.map((it) => it.x || 0));
  let y = replace.length ? Math.min(...anchor.map((it) => it.y || 0)) : (after.y || 0) + (after.h || estimateH(after)) + 16;
  const w = Math.max(...anchor.map((it) => it.w || 0));
  for (const it of newItems) {
    it.x = x;
    it.y = y;
    if (it.type === 'text' || it.type === 'checklist') it.w = Math.max(it.w, Math.min(w, 640));
    delete it.h;
    y += estimateH(it) + 12;
  }
  for (const it of replace) {
    const i = list.indexOf(it);
    if (i >= 0) list.splice(i, 1);
  }
  const at = replace.length ? Math.min(idx, list.length) : idx + 1;
  list.splice(at, 0, ...newItems);
}

// ---------- running ----------

function busyPill(label) {
  const el = h('div', { class: 'ai-busy', role: 'status' }, h('span', { class: 'ai-spin', 'aria-hidden': 'true' }), `${label}…`);
  document.body.append(el);
  return () => el.remove();
}

function fail(r) {
  const setup = r && (r.code === 'setup' || r.code === 'auth' || r.code === 'limit');
  toast(r && r.error ? r.error : 'Something went wrong.', setup ? 8000 : 6000,
    setup ? { label: 'AI settings', onClick: openDialog } : null);
}

/**
 * Runs a task on items. With `part` (from an editor's selectionParts) it
 * works on the selected text of items[0] only.
 */
async function run(task, items, part = null) {
  const board = api.board();
  if (!board) return;
  if (!ready()) { await refresh(); if (!ready()) { openDialog(); return; } }
  const ids = items.map((it) => it.id);
  busy++;
  const done = busyPill(task === 'transcribe' ? 'Transcribing' : task === 'image' ? 'Reading image' : 'Working');
  let r;
  try {
    if (task === 'transcribe') {
      r = await window.cn.invoke('x:ai:transcribe', { file: items[0].file, duration: items[0].duration || 0 });
    } else if (task === 'image') {
      const image = await imageData(items[0]);
      r = await window.cn.invoke('x:ai:run', { task, image, text: items[0].caption ? `Caption: ${items[0].caption}` : '' });
    } else {
      const text = part ? (items[0].type === 'text' ? STYLE_MARK[items[0].style] || '' : '') + part.mid.text : sourceText(items);
      r = await window.cn.invoke('x:ai:run', { task, text });
    }
  } catch (err) {
    r = { ok: false, error: String(err && err.message || err) };
  } finally {
    busy--;
    done();
  }
  refresh();
  if (!r || !r.ok) { fail(r); return; }

  // The board may have changed while we waited.
  const cur = api.board();
  if (!cur || cur.id !== board.id) { toast('The board changed, so the result was not added.'); return; }
  const live = ids.map((id) => cur.items.find((it) => it.id === id)).filter(Boolean);
  if (!live.length) { toast('Those items are gone, so the result was not added.'); return; }

  if (part) {
    if ((live[0].text || '') !== part.all.text) { toast('The text changed while AI was working, so the result was not added.'); return; }
    applyToPart(cur, task, r.result, live[0], part);
    api.change();
    api.rerender();
    const msg = { format: 'Formatted the selection', points: 'Turned the selection into bullet points', todo: 'Turned the selection into a checklist', table: 'Turned the selection into a table' }[task];
    toast(msg, 6000, { label: 'Undo', onClick: () => api.undo() });
    return;
  }

  let made;
  if (task === 'transcribe') {
    made = r.text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).map((p) => newItem('text', { text: p }));
    place(cur, made, { after: live[0] });
  } else if (task === 'image') {
    made = buildItems(task, r.result, live);
    place(cur, made, { after: live[0] });
  } else {
    made = buildItems(task, r.result, live);
    place(cur, made, { replace: live });
  }
  api.change();
  api.rerender();
  const msg = { format: 'Formatted', points: 'Turned into bullet points', todo: 'Turned into a checklist', table: 'Turned into a table', image: 'Added the text from the image', transcribe: 'Added the transcript' }[task];
  toast(msg, 6000, { label: 'Undo', onClick: () => api.undo() });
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
 * it (the part before keeps the block's id); a sticky keeps Format and bullet
 * results inside, and gets a checklist or table below it.
 */
function applyToPart(board, task, result, it, part) {
  const { before, after } = part;
  if (it.type === 'sticky') {
    if (task === 'format' || task === 'points') {
      const inline = textFromBlock({ html: result.blocks.map((b) => (b.style === 'bullet' ? `• ${b.html}` : b.html)).join('<br>') });
      Object.assign(it, withContent(it, joinAll([before, { text: inline.text, html: inline.html || null }, after]), it.id));
      if (!it.html) delete it.html;
      return;
    }
    const made = buildItems(task, result, [{ type: 'text' }]);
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
  const made = buildItems(task, result, [{ type: 'text' }]);
  const pieces = [];
  if (before.text.trim()) pieces.push(withContent(it, before, it.id));
  pieces.push(...made);
  if (after.text.trim()) pieces.push(withContent(it, after));
  place(board, pieces, { replace: [it] });
}

/** The image as JPEG, at most 1568 px on the long side (what vision models use). */
async function imageData(it) {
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

// ---------- menu entries ----------

function actionsFor(items, info) {
  if (!state || !items.length) return [];
  const part = items.length === 1 ? rememberedPart(items[0]) : null;
  if (part) return partEntries(items[0], part);
  const f = state.config.features;
  const entries = [];
  const add = (key, label, ic, list) => entries.push({ label, icon: ic, onClick: () => run(key, list) });
  if (items.length === 1 && items[0].type === 'image' && f.image) add('image', 'Read image', 'scan-text', items);
  else if (items.length === 1 && items[0].type === 'audio' && f.transcribe) add('transcribe', 'Transcribe', 'audio-lines', items);
  else if (items.every((it) => TEXTUAL.includes(it.type))) {
    const list = expand(items, info);
    if (!sourceText(list).trim()) return [];
    const only = (t) => list.length === 1 && list[0].type === t;
    if (f.format && list.some((it) => it.type === 'text' || it.type === 'sticky')) add('format', 'Format', 'wand-sparkles', list);
    if (f.todo && !only('checklist')) add('todo', 'Turn into checklist', 'list-checks', list);
    if (f.points && !list.every((it) => it.type === 'text' && it.style === 'bullet')) add('points', 'Turn into bullet points', 'list', list);
    if (f.table && !only('table')) add('table', 'Turn into table', 'table', list);
  }
  if (!entries.length) return [];
  if (!ready()) return [{ heading: 'AI' }, { label: 'Set up AI…', icon: 'sparkles', onClick: openDialog }];
  return [{ heading: 'AI' }, ...entries];
}

// ---------- selected text ----------

/** The board item an editor belongs to. */
function itemForEditor(ed) {
  const board = api.board();
  if (!board) return null;
  for (let el = ed.root.closest('[data-id]'); el; el = el.parentElement && el.parentElement.closest('[data-id]')) {
    const it = board.items.find((i) => i.id === el.dataset.id);
    if (it) return it;
  }
  return null;
}

function selectionMenu(ed, btn) {
  const it = itemForEditor(ed);
  const part = ed.selectionParts();
  if (!it || !part || !part.mid.text.trim()) return;
  const board = api.board();
  const mode = ed.root.closest('.sitem') ? 'space' : 'tidy';
  const rect = btn.getBoundingClientRect();
  const at = { x: rect.left, y: rect.bottom + 4 };
  // The whole block selected: same as the block's own menu.
  if (!part.before.text.trim() && !part.after.text.trim()) {
    const entries = actionsFor([it], { mode, board });
    if (entries.length) openMenu(at, entries);
    return;
  }
  const entries = partEntries(it, part);
  if (entries.length) openMenu(at, entries);
}

/** Menu entries that work on the selected part of one item. */
function partEntries(it, part) {
  if (!ready()) return [{ heading: 'AI' }, { label: 'Set up AI…', icon: 'sparkles', onClick: openDialog }];
  const f = state.config.features;
  const entries = [{ heading: 'AI on selected text' }];
  const add = (key, label, ic) => entries.push({ label, icon: ic, onClick: () => { lastSel = null; run(key, [it], part); } });
  if (f.format) add('format', 'Format', 'wand-sparkles');
  if (f.todo) add('todo', 'Turn into checklist', 'list-checks');
  if (f.points) add('points', 'Turn into bullet points', 'list');
  if (f.table) add('table', 'Turn into table', 'table');
  return entries.length > 1 ? entries : [];
}

// The last text selected inside a block, so the block's menu (which takes
// focus away from the text) still knows what was selected. Cleared when the
// selection collapses in an editor, or on a click anywhere but a menu,
// the block handle or the selection toolbar.
let lastSel = null; // { id, part }

function trackSelection() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return;
  const node = sel.anchorNode;
  const el = node && (node.nodeType === 1 ? node : node.parentElement);
  const root = el && el.closest('.rt');
  if (!root || !root.cnEditor || !root.contains(sel.focusNode)) return;
  if (sel.isCollapsed) { lastSel = null; return; }
  const it = itemForEditor(root.cnEditor);
  const part = root.cnEditor.selectionParts();
  if (!it || !part || !part.mid.text.trim() || (it.type !== 'text' && it.type !== 'sticky')) { lastSel = null; return; }
  lastSel = { id: it.id, part };
}

/** The remembered selection for this item, if it's still a real part of it. */
function rememberedPart(it) {
  if (!lastSel || lastSel.id !== it.id) return null;
  const { part } = lastSel;
  if ((it.text || '') !== part.all.text) { lastSel = null; return null; }
  if (!part.before.text.trim() && !part.after.text.trim()) return null; // the whole block
  return part;
}

function barVisible(ed) {
  if (!state || busy > 2) return false;
  const f = state.config.features;
  if (!(f.format || f.todo || f.points || f.table)) return false;
  const it = itemForEditor(ed);
  return !!it && (it.type === 'text' || it.type === 'sticky');
}

// ---------- settings page ----------
// A full page over the board area (topbar and view); the sidebar stays.
// Opening a board, or Back / Escape, closes it.

let dialog = null;

function closeDialog() {
  if (!dialog) return;
  document.removeEventListener('keydown', dialog.key, true);
  dialog.off();
  dialog.el.remove();
  dialog = null;
  const v = document.getElementById('view');
  if (v) v.removeAttribute('inert');
}

const money = (v) => (v < 0.01 && v > 0 ? `$${v.toFixed(4)}` : `$${(v || 0).toFixed(2)}`);
const tokens = (v) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}k` : String(v || 0));

async function save(patch) {
  const r = await window.cn.invoke('x:ai:setConfig', patch);
  if (r && r.ok) state = r; else toast(r && r.error || 'Couldn\'t save.');
  return r && r.ok;
}

function field(label, control, hint) {
  return h('div', { class: 'ai-field' },
    h('div', { class: 'ai-field-label' }, label),
    control,
    hint ? h('div', { class: 'ai-hint' }, hint) : null);
}

function select(options, value, onChange) {
  const s = h('select', { class: 'ai-select' }, options.map(([v, l]) => h('option', { value: v }, l)));
  s.value = value;
  s.addEventListener('change', () => onChange(s.value));
  return s;
}

function toggle(label, hint, checked, onChange, disabled = false) {
  const input = h('input', { type: 'checkbox', class: 'switch-input' });
  input.checked = !!checked;
  input.disabled = disabled;
  input.addEventListener('change', () => onChange(input.checked));
  return h('label', { class: `set-row${disabled ? ' dim' : ''}` },
    h('span', { class: 'set-text' }, h('span', { class: 'set-label' }, label), hint ? h('span', { class: 'set-hint' }, hint) : null),
    input, h('span', { class: 'switch', 'aria-hidden': 'true' }));
}

async function openDialog() {
  if (dialog) return;
  await refresh();
  if (!state) { toast('AI settings are unavailable.'); return; }
  const main = document.getElementById('main');
  if (!main) return;
  const body = h('div', { class: 'ai-body' });
  const b = api.board();
  const el = h('section', { class: 'ai-page', 'aria-label': 'AI settings' },
    h('header', { class: 'ai-page-bar' },
      h('button', { class: 'ai-back', onclick: closeDialog, title: 'Back (Esc)' }, icon('arrow-left', 16),
        h('span', {}, b ? `Back to ${b.title || 'Untitled'}` : 'Back'))),
    h('div', { class: 'ai-scroll' },
      h('div', { class: 'ai-col' },
        h('div', { class: 'ai-page-head' },
          h('div', { class: 'ai-page-icon' }, icon('sparkles', 22)),
          h('div', {},
            h('h1', { class: 'ai-page-title' }, 'AI'),
            h('p', { class: 'ai-page-sub' }, 'Format notes, turn them into checklists, bullet points or tables, read images and transcribe voice notes, with your own Anthropic or OpenAI key.'))),
        body)));
  const key = (e) => {
    if (e.key !== 'Escape' || e.target.closest('select, input')) return;
    if (document.querySelector('.menu, .popover')) return;
    e.stopPropagation();
    closeDialog();
  };
  document.addEventListener('keydown', key, true);
  const unsub = window.cn.on('x:ai:usage', (u) => { if (state) state.usage = u; if (dialog) renderUsage(); });
  const unOpen = on('board:opened', () => closeDialog());
  // Clicking the open board in the sidebar doesn't reopen it, so close on any board click too.
  const side = (e) => { if (e.target.closest('#board-list [data-id], #board-list .board-item, #new-board')) closeDialog(); };
  document.addEventListener('click', side, true);
  main.append(el);
  const v = document.getElementById('view');
  if (v) v.setAttribute('inert', '');
  dialog = { el, key, off: () => { if (typeof unsub === 'function') unsub(); unOpen(); document.removeEventListener('click', side, true); } };

  let models = { anthropic: null, openai: null };
  let transcribeModels = [];
  const usageBox = h('div', { class: 'ai-usage' });

  async function loadModels(provider, refreshList = false) {
    if (!state.keys[provider].set) { models[provider] = []; return; }
    const r = await window.cn.invoke('x:ai:models', provider, refreshList);
    if (r && r.ok) {
      models[provider] = r.list;
      if (provider === 'openai') transcribeModels = r.transcribe || [];
    } else {
      models[provider] = [];
      toast(r && r.error || 'Couldn\'t load the models.');
    }
  }

  function renderUsage() {
    const u = state.usage;
    const pct = u.limit > 0 ? Math.min(100, (u.cost / u.limit) * 100) : 100;
    const by = Object.entries(u.byTask || {}).sort((a, b) => b[1].cost - a[1].cost);
    const limitInput = h('input', { class: 'pop-input ai-limit', type: 'number', min: '0', step: '1', value: String(u.limit), 'aria-label': 'Monthly limit in dollars' });
    const setLimit = async (v) => {
      v = Math.max(0, Math.round(Number(v) * 100) / 100);
      if (!Number.isFinite(v)) return;
      if (await save({ limit: v })) renderUsage();
    };
    limitInput.addEventListener('change', () => setLimit(limitInput.value));
    usageBox.replaceChildren(...[
      h('div', { class: 'ai-usage-top' },
        h('div', {}, h('span', { class: 'ai-big' }, money(u.cost)), h('span', { class: 'ai-of' }, ` of ${money(u.limit)} this month`)),
        h('div', { class: 'ai-hint' }, `${u.calls} request${u.calls === 1 ? '' : 's'} · ${tokens(u.in)} in · ${tokens(u.out)} out`)),
      h('div', { class: `ai-bar${pct >= 90 ? ' warn' : ''}` }, h('div', { style: { width: `${pct}%` } })),
      by.length ? h('div', { class: 'ai-by' }, by.map(([t, v]) => h('div', { class: 'ai-by-row' },
        h('span', {}, TASK_LABEL[t] || t), h('span', { class: 'ai-hint' }, `${v.calls} · ${money(v.cost)}`)))) : null,
      h('div', { class: 'ai-limit-row' },
        h('span', { class: 'set-label' }, 'Monthly limit'),
        h('div', { class: 'ai-stepper' },
          h('button', { class: 'ibtn', title: 'Lower the limit by $1', 'aria-label': 'Lower the limit', onclick: () => setLimit(Math.max(0, u.limit - 1)) }, icon('minus', 14)),
          h('span', { class: 'ai-dollar' }, '$'), limitInput,
          h('button', { class: 'ibtn', title: 'Raise the limit by $1', 'aria-label': 'Raise the limit', onclick: () => setLimit(u.limit + 1) }, icon('plus', 14)))),
      h('div', { class: 'ai-hint' }, 'AI actions stop when this month\'s estimated cost reaches the limit. Costs are estimates from token counts; your provider\'s bill is the final word.'),
      h('div', { class: 'ai-row-end' },
        h('span', { class: 'ai-hint' }, `All time: ${money(u.total.cost)} · ${u.total.calls} requests`),
        h('button', {
          class: 'ai-link', onclick: async () => {
            if (!confirm('Reset this month\'s usage count? This doesn\'t change your provider\'s bill.')) return;
            const r = await window.cn.invoke('x:ai:resetUsage');
            if (r && r.ok) { state = r; renderUsage(); }
          },
        }, 'Reset this month'))].filter(Boolean));
  }

  function keyBlock(provider) {
    const k = state.keys[provider];
    const name = PROVIDER_NAME[provider];
    const err = h('div', { class: 'pop-err' });
    if (k.set) {
      return h('div', { class: 'ai-key' },
        h('div', { class: 'ai-key-set' }, icon('key-round', 15),
          h('span', {}, k.source === 'env' ? `Using the key from .env (${k.hint}), development only` : `Key saved (${k.hint})`)),
        k.source === 'saved' ? h('button', {
          class: 'ai-link danger', onclick: async () => {
            const r = await window.cn.invoke('x:ai:setKey', provider, null);
            if (r && r.ok) { state = r; models[provider] = []; render(); }
          },
        }, 'Remove') : null);
    }
    const input = h('input', { class: 'pop-input', type: 'password', placeholder: `${name} API key`, autocomplete: 'off', spellcheck: 'false', 'aria-label': `${name} API key` });
    const btn = h('button', { class: 'ai-btn' }, 'Save');
    const submit = async () => {
      if (!input.value.trim()) return;
      btn.disabled = true;
      btn.textContent = 'Checking…';
      err.textContent = '';
      const r = await window.cn.invoke('x:ai:setKey', provider, input.value);
      input.value = '';
      btn.disabled = false;
      btn.textContent = 'Save';
      if (r && r.ok) { state = r; models[provider] = null; render(); } else err.textContent = r && r.error || 'Couldn\'t save the key.';
    };
    btn.addEventListener('click', submit);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    const where = provider === 'anthropic' ? 'platform.claude.com' : 'platform.openai.com';
    return h('div', { class: 'ai-key' },
      h('div', { class: 'pop-row' }, input, btn), err,
      h('div', { class: 'ai-hint' }, `Get a key at ${where}. It's checked, then stored encrypted on this PC. Requests go straight from this PC to ${name}.`));
  }

  async function render() {
    const c = state.config;
    const p = c.provider;
    if (models[p] === null) { body.replaceChildren(h('div', { class: 'ai-hint' }, 'Loading models…')); await loadModels(p); }
    if (state.keys.openai.set && !models.openai) await loadModels('openai');
    const list = models[p] || [];
    const cur = list.find((m) => m.id === c.model[p]);
    const kids = [];

    kids.push(h('div', { class: 'ai-section' }, 'Provider'),
      h('div', { class: 'ai-seg', role: 'radiogroup', 'aria-label': 'Provider' }, ['anthropic', 'openai'].map((v) => h('button', {
        class: v === p ? 'on' : '', role: 'radio', 'aria-checked': String(v === p),
        onclick: async () => { if (v !== p && await save({ provider: v })) render(); },
      }, PROVIDER_NAME[v]))),
      keyBlock(p));

    if (state.keys[p].set) {
      const opts = list.map((m) => [m.id, m.name]);
      if (c.model[p] && !cur) opts.unshift([c.model[p], `${c.model[p]} (not available)`]);
      if (!c.model[p]) opts.unshift(['', 'Choose a model']);
      const modelSel = select(opts, c.model[p] || '', async (v) => { if (await save({ model: { [p]: v } })) render(); });
      const refreshBtn = h('button', { class: 'ibtn', title: 'Refresh the model list', 'aria-label': 'Refresh the model list', onclick: async () => { await loadModels(p, true); render(); } }, icon('refresh-cw', 14));
      kids.push(h('div', { class: 'ai-section' }, 'Model'),
        field('Model', h('div', { class: 'pop-row' }, modelSel, refreshBtn),
          cur && cur.price ? `About $${cur.price.in} in / $${cur.price.out} out per million tokens${cur.price.custom ? ' (your price)' : ''}.` : (cur ? 'No price known for this model, so its cost counts as $0. Add one below.' : null)));
      const efforts = cur ? cur.effort : [];
      if (efforts.length) {
        const val = efforts.includes(c.effort[p]) || c.effort[p] === 'default' ? c.effort[p] : 'default';
        kids.push(field('Effort', select([['default', 'Model default'], ...efforts.map((e) => [e, e[0].toUpperCase() + e.slice(1)])], val,
          (v) => save({ effort: { [p]: v } })), 'Lower is faster and cheaper. Low suits these quick edits.'));
      }
      if (p === 'anthropic' && cur) {
        kids.push(toggle('Thinking', cur.thinkingLocked ? 'Always on for this model. Use effort to control how much it thinks.'
          : 'Lets the model reason before answering. Off is faster and cheaper.',
        cur.thinkingLocked || c.thinking !== 'off', (v) => save({ thinking: v ? 'adaptive' : 'off' }), cur.thinkingLocked));
      }
      if (cur) {
        const pin = h('input', { class: 'pop-input', type: 'number', min: '0', step: '0.01', value: cur.price ? String(cur.price.in) : '', placeholder: 'Input', 'aria-label': 'Input price per million tokens' });
        const pout = h('input', { class: 'pop-input', type: 'number', min: '0', step: '0.01', value: cur.price ? String(cur.price.out) : '', placeholder: 'Output', 'aria-label': 'Output price per million tokens' });
        const setPrice = async () => {
          const a = parseFloat(pin.value);
          const b = parseFloat(pout.value);
          if (pin.value === '' && pout.value === '') { await save({ price: { model: cur.id, value: null } }); await loadModels(p); render(); return; }
          if (Number.isFinite(a) && Number.isFinite(b)) { await save({ price: { model: cur.id, value: [a, b] } }); await loadModels(p); render(); }
        };
        pin.addEventListener('change', setPrice);
        pout.addEventListener('change', setPrice);
        kids.push(h('details', { class: 'ai-details' }, h('summary', {}, 'Price used for cost estimates'),
          h('div', { class: 'pop-row ai-price' }, h('span', { class: 'ai-dollar' }, '$'), pin, h('span', { class: 'ai-dollar' }, '/'), pout, h('span', { class: 'ai-hint' }, 'per 1M tokens')),
          h('div', { class: 'ai-hint' }, 'Clear both to go back to the built-in price.')));
      }
    }

    const f = c.features;
    const hasOpenAI = state.keys.openai.set;
    kids.push(h('div', { class: 'ai-section' }, 'Actions'),
      h('div', { class: 'ai-hint ai-under' }, 'Select cards in Space and click the sparkles button, or open a block\'s menu in Tidy.'),
      toggle('Format', 'Cleans up spacing, typos, headings and lists.', f.format, (v) => save({ features: { format: v } })),
      toggle('Turn into checklist', null, f.todo, (v) => save({ features: { todo: v } })),
      toggle('Turn into bullet points', null, f.points, (v) => save({ features: { points: v } })),
      toggle('Turn into table', null, f.table, (v) => save({ features: { table: v } })),
      toggle('Read image', 'Copies the text in an image, or describes it.', f.image, (v) => save({ features: { image: v } })),
      toggle('Transcribe voice notes', hasOpenAI ? 'Uses OpenAI, whichever provider is chosen above.' : 'Needs an OpenAI key, since Claude\'s API doesn\'t take audio.',
        f.transcribe, async (v) => { if (await save({ features: { transcribe: v } })) render(); }));
    if (!hasOpenAI && f.transcribe && p !== 'openai') kids.push(keyBlock('openai'));
    if (hasOpenAI && f.transcribe) {
      const tm = transcribeModels.length ? transcribeModels : ['gpt-4o-mini-transcribe', 'gpt-4o-transcribe', 'whisper-1'];
      const rate = (m) => (state.perMinute[m] ? ` · $${state.perMinute[m]}/min` : '');
      kids.push(field('Transcription model', select(tm.map((m) => [m, m + rate(m)]), c.transcribeModel, (v) => save({ transcribeModel: v }))));
    }

    kids.push(h('div', { class: 'ai-section' }, 'Usage'), usageBox);
    // Each heading and what follows it becomes one card.
    const cards = [];
    for (const k of kids.filter(Boolean)) {
      if (k.classList && k.classList.contains('ai-section')) cards.push(h('div', { class: 'ai-card' }, k));
      else if (cards.length) cards[cards.length - 1].append(k);
    }
    body.replaceChildren(...cards);
    renderUsage();
  }

  render();
}

// ---------- setup ----------

export function setup() {
  refresh().catch(() => {});
  registerItemActions((items, info) => (busy > 2 ? [] : actionsFor(items, info)));
  registerSettingsRow((close) => {
    const b = h('button', { class: 'set-row ai-set-row', onclick: () => { close(); openDialog(); } },
      h('span', { class: 'set-text' },
        h('span', { class: 'set-label' }, 'AI'),
        h('span', { class: 'set-hint' }, 'Provider, API key, model, actions and usage')),
      icon('chevron-right', 16));
    return b;
  });
  registerCommand({ id: 'ai.settings', label: 'AI settings', icon: 'sparkles', run: openDialog });
  document.addEventListener('selectionchange', trackSelection);
  document.addEventListener('pointerdown', (e) => {
    const t = e.target;
    if (t.closest && t.closest('.rt, .menu, .grip, .sel-ai, .rt-bar, .selbar')) return;
    lastSel = null;
  }, true);
  addBarButton({ icon: 'sparkles', text: 'AI', label: 'AI actions on the selected text', visible: barVisible, run: selectionMenu });
}
