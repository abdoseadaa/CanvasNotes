// Voice commands: hold Ctrl+Shift+Space (or click the microphone button) and
// say what to do. The same panel takes a typed command.
//
//   listen -> transcribe (OpenAI) -> understand -> run, ask first, or offer choices
//
// Simple commands are understood here, without AI (voice-parse.js). Anything
// else goes to the `voice` task, which can only name an action from the same
// fixed list. resolveAction() checks every action against what exists now, and
// is the only place that turns one into something that runs.
//
// The microphone is only open while the panel shows "Listening": it stops on
// release, after 60 seconds, and when the window loses focus. Recordings are
// kept in memory and never saved.

import { h, fmtTime } from '../dom.js';
import { icon } from '../icons.js';
import { api, emit, on, getCommands, registerCommand, viewIcon } from '../api.js';
import { toast, closeMenu } from '../ui.js';
import { newItem, uid } from '../model.js';
import { aiState, aiReady, aiFeatureOn, aiEntries, refreshAi, openAiSettings, isTextual, sourceText } from '../ai-core.js';
import { openSavedMic } from '../recorder.js';
import { openPalette } from './search.js';
import { parse, suggest, commandAction } from './voice-parse.js';

const MAX_SECONDS = 60;
const HOLD_MS = 350; // a shorter press keeps listening until the next press
const KEYS = 'Ctrl+Shift+Space';
const VIEWS = { tidy: ['Tidy', 'layout-list'], space: ['Space', 'layout-grid'], kanban: ['Kanban', 'square-kanban'], calendar: ['Calendar', 'calendar-days'], draw: ['Draw', 'pen-tool'] };
const PROVIDER = { anthropic: 'Anthropic', openai: 'OpenAI' };

/** Speech to text. Tests replace this. */
export const voiceIO = { transcribe: (req) => window.cn.invoke('x:ai:transcribe', req) };

// Commands that run without asking: they only open something or change the
// look. A command registered with `safe: true` counts too. The rest ask first.
const SAFE_COMMANDS = new Set(['search.tags', 'app.theme', 'app.sidebar', 'app.settings', 'ai.settings', 'app.trash', 'app.library',
  'app.quicknote', 'templates.new', 'board.icon', 'soundpin.mute', 'ask.open', 'daily.today', 'daily.calendar', 'backlinks.show', 'board.versions', 'task.upcoming']);

const quote = (s, n = 60) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return `\u201c${t.length > n ? `${t.slice(0, n - 1).trimEnd()}\u2026` : t}\u201d`; };
const count = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

let ov = null; // the open panel: { el, state, ids, focus, boardId, timer }
let rec = null; // the recording in progress, see listen()
let seq = 0; // anything slow checks this before it goes on
let micBtn = null;

// ---------- what exists right now ----------

/** Ids of the cards or blocks "this" means: the selection, or the block being edited. */
function selectedIds() {
  const picked = [...document.querySelectorAll('#view .sitem.selected, #view .blk.blk-selected')].map((el) => el.dataset.id);
  if (picked.length) return picked;
  const blk = document.activeElement && document.activeElement.closest && document.activeElement.closest('#view .blk[data-id]');
  return blk ? [blk.dataset.id] : [];
}

function targetItems(scope) {
  const board = api.board();
  if (!board) return [];
  if (scope === 'selection' && ov) {
    const items = board.items.filter((it) => ov.ids.includes(it.id) && !(it.type === 'text' && !String(it.text || '').trim()));
    if (items.length) return items;
  }
  return board.items.filter((it) => isTextual([it]) && sourceText([it]).trim());
}

