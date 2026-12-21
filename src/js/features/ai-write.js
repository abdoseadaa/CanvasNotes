// AI writing: summarize, rewrite, translate, continue writing, extract tasks
// and Ask AI, in the AI menus (blocks, selected text, Space cards). The
// prompts are in main/ai-tasks/write.js.
//
// ai-write-units.js  rewriting and translating in place
// ai-write-ask.js    the Ask AI popover
// ai-write-place.js  where results go on the board
// css/ai-write.css   also has the right-to-left text rules

import { api, settings, registerCommand } from '../api.js';
import { toast, openMenu } from '../ui.js';
import { newItem, itemText, uid } from '../model.js';
import { setRich, joinContent, createEditor } from '../rich.js';
import {
  registerAiAction, isTextual, hasVerbatim, expandList, sourceText, runAi, ensureAi, holdItems, buildItems, STYLE_MARK,
} from '../ai-core.js';
import { commit, addNear, addOnTop } from './ai-write-place.js';
import { runUnits, cleanInline } from './ai-write-units.js';
import { openAsk, askText, rectOf } from './ai-write-ask.js';

// ---------- remembered choices ----------

/** settings().aiWrite: { summaryAt, translateTo, recent, languages }, checked on every read. */
function prefs() {
  const s = settings();
  const p = s.aiWrite && typeof s.aiWrite === 'object' ? s.aiWrite : {};
  const strings = (v, n) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x).slice(0, n) : []);
  s.aiWrite = {
    summaryAt: p.summaryAt === 'before' ? 'before' : 'after',
    translateTo: p.translateTo === 'after' ? 'after' : 'replace',
    recent: strings(p.recent, 5),
    languages: strings(p.languages, 3),
  };
  return s.aiWrite;
}
function setPref(patch) {
  Object.assign(prefs(), patch);
  api.saveLibrary();
}

/** Radio entries that remember a choice and keep the submenu open. */
function choice(heading, key, options, reopen) {
  // Called while the parent menu is still showing, so the submenu can come back in its place.
  const m = document.querySelector('.menu');
  const r = m && m.getBoundingClientRect();
  const at = r ? { x: r.left, y: r.top } : { x: 80, y: 80 };
  const cur = prefs()[key];
  return ['sep', { heading }, ...options.map(([value, label]) => ({
    label, icon: value === cur ? 'circle-check' : 'circle',
    onClick: () => { setPref({ [key]: value }); openMenu(at, reopen()); },
  }))];
}

// ---------- which items ----------

const withText = (items) => items.filter((it) => isTextual([it]) && itemText(it).trim());

/** The items with text, for actions that add something new. A bullet stands for its list. */
const source = (items, info) => {
  if (info.part) return true;
  const list = withText(expandList(items, info));
  return list.length ? list : false;
};
/** The items with text, for actions that change each one where it is. */
const each = (items, info) => {
  if (info.part) return true;
  const list = withText(items).filter((it) => !hasVerbatim([it])); // code and equations stay as they are
  return list.length ? list : false;
};

const partText = (it, part) => (it.type === 'text' ? STYLE_MARK[it.style] || '' : '') + part.mid.text;

/** Runs a task and adds what it returns near the items, leaving them alone. */
async function addFrom(task, items, info, { options, label, done, where = 'after', build = buildItems }) {
  if (!(await ensureAi())) return;
  const held = holdItems(items);
  const r = await runAi(task, { text: info.part ? partText(items[0], info.part) : sourceText(items), options, label });
  const now = r && held();
  if (!now) return;
  const made = build(r);
  addNear(now.board, now.items, made, where);
  commit(done, made[0]);
}

// ---------- summarize ----------

const summarize = (length) => (items, info) => addFrom('summarize', items, info, {
  options: { length }, label: 'Summarizing', done: 'Added a summary', where: prefs().summaryAt,
});

