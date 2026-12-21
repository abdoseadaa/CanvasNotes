// Generate with AI: a small popover that asks what to create and puts the
// result on the board. Also: suggest a title and tags for a board.
//
// Prompts and checks on the answers are in main/ai-tasks/generate.js.

import { h, iconBtn } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, registerInsert, registerCommand, registerBoardMenu } from '../api.js';
import { toast } from '../ui.js';
import { newItem, placeBelow, estimateH, itemTags } from '../model.js';
import { sizeOf, freeTop } from '../free-spot.js';
import { setRich } from '../rich.js';
import { ensureAi, runAi, aiFeatureOn, openAiSettings, sourceText, buildItems, place, holdItems, undoToast } from '../ai-core.js';

const KINDS = [
  { key: 'auto', label: 'Auto', icon: 'sparkles' },
  { key: 'table', label: 'Table', icon: 'table' },
  { key: 'text', label: 'Text', icon: 'type' },
  { key: 'list', label: 'List', icon: 'list' },
  { key: 'checklist', label: 'Checklist', icon: 'list-checks' },
];
const EXAMPLES = [
  ['20 sample customers with name, email and city', 'table'],
  ['A packing list for a weekend trip', 'checklist'],
  ['Placeholder text, 2 paragraphs', 'text'],
  ['10 icebreaker questions for a team meeting', 'list'],
];
const MAX_REQUEST = 4000;
const MAX_CONTEXT = 50000;

function placePopover(el, rect) {
  const r = el.getBoundingClientRect();
  const x = Math.max(8, Math.min(rect.left, innerWidth - r.width - 8));
  let y = rect.bottom + 6;
  if (y + r.height > innerHeight - 8) y = Math.max(8, Math.min(rect.top - r.height - 6, innerHeight - r.height - 8));
  el.style.left = `${Math.round(x)}px`;
  el.style.top = `${Math.round(y)}px`;
}

async function usable(key) {
  if (!(await ensureAi())) return false;
  if (aiFeatureOn(key)) return true;
  toast('This action is turned off in AI settings.', 6000, { label: 'AI settings', onClick: openAiSettings });
  return false;
}

// ---------- the popover ----------

let openPop = null; // closes the open popover