/** AI actions that work on the selection or board: Map of label -> run(). Submenus become "Parent: child". */
function aiActions(scope) {
  const out = new Map();
  const items = targetItems(scope);
  if (!aiReady() || !items.length) return out;
  for (const e of aiEntries(items, { mode: api.mode(), board: api.board() })) {
    if (!e.label) continue;
    if (e.onClick) out.set(e.label, e.onClick);
    else if (e.children) {
      let kids = [];
      try { kids = e.children() || []; } catch (err) { console.error(err); }
      for (const k of kids) if (k && k.label && k.onClick) out.set(`${e.label.replace(/\u2026$/, '')}: ${k.label}`, k.onClick);
    }
  }
  return out;
}

function context() {
  const board = api.board();
  const labels = new Set([...aiActions('selection').keys(), ...aiActions('board').keys()]);
  return {
    boards: api.library().boards.map((b) => ({ id: b.id, title: b.title || 'Untitled' })),
    boardId: board ? board.id : null,
    commands: getCommands().filter((c) => !c.id.startsWith('voice.')).map((c) => ({ id: c.id, label: c.label })),
    ai: [...labels].map((label) => ({ label })),
  };
}

// ---------- actions ----------

/** Where new cards go in Space: the middle of the view, or the first clear spot below it. */
function freePoint() {
  if (api.mode() !== 'space') return null;
  const r = document.getElementById('view').getBoundingClientRect();
  const x = r.left + r.width / 2;
  const mid = r.top + r.height * 0.4;
  const taken = (y) => [-100, 0, 100].some((dx) => [-60, -20, 20, 60].some((dy) => document.elementsFromPoint(x + dx, y + dy).some((el) => el.closest('.sitem:not(.t-frame):not(.t-arrow)'))));
  for (let y = mid; y < r.bottom - 90; y += 40) if (!taken(y)) return { x, y };
  return { x: x + 24, y: mid + 24 };
}

/** A toast for a command that ran. It replaces the last one, whose Undo no longer means that command. */
let lastToast = null;
function say(msg, action = null) {
  if (lastToast) lastToast.remove();
  toast(msg, 6000, action);
  const all = document.querySelectorAll('.toasts > .toast');
  lastToast = all[all.length - 1] || null;
}
const sayUndo = (msg) => say(msg, { label: 'Undo', onClick: () => api.undo() });

function insert(item, done) {
  api.insertItems([item], freePoint());
  sayUndo(done);
}

/** A board's title in quotes, with the time of its last edit when another board has the same title. */
function boardName(meta) {
  const title = meta.title || 'Untitled';
  const twin = api.library().boards.some((b) => b.id !== meta.id && (b.title || 'Untitled') === title);
  return quote(title) + (twin ? ` (edited ${new Date(meta.updatedAt || 0).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })})` : '');
}

/**
 * What an action would do, checked against what exists now, or null when it
 * can't be done: { label, icon, run, ask?, quick? }.
 *   ask    { title, text, button, danger } when the user has to agree first
 *   quick  close the panel first; the action opens something of its own
 *   here   it changes the open board, so it's dropped if the board was switched
 */
