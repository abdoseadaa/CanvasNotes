// The first AI actions (format, checklist, bullet points, table, read image,
// transcribe), the AI menus for selected text, and the AI settings page.
//
// Shared pieces for other AI features are in ../ai-core.js.

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { api, on, registerItemActions, registerSettingsRow, registerCommand } from '../api.js';
import { toast, openMenu } from '../ui.js';
import { newItem } from '../model.js';
import { addBarButton } from '../rich.js';
import {
  aiState, setAiState, refreshAi, aiBusy, aiCall, ensureAi, aiFeatureOn, aiEntries, registerAiAction, setAiSettingsPage,
  isTextual, hasVerbatim, expandList, sourceText, buildItems, place, imageData, runOnItems, holdItems, undoToast,
} from '../ai-core.js';

/** Name of a task in the usage list: its feature's label, or the task's own name. */
const labelOf = (task) => {
  const f = aiState().features.find((x) => x.key === task);
  return f ? f.label : task.replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase());
};
const PROVIDER_NAME = { anthropic: 'Anthropic', openai: 'OpenAI' };

// ---------- actions ----------

async function transcribe(it) {
  if (!(await ensureTranscribe())) return;
  const held = holdItems([it]);
  const r = await aiCall('x:ai:transcribe', { file: it.file, duration: it.duration || 0 }, { label: 'Transcribing' });
  const now = r && held();
  if (!now) return;
  const made = r.text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).map((p) => newItem('text', { text: p }));
  place(now.board, made, { after: now.items[0] });
  api.change();
  api.rerender();
  undoToast('Added the transcript');
}

async function ensureTranscribe() {
  if (aiState().keys.openai.set) return true;
  return ensureAi(); // no key at all opens settings; otherwise the call explains what's missing
}

async function readImage(it) {
  if (!(await ensureAi())) return;
  let image;
  try { image = await imageData(it); } catch { toast('This image couldn\'t be read.'); return; }
  runOnItems('image', [it], { where: 'after', image, text: it.caption ? `Caption: ${it.caption}` : '', label: 'Reading image', done: 'Added the text from the image' });
}

function registerCoreActions() {
  // In Tidy a bullet stands for the list around it, unless part of it is selected.
  const textual = (test) => (items, info) => {
    if (!isTextual(items)) return false;
    const list = info.part ? items : expandList(items, info);
    if (info.part) return true;
    return sourceText(list).trim() && test(list, (t) => list.length === 1 && list[0].type === t) ? list : false;
  };
  const turn = (key, label, icon, order, test, done, doneSel) => registerAiAction({
    key, label, icon, order, when: textual(test),
    run: (items, info) => { if (info.part) lastSel = null; return runOnItems(key, items, { part: info.part, done: info.part ? doneSel : done }); },
  });
  turn('format', 'Format', 'wand-sparkles', 10, (l) => l.some((it) => it.type === 'text' || it.type === 'sticky') && !hasVerbatim(l), 'Formatted', 'Formatted the selection');
  turn('todo', 'Turn into checklist', 'list-checks', 11, (l, only) => !only('checklist'), 'Turned into a checklist', 'Turned the selection into a checklist');
  turn('points', 'Turn into bullet points', 'list', 12, (l) => !l.every((it) => it.type === 'text' && it.style === 'bullet'), 'Turned into bullet points', 'Turned the selection into bullet points');
  turn('table', 'Turn into table', 'table', 13, (l, only) => !only('table'), 'Turned into a table', 'Turned the selection into a table');
  registerAiAction({ key: 'image', label: 'Read image', icon: 'scan-text', order: 90, when: (items) => items.length === 1 && items[0].type === 'image', run: (items) => readImage(items[0]) });
  registerAiAction({ key: 'transcribe', label: 'Transcribe', icon: 'audio-lines', order: 91, when: (items) => items.length === 1 && ['audio', 'soundpin'].includes(items[0].type), run: (items) => transcribe(items[0]) });
}