/** Asks for a request and runs it. Resolves with { result, request }, or null when cancelled. */
function askGenerate(rect, start = {}) {
  if (openPop) openPop();
  return new Promise((resolve) => {
    const board = api.board();
    let kind = start.kind || 'auto';
    let run = 0; // the current request; a cancelled one is ignored when it returns
    let closed = false;

    const input = h('textarea', {
      class: 'pop-input gen-input', rows: '1', maxlength: String(MAX_REQUEST), placeholder: 'What do you want to create?', 'aria-label': 'What do you want to create?',
    });
    input.value = start.text || '';
    const grow = () => { input.style.height = 'auto'; input.style.height = `${Math.min(160, input.scrollHeight + 2)}px`; };

    const kinds = h('div', { class: 'gen-kinds', role: 'radiogroup', 'aria-label': 'Type' }, KINDS.map((k) => h('button', {
      type: 'button', role: 'radio', 'data-kind': k.key, onclick: () => { setKind(k.key); input.focus(); },
    }, icon(k.icon, 14), k.label)));
    function setKind(key) {
      kind = key;
      for (const b of kinds.children) {
        const sel = b.dataset.kind === key;
        b.classList.toggle('on', sel);
        b.setAttribute('aria-checked', String(sel));
        b.tabIndex = sel ? 0 : -1;
      }
    }
    kinds.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      setKind(KINDS[(KINDS.findIndex((k) => k.key === kind) + d + KINDS.length) % KINDS.length].key);
      kinds.querySelector('.on').focus();
    });

    const chips = h('div', { class: 'gen-chips', role: 'group', 'aria-label': 'Examples' }, EXAMPLES.map(([text, k]) => h('button', {
      type: 'button', class: 'gen-chip', onclick: () => { input.value = text; setKind(k); err.textContent = ''; grow(); input.focus(); },
    }, text)));

    const hasNotes = !!board && !!sourceText(board.items).trim();
    const context = h('input', { type: 'checkbox' });
    context.checked = !!start.context && hasNotes;
    context.disabled = !hasNotes;
    context.addEventListener('click', (e) => { if (e.detail) input.focus(); }); // back to typing after a mouse click
    const ctxLabel = h('label', { class: `gen-context${hasNotes ? '' : ' dim'}`, title: 'Sends the text on this board along with your request' }, context, 'Use this board as context');

    const err = h('div', { class: 'pop-err', role: 'alert' });
    const createBtn = h('button', { type: 'button', class: 'btn primary', onclick: () => submit() }, 'Create');
    const busy = h('div', { class: 'gen-busy', role: 'status' });
    const pop = h('div', { class: 'popover gen-pop', role: 'dialog', 'aria-label': 'Generate with AI' },
      h('div', { class: 'gen-row' }, input, createBtn),
      kinds, err, chips, h('div', { class: 'gen-foot' }, ctxLabel, busy));
    setKind(kind);

    function finish(value) {
      if (closed) return;
      closed = true;
      openPop = null;
      offBoard();
      document.removeEventListener('pointerdown', outside, true);
      pop.remove();
      resolve(value);
    }

    function setBusy(v) {
      pop.classList.toggle('busy', v);
      pop.querySelectorAll('textarea, .gen-kinds button, .gen-chip').forEach((el) => { el.disabled = v; });
      context.disabled = v || !hasNotes;
      createBtn.textContent = v ? 'Cancel' : 'Create';
      createBtn.classList.toggle('primary', !v);
      busy.replaceChildren(...(v ? [h('span', { class: 'ai-spin', 'aria-hidden': 'true' }), 'Creating…'] : []));
    }

    async function submit() {
      if (pop.classList.contains('busy')) { run++; setBusy(false); input.focus(); return; }
      const text = input.value.trim();
      if (!text) { err.textContent = 'Describe what to create first.'; input.focus(); return; }
      err.textContent = '';
      const mine = ++run;
      setBusy(true);
      createBtn.focus();
      const request = { text, kind, context: context.checked };
      const notes = request.context ? sourceText(api.board().items).slice(0, MAX_CONTEXT) : '';
      const result = await runAi('generate', {
        text: [`<request>\n${text}\n</request>`, `<board_title>${board.title || 'Untitled'}</board_title>`, notes ? `<board>\n${notes}\n</board>` : ''].filter(Boolean).join('\n\n'),
        options: { kind }, quiet: true,
      });
      if (closed || mine !== run) return;
      if (result) { finish({ result, request }); return; }
      // It failed, and the reason is in a toast. The request stays for another try.
      setBusy(false);
      input.focus();
    }

    input.addEventListener('input', () => { err.textContent = ''; grow(); });
    pop.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); finish(null); }
      else if (e.key === 'Enter' && e.target === input && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
      e.stopPropagation(); // the views have single-key shortcuts
    });
    const outside = (e) => { if (!pop.contains(e.target) && !pop.classList.contains('busy')) finish(null); };
    const leave = () => {
      if (pop.classList.contains('busy')) toast('The board changed, so the result was not added.');
      finish(null);
    };
    const offs = [on('board:opened', leave), on('board:locked', leave)];
    const offBoard = () => offs.forEach((fn) => fn());

    document.body.append(pop);
    placePopover(pop, rect);
    grow();
    setTimeout(() => { if (!closed) document.addEventListener('pointerdown', outside, true); });
    openPop = () => finish(null);
    input.focus();
  });
}

// ---------- putting the result on the board ----------

/** Items for a result. On the canvas a list or a run of paragraphs is one card, not one per line. */
function itemsFor(result) {
  if (api.mode() !== 'space' || !result.blocks) return buildItems(result);
  const runs = [];
  for (const b of result.blocks) {
    const last = runs[runs.length - 1];
    if (last && last.style === b.style && (b.style === 'p' || b.style === 'bullet')) last.parts.push(b.html);
    else runs.push({ style: b.style, parts: [b.html] });
  }
  const blocks = runs.map((r) => (r.style === 'bullet' && r.parts.length > 1
    ? { style: 'p', html: r.parts.map((p) => `• ${p}`).join('<br>') }
    : { style: r.style, html: r.parts.join('<br><br>') }));
  const items = buildItems({ blocks });
  items.forEach((it) => { it.w = 420; });
  return items;
}