function resolveAction(a) {
  const board = api.board();
  const boards = api.library().boards;
  const meta = a.board ? boards.find((b) => b.id === a.board) : null;
  switch (a.type) {
    case 'new_board': {
      const title = String(a.title || '').trim().slice(0, 200);
      const before = board ? board.id : null;
      return {
        label: title ? `New board ${quote(title)}` : 'New board', icon: 'plus', quick: !title,
        run: async () => {
          const made = await api.createBoard(title ? { title } : {});
          if (!made) return;
          say(`Created ${title ? quote(title) : 'a new board'}`, {
            label: 'Undo',
            onClick: async () => { if (before) await api.openBoard(before); await api.deleteBoard(made.id); },
          });
        },
      };
    }
    case 'open_board': {
      if (!meta) return null;
      const before = board ? board.id : null;
      const name = boardName(meta);
      return {
        label: `Open ${name}`, icon: viewIcon(meta.mode),
        run: async () => {
          if (meta.id === before) { say(`${name} is already open.`); return; }
          await api.openBoard(meta.id);
          say(`Opened ${name}`, before ? { label: 'Undo', onClick: () => api.openBoard(before) } : null);
        },
      };
    }
    case 'rename_board': {
      const title = String(a.title || '').trim().slice(0, 200);
      const input = document.getElementById('board-title');
      if (!title || !board || !input) return null;
      return {
        label: `Rename this board to ${quote(title)}`, icon: 'pencil', here: true,
        run: () => { input.value = title; input.dispatchEvent(new Event('input', { bubbles: true })); sayUndo('Renamed the board'); },
      };
    }
    case 'delete_board':
      if (!meta || meta.shared) return null; // leaving or taking back a shared board is done by hand
      return {
        label: `Delete the board ${boardName(meta)}`, icon: 'trash-2',
        ask: { title: `Delete the board ${boardName(meta)}?`, text: 'It moves to the trash, where you can restore it.', button: 'Delete', danger: true },
        run: () => api.deleteBoard(meta.id),
      };
    case 'add_text':
      if (!board || !String(a.text || '').trim()) return null;
      return { label: `Write down ${quote(a.text)}`, icon: 'type', here: true, run: () => insert(newItem('text', { text: a.text }), 'Written down') };
    case 'add_sticky':
      if (!board || !String(a.text || '').trim()) return null;
      return { label: `Add a sticky note: ${quote(a.text)}`, icon: 'sticky-note', here: true, run: () => insert(newItem('sticky', { text: a.text }), 'Added a sticky note') };
    case 'add_checklist': {
      if (!board) return null;
      const items = (a.items || []).slice(0, 100);
      return {
        label: `Add a checklist${a.title ? ` ${quote(a.title)}` : ''}${items.length ? `: ${items.slice(0, 4).join(', ')}${items.length > 4 ? '\u2026' : ''}` : ''}`,
        icon: 'list-checks', here: true,
        run: () => insert(newItem('checklist', {
          title: a.title || '', rows: (items.length ? items : ['']).map((text) => ({ id: uid(), text, done: false })),
        }), 'Added a checklist'),
      };
    }
    case 'set_view': {
      if (!board || !Object.hasOwn(VIEWS, a.view)) return null;
      const [name, viewIcon] = VIEWS[a.view];
      const before = api.mode();
      return {
        label: `Switch to ${name}`, icon: viewIcon, here: true,
        run: () => {
          if (before === a.view) { say(`Already in ${name}.`); return; }
          api.setMode(a.view);
          say(`Switched to ${name}`, { label: 'Undo', onClick: () => { if (api.board() === board) api.setMode(before); } });
        },
      };
    }
    case 'search': {
      const q = String(a.query || '').trim().slice(0, 200);
      return { label: q ? `Search for ${quote(q)}` : 'Search', icon: 'search', quick: true, run: () => openPalette(q) };
    }
    case 'undo': return board ? { label: 'Undo the last change', icon: 'undo-2', here: true, run: () => api.undo() } : null;
    case 'redo': return board ? { label: 'Redo', icon: 'redo-2', here: true, run: () => api.redo() } : null;
    case 'delete_selection': {
      const items = board && ov ? board.items.filter((it) => ov.ids.includes(it.id) && !it.locked) : [];
      if (!items.length) return null;
      const ids = new Set(items.map((it) => it.id));
      return {
        label: `Delete ${count(ids.size, 'selected note')}`, icon: 'trash-2', here: true,
        ask: { title: `Delete ${count(ids.size, 'selected note')}?`, text: 'You can undo this.', button: 'Delete', danger: true },
        run: () => {
          board.items = board.items.filter((it) => !ids.has(it.id));
          api.change();
          api.rerender();
          sayUndo(`Deleted ${count(ids.size, 'note')}`);
        },
      };
    }
    case 'ai_action': {
      const scope = a.scope === 'board' ? 'board' : 'selection';
      const run = aiActions(scope).get(a.label);
      if (!run) return null;
      const items = targetItems(scope);
      const picked = ov && items.every((it) => ov.ids.includes(it.id));
      const where = picked ? (items.length === 1 ? 'the selected note' : `the ${items.length.toLocaleString()} selected notes`) : 'this board';
      // Transcription always goes to OpenAI.
      const who = PROVIDER[items.some((it) => ['audio', 'soundpin'].includes(it.type)) ? 'openai' : aiState().config.provider];
      return {
        label: `${a.label}: ${where}`, icon: 'sparkles', here: true,
        ask: { title: `${a.label}?`, text: `Sends ${picked ? where : `${count(items.length, 'note')} from this board`} to ${who} and counts toward your monthly limit.`, button: 'Continue' },
        run,
      };
    }
    case 'run_command': {
      const c = getCommands().find((x) => x.id === a.command);
      if (!c || c.id.startsWith('voice.')) return null;
      const own = commandAction(c.id);
      if (own.type !== 'run_command') return resolveAction(own);
      return {
        label: c.label, icon: c.icon || 'chevron-right', quick: true, here: true,
        ask: c.safe === true || SAFE_COMMANDS.has(c.id) ? null : { title: `${c.label}?`, text: '', button: 'Run' },
        run: () => c.run(),
      };
    }
    default: return null;
  }
}