function summarizeMenu(items, info) {
  const go = (length) => () => summarize(length)(items, info);
  return [
    { label: 'One line', icon: 'minus', onClick: go('line') },
    { label: 'Short', icon: 'text-align-start', onClick: go('short') },
    { label: 'Key takeaways', icon: 'list', onClick: go('points') },
    ...choice('Put it', 'summaryAt', [['before', 'Above the original'], ['after', 'Below the original']],
      () => [{ heading: 'Summarize' }, ...summarizeMenu(items, info)]),
  ];
}

async function summarizeBoard() {
  const board = api.board();
  if (!board) return;
  const text = sourceText(board.items.filter((it) => it.type !== 'arrow'));
  if (!text.trim()) { toast('There is nothing to summarize on this board.'); return; }
  if (text.length > 60000) { toast('This board is too long to summarize in one go. Select part of it instead.'); return; }
  if (!(await ensureAi())) return;
  const held = holdItems([]);
  const r = await runAi('summarize', { text, options: { length: 'board' }, label: 'Summarizing' });
  const now = r && held();
  if (!now) return;
  const made = buildItems(r);
  if (now.board.items.length) addOnTop(now.board, made); else now.board.items.push(...made);
  commit('Added a summary at the top', made[0]);
}

// ---------- rewrite ----------

const MODES = [
  ['grammar', 'Fix grammar', 'spell-check', 'Fixed the grammar'],
  ['shorter', 'Shorter', 'fold-vertical', 'Made it shorter'],
  ['longer', 'Longer', 'unfold-vertical', 'Made it longer'],
  ['simpler', 'Simpler', 'feather', 'Made it simpler'],
  ['formal', 'More formal', 'briefcase', 'Made it more formal'],
  ['friendly', 'More friendly', 'smile', 'Made it friendlier'],
];
const rewriteMenu = (items, info) => MODES.map(([mode, label, icon, done]) => ({
  label, icon, onClick: () => runUnits('rewrite', items, { part: info.part, options: { mode }, label: 'Rewriting', done }),
}));

// ---------- translate ----------

const LANGUAGES = ['English', 'Arabic', 'French', 'Spanish', 'German', 'Turkish', 'Chinese (Simplified)'];
// The same rule as the task's, so a typo is caught before anything is sent.
const LANGUAGE = /^[\p{L}\p{M}][\p{L}\p{M} ()'’.-]{1,39}$/u;

function translate(items, info, lang) {
  const p = prefs();
  setPref({ languages: [lang, ...p.languages.filter((l) => l.toLowerCase() !== lang.toLowerCase())].slice(0, 3) });
  return runUnits('translate', items, {
    part: info.part, where: p.translateTo, options: { language: lang }, label: 'Translating',
    done: p.translateTo === 'after' ? `Added the ${lang} translation` : `Translated to ${lang}`,
  });
}

function translateMenu(items, info) {
  const recent = prefs().languages;
  const rest = LANGUAGES.filter((l) => !recent.some((x) => x.toLowerCase() === l.toLowerCase()));
  const entry = (icon) => (l) => ({ label: l, icon, onClick: () => translate(items, info, l) });
  return [
    ...recent.map(entry('history')),
    ...rest.map(entry('languages')),
    {
      label: 'Other language…', icon: 'plus',
      onClick: async () => {
        const lang = await askText(rectOf(items, info.part), {
          title: 'Translate to', placeholder: 'Language, then Enter',
          check: (v) => (LANGUAGE.test(v) ? null : 'Type the name of a language.'),
        });
        if (lang) translate(items, info, lang);
      },
    },
    ...choice('Result', 'translateTo', [['replace', 'Replace the original'], ['after', 'Add below the original']],
      () => [{ heading: 'Translate' }, ...translateMenu(items, info)]),
  ];
}

// ---------- continue writing ----------

const CONTEXT = 6000; // characters of the page before the passage

async function continueWriting([it]) {
  const board = api.board();
  if (!board || !(await ensureAi())) return;
  const held = holdItems([it]);
  const was = it.text || '';
  const above = sourceText(board.items.slice(0, board.items.indexOf(it)).filter((x) => isTextual([x])));
  const title = String(board.title || '').trim();
  const before = [title && title !== 'Untitled' ? `Page title: ${title}` : '', above.slice(-CONTEXT)].filter(Boolean).join('\n\n');
  // Only the end of a very long block matters.
  const r = await runAi('continue', { text: `<before>\n${before}\n</before>\n<passage>\n${(STYLE_MARK[it.style] || '') + was.slice(-20000)}\n</passage>`, label: 'Writing' });
  const now = r && held();
  if (!now) return;
  const live = now.items[0];
  if ((live.text || '') !== was) { toast('The text changed while AI was working, so the result was not added.'); return; }

  const blocks = r.blocks.map((b) => ({ style: b.style, ...cleanInline(b.html) })).filter((b) => b.text.trim());
  // Some models start over from the beginning of the passage.
  if (blocks.length && blocks[0].text.startsWith(was.trim()) && was.trim()) {
    const rest = createEditor({ html: blocks[0].html, text: blocks[0].text }).slice(was.trim().length);
    if (rest.text.trim()) Object.assign(blocks[0], rest); else blocks.shift();
  }
  const heading = live.style === 'h1' || live.style === 'h2';
  if (blocks.length && r.unfinished !== 'no' && !heading) {
    const first = blocks.shift();
    // No space inside a word, before punctuation, or in scripts written without spaces.
    const tight = r.unfinished === 'word' || /\s$/.test(was) || /^[\s.,;:!?…)\]}،؛؟。，、]/.test(first.text)
      || /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]$/u.test(was);
    setRich(live, joinContent(tight ? live : joinContent(live, { text: ' ' }), first));
    delete live.h;
  }
  let made = [];
  if (live.type === 'sticky') {
    for (const b of blocks) {
      const line = b.style === 'bullet' ? joinContent({ text: '• ' }, b) : b;
      setRich(live, joinContent(joinContent(live, { text: '\n' }), line));
      delete live.h;
    }
  } else {
    made = blocks.map((b) => { const t = newItem('text', { style: b.style }); setRich(t, b); return t; });
    if (made.length) addNear(now.board, [live], made);
  }
  if (!made.length && live.text === was) { toast('The model returned no text.'); return; }
  commit('Continued writing', made[0] || live);
}