const rowById = (id) => (id ? document.querySelector(`.tidy .blk[data-id="${CSS.escape(id)}"]`) : null);

function insert(items, lineId) {
  if (api.mode() !== 'space') {
    // Focus says where new blocks go: on the empty line, or after a line with text.
    const row = rowById(lineId);
    if (row) row.cnFocus('end');
    api.insertItems(items);
    return;
  }
  const v = document.getElementById('view').getBoundingClientRect();
  const zoom = (api.board().view && api.board().view.z) || 1;
  const tall = items.reduce((n, it) => n + estimateH(it) + 12, 0) * zoom;
  api.insertItems(items, { x: v.left + v.width / 2 + 30, y: Math.max(v.top + 70, v.top + (v.height - tall) / 2) + 40 * zoom });
  // Now that real sizes are known: stack several cards, and move down past anything they would cover.
  const sizes = items.map(sizeOf);
  const x = items[0].x;
  const w = Math.max(...sizes.map((s) => s.w));
  const total = sizes.reduce((n, s) => n + s.h + 12, 0);
  const top = freeTop({ x, y: items[0].y, w, h: total }, items);
  const moved = top !== items[0].y;
  if (items.length < 2 && !moved) return;
  let y = top;
  items.forEach((it, i) => { it.x = x; it.y = y; y += sizes[i].h + 12; });
  if (moved) {
    // Bring the new cards into view, from the top when they don't fit.
    const board = api.board();
    const view = { x: 0, y: 0, z: 1, ...(board.view || {}) };
    view.x = Math.round(v.width / 2 + 30 - (x + w / 2) * view.z);
    view.y = Math.round(Math.max(90, (v.height - total * view.z) / 2) - top * view.z);
    board.view = view;
  }
  api.change();
  api.rerender();
}

const plural = (n, one) => `${new Intl.NumberFormat().format(n)} ${one}${n === 1 ? '' : 's'}`;
function describe(r) {
  if (r.kind === 'table') return `Added a table with ${plural(r.rows.length, 'row')}`;
  if (r.kind === 'checklist') return `Added a checklist with ${plural(r.items.length, 'item')}`;
  if (r.kind === 'list') return `Added a list with ${plural(r.blocks.length, 'item')}`;
  return 'Added the text';
}

let hideBar = null;

/** "Added…" with a way to ask again or undo. */
function resultBar(result, ids, request) {
  if (hideBar) hideBar();
  const gone = () => {
    clearTimeout(timer);
    off();
    bar.remove();
    if (hideBar === gone) hideBar = null;
  };
  const bar = h('div', { class: 'gen-done', role: 'status' },
    h('span', {}, result.note ? `${describe(result)}. ${result.note}` : describe(result)),
    h('button', { class: 'gen-done-btn', onclick: () => { gone(); again(ids, request); } }, 'Ask again'),
    h('button', { class: 'gen-done-btn', onclick: () => { gone(); api.undo(); } }, 'Undo'),
    iconBtn('x', 'Close', () => gone()));
  const offs = [on('board:opened', gone), on('board:locked', gone)];
  const off = () => offs.forEach((fn) => fn());
  const timer = setTimeout(gone, result.note ? 20000 : 15000);
  document.body.append(bar);
  hideBar = gone;
}

/** Opens the last request for a change; the new result takes the place of the old one. */
async function again(ids, request) {
  const el = ids.map((id) => document.querySelector(`#view [data-id="${CSS.escape(id)}"]`)).find(Boolean);
  const v = document.getElementById('view').getBoundingClientRect();
  const r = el ? el.getBoundingClientRect() : null;
  const top = r && r.top > v.top && r.top < v.bottom ? r.top : v.top + 90;
  const answer = await askGenerate({ left: r ? r.left : v.left + v.width / 2 - 230, top, bottom: top }, request);
  if (!answer) return;
  const board = api.board();
  const old = board.items.filter((it) => ids.includes(it.id));
  const made = itemsFor(answer.result);
  if (old.length) {
    place(board, made, { replace: old });
    api.change();
    api.rerender();
  } else insert(made, null);
  resultBar(answer.result, made.map((it) => it.id), answer.request);
}