// ---------- understanding ----------

/** The task's answer as actions with ids instead of list numbers. */
function fromTask(result, ctx) {
  return result.actions.map((a) => {
    if (a.type === 'open_board' || a.type === 'delete_board') return { type: a.type, board: ctx.boards[a.pick].id };
    if (a.type === 'run_command') return commandAction(ctx.commands[a.pick].id);
    if (a.type === 'ai_action') return { type: a.type, label: ctx.ai[a.pick].label, scope: a.scope };
    return a;
  });
}

async function understand(text) {
  const said = String(text || '').trim();
  if (!said) { showInput(); return; }
  const my = ++seq;
  open();
  ov.boardId = api.board() ? api.board().id : null;
  const ctx = context();
  // The task only takes this many of each; boards are the most recent ones.
  const recent = [...api.library().boards].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).map((b) => b.id);
  ctx.boards.sort((a, b) => recent.indexOf(a.id) - recent.indexOf(b.id));

  const local = parse(said, ctx);
  if (local) {
    const list = local.actions.filter(resolveAction);
    if (local.sure && list.length) { act(said, list[0]); return; }
    if (list.length) { showChoices(said, list, 'Which one?'); return; }
    if (local.sure) { cannot(said, local.actions[0]); return; }
  }
  if (!aiState()) await refreshAi().catch(() => {});
  if (my !== seq) return;
  if (!aiReady() || !aiFeatureOn('voice')) {
    showChoices(said, suggest(said, ctx), 'Did you mean one of these?', { hint: aiReady() ? null : 'With an AI key, commands can be worded freely.', settings: !aiReady() });
    return;
  }
  showBusy(said, 'Working out what you mean\u2026');
  const board = api.board();
  let r;
  try {
    r = await window.cn.invoke('x:ai:run', {
      task: 'voice', text: said,
      options: {
        boards: ctx.boards.map((b) => b.title), commands: ctx.commands.map((c) => c.label), ai: ctx.ai.map((x) => x.label),
        board: board ? board.title : '', mode: api.mode(), selection: !!ov && ov.ids.length > 0,
      },
    });
  } catch (err) { r = { ok: false, error: String(err && err.message || err) }; }
  refreshAi().catch(() => {});
  if (my !== seq) return;
  if (!r || !r.ok) {
    showChoices(said, suggest(said, ctx), 'Did you mean one of these?', { error: r && r.error || 'Something went wrong.', settings: !!r && ['setup', 'auth', 'limit'].includes(r.code) });
    return;
  }
  if (api.board() !== board) { showInput({ text: said, error: 'The board changed, so nothing was done.' }); return; }
  const list = fromTask(r.result, ctx).filter(resolveAction);
  if (r.result.answer === 'one' && list.length) act(said, list[0]);
  else if (r.result.answer === 'several' && list.length > 1) showChoices(said, list, 'One step at a time. Which first?');
  else showChoices(said, list.length ? list : suggest(said, ctx), 'Did you mean one of these?');
}