/** Entries for items: the remembered selection of a single block wins. */
function actionsFor(items, info) {
  const part = items.length === 1 ? rememberedPart(items[0]) : null;
  return aiEntries(items, info, part);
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
  const entries = aiEntries([it], { mode, board }, part);
  if (entries.length) openMenu(at, entries);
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
  if (!aiState() || aiBusy() > 2) return false;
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
  if (r && r.ok) setAiState(r); else toast(r && r.error || 'Couldn\'t save.');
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
  await refreshAi();
  if (!aiState()) { toast('AI settings are unavailable.'); return; }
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
            h('p', { class: 'ai-page-sub' }, 'Write, summarize, tidy up and ask about your notes, read images and transcribe voice notes, with your own Anthropic or OpenAI key.'))),
        body)));
  const key = (e) => {
    if (e.key !== 'Escape' || e.target.closest('select, input')) return;
    if (document.querySelector('.menu, .popover')) return;
    e.stopPropagation();
    closeDialog();
  };
  document.addEventListener('keydown', key, true);
  const unsub = window.cn.on('x:ai:usage', (u) => { if (aiState()) aiState().usage = u; if (dialog) renderUsage(); });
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
    if (!aiState().keys[provider].set) { models[provider] = []; return; }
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
    const u = aiState().usage;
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
        h('span', {}, labelOf(t)), h('span', { class: 'ai-hint' }, `${v.calls} · ${money(v.cost)}`)))) : null,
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
            if (r && r.ok) { setAiState(r); renderUsage(); }
          },
        }, 'Reset this month'))].filter(Boolean));
  }

  function keyBlock(provider) {
    const k = aiState().keys[provider];
    const name = PROVIDER_NAME[provider];
    const err = h('div', { class: 'pop-err' });
    if (k.set) {
      return h('div', { class: 'ai-key' },
        h('div', { class: 'ai-key-set' }, icon('key-round', 15),
          h('span', {}, k.source === 'env' ? `Using the key from .env (${k.hint}), development only` : `Key saved (${k.hint})`)),
        k.source === 'saved' ? h('button', {
          class: 'ai-link danger', onclick: async () => {
            const r = await window.cn.invoke('x:ai:setKey', provider, null);
            if (r && r.ok) { setAiState(r); models[provider] = []; render(); }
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
      if (r && r.ok) { setAiState(r); models[provider] = null; render(); } else err.textContent = r && r.error || 'Couldn\'t save the key.';
    };
    btn.addEventListener('click', submit);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    const where = provider === 'anthropic' ? 'platform.claude.com' : 'platform.openai.com';
    return h('div', { class: 'ai-key' },
      h('div', { class: 'pop-row' }, input, btn), err,
      h('div', { class: 'ai-hint' }, `Get a key at ${where}. It's checked, then stored encrypted on this PC. Requests go straight from this PC to ${name}.`));
  }

  async function render() {
    const c = aiState().config;
    const p = c.provider;
    if (models[p] === null) { body.replaceChildren(h('div', { class: 'ai-hint' }, 'Loading models…')); await loadModels(p); }
    if (aiState().keys.openai.set && !models.openai) await loadModels('openai');
    const list = models[p] || [];
    const cur = list.find((m) => m.id === c.model[p]);
    const kids = [];

    kids.push(h('div', { class: 'ai-section' }, 'Provider'),
      h('div', { class: 'ai-seg', role: 'radiogroup', 'aria-label': 'Provider' }, ['anthropic', 'openai'].map((v) => h('button', {
        class: v === p ? 'on' : '', role: 'radio', 'aria-checked': String(v === p),
        onclick: async () => { if (v !== p && await save({ provider: v })) render(); },
      }, PROVIDER_NAME[v]))),
      keyBlock(p));

    if (aiState().keys[p].set) {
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
    const hasOpenAI = aiState().keys.openai.set;
    kids.push(h('div', { class: 'ai-section' }, 'Actions'),
      h('div', { class: 'ai-hint ai-under' }, 'Select cards in Space and click the sparkles button, or open a block\'s menu in Tidy.'),
      ...aiState().features.map((x) => (x.key === 'transcribe'
        ? toggle(x.label, hasOpenAI ? 'Uses OpenAI, whichever provider is chosen above.' : 'Needs an OpenAI key, since Claude\'s API doesn\'t take audio.',
          aiFeatureOn('transcribe'), async (v) => { if (await save({ features: { transcribe: v } })) render(); })
        : toggle(x.label, x.hint || null, aiFeatureOn(x.key), (v) => save({ features: { [x.key]: v } })))));
    if (!hasOpenAI && f.transcribe && p !== 'openai') kids.push(keyBlock('openai'));
    if (hasOpenAI && f.transcribe) {
      const tm = transcribeModels.length ? transcribeModels : ['gpt-4o-mini-transcribe', 'gpt-4o-transcribe', 'whisper-1'];
      const rate = (m) => (aiState().perMinute[m] ? ` · $${aiState().perMinute[m]}/min` : '');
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
  setAiSettingsPage(openDialog);
  refreshAi().catch(() => {});
  registerCoreActions();
  registerItemActions((items, info) => (aiBusy() > 2 ? [] : actionsFor(items, info)));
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