async function generate(rect, lineId) {
  if (!api.board() || !(await usable('generate'))) return;
  const answer = await askGenerate(rect);
  if (!answer) { const row = rowById(lineId); if (row) row.cnFocus('end'); return; }
  const items = itemsFor(answer.result);
  insert(items, lineId);
  resultBar(answer.result, items.map((it) => it.id), answer.request);
}

// ---------- title and tags ----------

const TAG_LINE = /^\s*(#[\p{L}\p{N}_-]{1,40}\s*)+$/u;

/** Adds tags to the page's line of tags, or starts one at the end. */
function addTags(board, tags) {
  const text = tags.map((t) => `#${t}`).join(' ');
  const line = [...board.items].reverse().find((it) => it.type === 'text' && TAG_LINE.test(it.text || ''));
  if (line) { setRich(line, { text: `${line.text.trim()} ${text}` }); delete line.h; return; }
  const last = board.items[board.items.length - 1];
  if (last && last.type === 'text' && !String(last.text || '').trim()) { last.style = 'p'; setRich(last, { text }); return; }
  board.items.push(Object.assign(newItem('text', { text }), placeBelow(board)));
}

function suggestPopover(board, result, known) {
  if (openPop) openPop();
  let title = null;
  const tags = new Set();
  const apply = h('button', { type: 'button', class: 'btn primary', onclick: () => run() }, 'Apply');
  const refresh = () => {
    titleRows.forEach((b) => { const sel = b.cnTitle === title; b.classList.toggle('on', sel); b.setAttribute('aria-pressed', String(sel)); });
    tagBtns.forEach((b) => { const sel = tags.has(b.cnTag); b.classList.toggle('on', sel); b.setAttribute('aria-pressed', String(sel)); });
    apply.disabled = title == null && !tags.size;
  };
  const titleRows = result.titles.map((t) => {
    const b = h('button', { type: 'button', class: 'sug-title', onclick: () => { title = title === t ? null : t; refresh(); } },
      h('span', { class: 'sug-mark', 'aria-hidden': 'true' }, icon('check', 12)), h('span', {}, t));
    b.cnTitle = t;
    return b;
  });
  const tagBtns = result.tags.map((t) => {
    const b = h('button', {
      type: 'button', class: 'gen-chip sug-tag', title: known.has(t) ? 'Used on other boards' : 'New tag',
      onclick: () => { if (!tags.delete(t)) tags.add(t); refresh(); },
    }, `#${t}`);
    b.cnTag = t;
    return b;
  });
  const pop = h('div', { class: 'popover sug-pop', role: 'dialog', 'aria-label': 'Suggested title and tags' },
    titleRows.length ? [h('div', { class: 'sug-label' }, 'Title'), h('div', { class: 'sug-titles' }, titleRows)] : null,
    tagBtns.length ? [h('div', { class: 'sug-label' }, 'Tags'), h('div', { class: 'gen-chips' }, tagBtns)] : null,
    h('div', { class: 'sug-foot' },
      h('span', { class: 'pop-hint' }, tagBtns.length ? 'Tags are added as a line on the board.' : ''),
      h('button', { type: 'button', class: 'btn', onclick: () => close() }, 'Cancel'), apply));

  function close() {
    openPop = null;
    offBoard();
    document.removeEventListener('pointerdown', outside, true);
    pop.remove();
  }
  function run() {
    close();
    const cur = api.board();
    if (!cur || cur.id !== board.id) return;
    if (title != null) {
      // The title field keeps the sidebar and window title in step.
      const field = document.getElementById('board-title');
      field.value = title;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const have = new Set(cur.items.flatMap(itemTags));
    const fresh = result.tags.filter((t) => tags.has(t) && !have.has(t));
    if (fresh.length) { addTags(cur, fresh); api.change(); api.rerender(); }
    undoToast(title != null && fresh.length ? 'Changed the title and added tags' : title != null ? 'Changed the title' : `Added ${plural(fresh.length, 'tag')}`);
  }
  const outside = (e) => { if (!pop.contains(e.target)) close(); };
  const offs = [on('board:opened', () => close()), on('board:locked', () => close())];
  const offBoard = () => offs.forEach((fn) => fn());
  pop.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    e.stopPropagation();
  });
  refresh();
  document.body.append(pop);
  const at = document.getElementById('board-title').getBoundingClientRect();
  placePopover(pop, { left: at.left, top: at.top, bottom: at.bottom });
  setTimeout(() => document.addEventListener('pointerdown', outside, true));
  openPop = close;
  (titleRows[0] || tagBtns[0]).focus();
}