/** A clear command that can't be done right now: say why. */
function cannot(said, a) {
  const why = a.type === 'delete_selection' ? 'Select the notes to delete first.'
    : a.type === 'ai_action' ? 'There are no notes here for that.' : 'That can\'t be done right now.';
  showInput({ text: said, error: why });
}

function act(said, action) {
  const r = resolveAction(action);
  if (!r) { showInput({ text: said, error: 'That can\'t be done right now.' }); return; }
  if (r.ask) showConfirm(said, action, r); else perform(said, action);
}

async function perform(said, action) {
  const board = api.board();
  const r = resolveAction(action); // again: things may have changed while asking
  if (!r) { showInput({ text: said, error: 'That can\'t be done anymore.' }); return; }
  if (r.here && ov && ov.boardId !== (board && board.id)) { showInput({ text: said, error: 'The board changed, so nothing was done.' }); return; }
  const my = ++seq;
  if (lastToast) lastToast.remove(); // its Undo would undo this command instead
  // Focus goes back first, so new notes land where the caret was.
  if (r.quick || r.ask) close(); else { showDone(said, r); giveFocusBack(); }
  try { await r.run(); } catch (err) { console.error(err); toast('That didn\'t work.'); }
  if (ov && my === seq) ov.timer = setTimeout(() => { if (my === seq) close(false); }, 1600);
}

// ---------- the panel ----------

function giveFocusBack() {
  const f = ov && ov.focus;
  if (f && f.isConnected && f !== document.body) f.focus({ preventScroll: true });
  else if (ov && ov.el.contains(document.activeElement)) document.activeElement.blur();
}

/** Notes what "this" is and where the caret is, before the panel takes focus. */
function aim() {
  ov.ids = selectedIds();
  if (!ov.el.contains(document.activeElement)) ov.focus = document.activeElement;
}

function open() {
  if (ov) {
    clearTimeout(ov.timer);
    if (ov.state === 'done') aim(); // the next command, right after one that ran
    return;
  }
  closeMenu();
  const el = h('div', { class: 'voice', role: 'dialog', 'aria-label': 'Voice command' });
  ov = { el, state: '', ids: [], focus: null, boardId: null, timer: 0 };
  aim();
  // Keys typed here aren't shortcuts for the view underneath.
  el.addEventListener('keydown', (e) => e.stopPropagation());
  document.body.append(el);
}

function close(restore = true) {
  if (!ov) return;
  seq++;
  if (rec) dropRecording();
  clearTimeout(ov.timer);
  if (restore) giveFocusBack();
  ov.el.remove();
  ov = null;
}

function show(state, ...kids) {
  open();
  ov.state = state;
  ov.el.dataset.state = state;
  ov.el.replaceChildren(...kids.flat().filter(Boolean));
}

const closeBtn = () => h('button', { class: 'ibtn voice-x', title: 'Close (Esc)', 'aria-label': 'Close', onclick: () => close() }, icon('x', 16));
const settingsBtn = () => h('button', { class: 'voice-link', onclick: () => { close(false); openAiSettings(); } }, 'AI settings');

/** What was heard or typed, with a way to change it. */
function heard(said) {
  return h('div', { class: 'voice-heard' },
    h('span', { class: 'voice-said' }, quote(said, 220)),
    h('button', { class: 'ibtn', title: 'Change the command', 'aria-label': 'Change the command', onclick: () => { seq++; showInput({ text: said }); } }, icon('pencil', 14)),
    closeBtn());
}

/** Why the microphone can't be used for commands, or null. */
function noSpeech() {
  const s = aiState();
  if (!s) return 'AI settings are unavailable.';
  if (!s.keys.openai || !s.keys.openai.set) return 'Speaking needs an OpenAI key, because Claude\'s API doesn\'t take audio. Typed commands work without it.';
  if (!aiFeatureOn('transcribe')) return 'Transcription is turned off in AI settings, so commands can only be typed.';
  return null;
}