// ---------- extract tasks ----------

/** Today in the user's time zone, as YYYY-MM-DD. */
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const extractTasks = (items, info) => addFrom('extract_tasks', items, info, {
  options: { today: today() }, label: 'Finding tasks', done: 'Added a checklist',
  build: (r) => [newItem('checklist', {
    title: r.title,
    rows: r.items.map((x) => ({ id: uid(), text: x.text, done: x.done, ...(x.due ? { due: x.due } : {}) })),
  })],
});

// ---------- setup ----------

export function setup() {
  registerAiAction({ key: 'summarize', label: 'Summarize', icon: 'text-quote', order: 20, when: source, children: summarizeMenu });
  registerAiAction({ key: 'rewrite', label: 'Rewrite', icon: 'pen-line', order: 21, when: each, children: rewriteMenu });
  registerAiAction({ key: 'translate', label: 'Translate', icon: 'languages', order: 22, when: each, children: translateMenu });
  registerAiAction({
    key: 'continue', label: 'Continue writing', icon: 'text-cursor-input', order: 23, parts: false,
    when: (items) => items.length === 1 && (items[0].type === 'text' || items[0].type === 'sticky') && !!itemText(items[0]).trim(),
    run: continueWriting,
  });
  registerAiAction({
    key: 'extract_tasks', label: 'Extract tasks', icon: 'list-plus', order: 24, run: extractTasks,
    // A checklist on its own is already a list of tasks.
    when: (items, info) => (info.part || items.some((it) => it.type !== 'checklist') ? source(items, info) : false),
  });
  registerAiAction({
    key: 'instruct', label: 'Ask AI…', icon: 'message-circle-question-mark', order: 25, when: source,
    run: (items, info) => {
      const p = prefs();
      openAsk(items, info, { recent: p.recent, save() { setPref({ recent: this.recent }); } });
    },
  });
  registerCommand({ id: 'ai.summarizeBoard', label: 'Summarize this board', icon: 'text-quote', run: summarizeBoard });

  const title = document.getElementById('board-title');
  if (title) title.dir = 'auto';
}