let suggesting = false;

async function suggest(boardId) {
  if (suggesting || !(await usable('suggest'))) return;
  suggesting = true;
  try {
    if (boardId && (!api.board() || api.board().id !== boardId)) await api.openBoard(boardId);
    const board = api.board();
    if (!board) return;
    const note = sourceText(board.items).slice(0, MAX_CONTEXT);
    if (!note.trim()) { toast('Write something on this board first.'); return; }
    const have = [...new Set(board.items.flatMap(itemTags))];
    const ids = api.library().boards.map((b) => b.id);
    const used = await window.cn.invoke('x:search:tags', { ids }).catch(() => []);
    const known = (Array.isArray(used) ? used : []).map((t) => t.tag).filter((t) => !have.includes(t)).slice(0, 80);
    const held = holdItems([]);
    const result = await runAi('suggest', {
      text: `<title>${board.title || 'Untitled'}</title>\n<note>\n${note}\n</note>`,
      options: { have, known, title: board.title || '' }, label: 'Thinking of names',
    });
    const now = result && held();
    if (now) suggestPopover(now.board, result, new Set(known));
  } finally { suggesting = false; }
}

// ---------- setup ----------

export function setup() {
  // The command palette takes the focus away, so remember the line it was on.
  let lastLine = null;
  document.addEventListener('focusin', (e) => {
    const row = e.target.closest && e.target.closest('.tidy .blk');
    if (row) lastLine = row.dataset.id;
  });
  on('board:opened', () => { lastLine = null; });

  registerInsert({
    id: 'generate', label: 'Generate with AI', icon: 'sparkles', kw: 'ai generate create write make sample random data placeholder lorem table list',
    get slash() { return aiFeatureOn('generate'); },
    get toolbar() { return aiFeatureOn('generate'); },
    // Places the result itself, since it can be asked for again and several cards need stacking.
    run: async ({ rect, mode }) => {
      if (mode !== 'tidy') { generate({ left: rect.right + 10, top: rect.top, bottom: rect.top - 6 }, null); return null; }
      const row = document.activeElement && document.activeElement.closest('.blk');
      const id = row ? row.dataset.id : lastLine;
      api.change(); // the "/ai" is gone: undo comes back to the empty line
      const body = row && row.querySelector('.blk-body');
      setTimeout(() => generate(body ? body.getBoundingClientRect() : rect, id)); // after the "/" menu is done with the line
      return null;
    },
  });
  registerCommand({
    id: 'ai.generate', label: 'Generate with AI', icon: 'sparkles',
    run: () => {
      const row = api.mode() === 'tidy' ? rowById(lastLine) : null;
      const v = document.getElementById('view').getBoundingClientRect();
      const r = row && row.querySelector('.blk-body').getBoundingClientRect();
      const seen = r && r.bottom > v.top && r.top < v.bottom;
      generate(seen ? r : { left: v.left + v.width / 2 - 230, top: v.top + 90, bottom: v.top + 90 }, row ? lastLine : null);
    },
  });
  registerCommand({ id: 'ai.suggest', label: 'Suggest title and tags', icon: 'tags', run: () => suggest() });
  registerBoardMenu((b) => (aiFeatureOn('suggest') ? [{ label: 'Suggest title and tags', icon: 'tags', onClick: () => suggest(b.id) }] : []));
}