function showInput({ text = '', error = '', code = '' } = {}) {
  const why = noSpeech();
  const input = h('input', {
    class: 'voice-input', type: 'text', value: text, maxlength: '4000', spellcheck: 'true', autocomplete: 'off',
    placeholder: 'Type a command', 'aria-label': 'Command',
  });
  const run = () => { if (input.value.trim()) understand(input.value); };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); run(); } });
  show('input',
    h('div', { class: 'voice-row' },
      why ? h('span', { class: 'voice-ic' }, icon('keyboard', 18))
        : h('button', { class: 'ibtn voice-talk', title: `Speak (hold ${KEYS})`, 'aria-label': 'Speak', onclick: () => listen() }, icon('mic', 18)),
      input,
      h('button', { class: 'ibtn', title: 'Run (Enter)', 'aria-label': 'Run', onclick: run }, icon('corner-down-left', 16)),
      closeBtn()),
    error ? h('div', { class: 'voice-err', role: 'alert' }, error, ['setup', 'auth', 'limit'].includes(code) ? settingsBtn() : null) : null,
    why ? h('div', { class: 'voice-hint' }, why, ' ', settingsBtn()) : null,
    h('div', { class: 'voice-hint' }, 'Try \u201cnew board called Trip\u201d, \u201cadd a checklist with milk and eggs\u201d or \u201cwrite down: call Sam\u201d.'));
  input.focus();
  input.select();
}

function showBusy(said, label) {
  show('busy', said ? heard(said) : null,
    h('div', { class: 'voice-row voice-status', role: 'status' }, h('span', { class: 'ai-spin', 'aria-hidden': 'true' }), h('span', { class: 'voice-grow' }, label), said ? null : closeBtn()));
}

function showDone(said, r) {
  show('done', heard(said),
    h('div', { class: 'voice-row voice-status', role: 'status' }, h('span', { class: 'voice-ic on' }, icon('check', 16)), h('span', {}, r.label)));
}

function showConfirm(said, action, r) {
  const yes = h('button', { class: `btn ${r.ask.danger ? 'voice-danger' : 'primary'}`, onclick: () => perform(said, action) }, r.ask.button);
  const no = h('button', { class: 'btn', onclick: () => close() }, 'Cancel');
  show('confirm', heard(said),
    h('div', { class: 'voice-ask' },
      h('div', { class: 'voice-ask-t' }, r.ask.title),
      r.ask.text ? h('div', { class: 'voice-hint' }, r.ask.text) : null),
    h('div', { class: 'voice-btns' }, no, yes));
  (r.ask.danger ? no : yes).focus();
}

function showChoices(said, actions, title, { error = '', hint = '', settings = false } = {}) {
  const list = actions.map((a) => ({ a, r: resolveAction(a) })).filter((x) => x.r);
  const btns = list.map(({ a, r }) => h('button', { class: 'menu-item', onclick: () => act(said, a) },
    icon(r.icon, 16), h('span', { class: 'voice-pick' }, r.label)));
  const box = h('div', { class: 'voice-choices' }, btns);
  box.addEventListener('keydown', (e) => {
    const d = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    btns[(btns.indexOf(document.activeElement) + d + btns.length) % btns.length].focus();
  });
  show('choices', heard(said),
    error ? h('div', { class: 'voice-err', role: 'alert' }, error, settings ? settingsBtn() : null) : null,
    h('div', { class: 'voice-title' }, title), box,
    hint ? h('div', { class: 'voice-hint' }, hint, ' ', settings && !error ? settingsBtn() : null) : null);
  if (btns[0]) btns[0].focus();
}

// ---------- listening ----------

function micProblem(err) {
  return err && err.name === 'NotFoundError' ? 'No microphone found. Plug one in and try again.'
    : err && err.name === 'NotAllowedError' ? 'Microphone access is blocked. In Windows Settings, go to Privacy and security, then Microphone, and allow desktop apps to use it.'
      : 'The microphone couldn\'t be opened.';
}

async function listen({ hold = false } = {}) {
  if (rec) return;
  if (document.querySelector('.recorder')) { toast('Finish the voice note first.'); return; }
  const mine = { hold, since: performance.now(), t0: 0, chunks: [], loud: 0 };
  rec = mine;
  seq++;
  open();
  if (!aiState()) await refreshAi().catch(() => {});
  if (rec !== mine) return;
  if (noSpeech()) { rec = null; showInput(); return; }

  emit('voice:listening', true); // other sounds stop
  const bars = Array.from({ length: 22 }, () => h('span'));
  const levels = new Array(bars.length).fill(0);
  const time = h('span', { class: 'rec-time' }, '0:00');
  mine.label = h('span', { class: 'rec-label' }, 'Opening the microphone\u2026');
  mine.hint = h('div', { class: 'voice-hint' });
  mine.sayHint = () => { mine.hint.textContent = `${mine.hold ? 'Release to finish' : `Press Enter or ${KEYS} to finish`}. Esc to cancel. Stops after ${MAX_SECONDS} seconds.`; };
  mine.sayHint();
  show('listen',
    h('div', { class: 'voice-row' },
      h('span', { class: 'rec-dot', 'aria-hidden': 'true' }), mine.label,
      h('div', { class: 'rec-meter voice-meter', 'aria-hidden': 'true' }, bars), time,
      h('button', { class: 'btn', title: 'Type instead', onclick: () => { dropRecording(); showInput(); } }, icon('keyboard', 14), 'Type'),
      h('button', { class: 'btn primary', onclick: () => finish() }, icon('square', 13), 'Done')),
    mine.hint);
  micBtn && micBtn.classList.add('on');

  let stream;
  try { stream = await openSavedMic(); } catch (err) {
    if (rec !== mine) return;
    dropRecording();
    showInput({ error: micProblem(err) });
    return;
  }
  if (rec !== mine) { stream.getTracks().forEach((t) => t.stop()); return; } // cancelled meanwhile
  mine.stream = stream;
  mine.ac = new AudioContext();
  const analyser = mine.ac.createAnalyser();
  analyser.fftSize = 512;
  mine.ac.createMediaStreamSource(stream).connect(analyser);
  mine.recorder = new MediaRecorder(stream, { mimeType: MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm' });
  mine.recorder.ondataavailable = (e) => { if (e.data && e.data.size) mine.chunks.push(e.data); };
  mine.recorder.start(250);
  mine.t0 = performance.now();
  mine.label.textContent = 'Listening';
  stream.getAudioTracks()[0].addEventListener('ended', () => { if (rec === mine) finish(); }); // unplugged
  mine.limit = setTimeout(() => { if (rec === mine) finish(); }, MAX_SECONDS * 1000);

  const sample = new Uint8Array(analyser.fftSize);
  const tick = () => {
    analyser.getByteTimeDomainData(sample);
    let peak = 0;
    for (const v of sample) peak = Math.max(peak, Math.abs(v - 128) / 128);
    mine.loud = Math.max(mine.loud, peak);
    levels.push(Math.min(1, peak * 2.4));
    levels.shift();
    bars.forEach((b, i) => { b.style.height = `${3 + levels[i] * 21}px`; });
    time.textContent = fmtTime((performance.now() - mine.t0) / 1000);
    mine.raf = requestAnimationFrame(tick);
  };
  tick();
}

/** Turns the microphone off. */
function release(r) {
  cancelAnimationFrame(r.raf);
  clearTimeout(r.limit);
  if (r.stream) r.stream.getTracks().forEach((t) => t.stop());
  if (r.ac) r.ac.close();
  if (micBtn) micBtn.classList.remove('on');
}

function dropRecording() {
  const r = rec;
  if (!r) return;
  rec = null;
  if (r.recorder && r.recorder.state !== 'inactive') { r.recorder.ondataavailable = null; r.recorder.stop(); }
  r.chunks.length = 0;
  release(r);
}

/** Stops listening and works on what was said. */
async function finish() {
  const r = rec;
  if (!r) return;
  if (!r.recorder) { dropRecording(); showInput(); return; }
  rec = null;
  const my = ++seq;
  const seconds = (performance.now() - r.t0) / 1000;
  await new Promise((done) => { r.recorder.onstop = done; if (r.recorder.state === 'inactive') done(); else r.recorder.stop(); });
  release(r);
  if (my !== seq || !ov) return;
  if (seconds < 0.4 || !r.chunks.length || r.loud < 0.012) { showInput({ error: 'Nothing was heard. Check the microphone, or type the command.' }); return; }
  showBusy('', 'Writing down what you said\u2026');
  let res;
  try {
    const bytes = new Uint8Array(await new Blob(r.chunks).arrayBuffer());
    r.chunks.length = 0;
    res = await voiceIO.transcribe({ bytes, ext: 'webm', duration: seconds });
  } catch (err) { res = { ok: false, error: String(err && err.message || err) }; }
  refreshAi().catch(() => {});
  if (my !== seq || !ov) return;
  if (!res || !res.ok) { showInput({ error: res && res.error || 'The command couldn\'t be transcribed.', code: res && res.code }); return; }
  understand(res.text);
}

function typeCommand() {
  if (rec) dropRecording();
  seq++;
  open();
  const go = () => { if (ov) showInput(); };
  if (aiState()) go(); else refreshAi().catch(() => {}).then(go);
}

// ---------- setup ----------

function onKeyDown(e) {
  if (e.code === 'Space' && (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey) {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.repeat) return;
    if (rec) finish(); else listen({ hold: true });
    return;
  }
  if (!ov) return;
  if (e.key === 'Escape') {
    if (document.querySelector('.menu')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    close();
  } else if (e.key === 'Enter' && rec) {
    e.preventDefault();
    e.stopImmediatePropagation();
    finish();
  }
}

function onKeyUp(e) {
  if (!rec || !rec.hold || !['Space', 'ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'MetaLeft', 'MetaRight'].includes(e.code)) return;
  // A quick press, or one that ended before the microphone was ready, keeps listening.
  if (rec.t0 && performance.now() - rec.since >= HOLD_MS) finish();
  else { rec.hold = false; if (rec.sayHint) rec.sayHint(); }
}

function onAway() {
  if (!rec) return;
  dropRecording();
  showInput({ error: 'Stopped listening because the window lost focus.' });
}

export function setup() {
  const tools = document.querySelector('#topbar-tools');
  if (tools) {
    micBtn = h('button', {
      class: 'ibtn', id: 'voice-btn', title: `Voice command (hold ${KEYS})`, 'aria-label': 'Voice command',
      onclick: () => { if (rec) finish(); else if (ov) close(); else listen(); },
    }, icon('mic', 16));
    // Keep the caret where it is, so "this" and "write down" know the place.
    micBtn.addEventListener('mousedown', (e) => e.preventDefault());
    tools.append(micBtn);
  }
  registerCommand({ id: 'voice.speak', label: 'Voice command', icon: 'mic', keys: KEYS, run: () => listen() });
  registerCommand({ id: 'voice.type', label: 'Type a command', icon: 'keyboard', run: typeCommand });

  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('blur', onAway);
  document.addEventListener('visibilitychange', () => { if (document.hidden) onAway(); });
  on('board:locked', () => close(false));
  // A click elsewhere closes the panel, unless it's listening or working.
  document.addEventListener('pointerdown', (e) => {
    if (!ov || ov.el.contains(e.target) || (micBtn && micBtn.contains(e.target))) return;
    if (['input', 'choices', 'confirm'].includes(ov.state)) close(false);
  }, true);
}
