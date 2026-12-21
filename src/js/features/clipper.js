// Web clipper: reads a page and adds its summary, key points or full text to
// the board, with the source link and the date.
//
// The main process fetches the page (main/features/clipper.js), clip-extract.js
// finds the article, and AI writes the summary (main/ai-tasks/clipper.js). Full
// text needs no AI. The page's words are untrusted: they only reach the board
// as sanitized text blocks.

import { h } from '../dom.js';
import { api, registerInsert, registerCommand, registerItemActions } from '../api.js';
import { newItem, estimateH, hostOf } from '../model.js';
import { arrange } from '../arrange.js';
import { toast } from '../ui.js';
import { tableFromGrid } from '../table-model.js';
import { safeHref } from '../rich.js';
import { place, runAi, ensureAi, refreshAi, aiReady, aiFeatureOn, busyPill, undoToast, textFromBlock } from '../ai-core.js';
import { extractArticle, countWords } from '../clip-extract.js';
import { askWeb, boardRect } from '../web-prompt.js';
import { isLinkCard } from './embed.js';

const WHAT = [
  { key: 'summary', label: 'Summary', ai: true },
  { key: 'points', label: 'Key points', ai: true },
  { key: 'both', label: 'Summary and full text', ai: true },
  { key: 'full', label: 'Full text', ai: false },
];
const PART = 45000; // characters per AI request
const MAX_PARTS = 6;
const MAX_FULL = 120000; // characters of full text kept on the board
const MAX_FULL_BLOCKS = 600;
const PROBLEMS = {
  login: 'This page asks you to sign in, so there\'s no text to clip.',
  script: 'This page only shows its text in a browser, so there\'s nothing to clip.',
  empty: 'No article text was found on this page.',
};

const num = (n) => new Intl.NumberFormat().format(n);
const dayText = (iso) => new Date(`${iso}T00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------- asking ----------

/** Choices for what to keep. `value()` gives the picked key. */
function whatPicker() {
  const on = aiFeatureOn('clip');
  let cur = localStorage.getItem('clip-what');
  if (!WHAT.some((w) => w.key === cur)) cur = 'summary';
  if (!on || (!aiReady() && WHAT.find((w) => w.key === cur).ai)) cur = 'full';
  const list = WHAT.filter((w) => on || !w.ai);
  const el = h('div', { class: 'clip-what', role: 'radiogroup', 'aria-label': 'What to add' }, list.map((w) => {
    const input = h('input', { type: 'radio', name: 'clip-what', value: w.key });
    input.checked = w.key === cur;
    input.addEventListener('change', () => { cur = w.key; });
    return h('label', { class: 'clip-opt' }, input, h('span', {}, w.label));
  }), !on ? h('div', { class: 'pop-hint' }, 'Summaries are switched off in AI settings.')
    : !aiReady() ? h('div', { class: 'pop-hint' }, 'Summaries need an AI key. Full text works without one.') : null);
  return { el, value: () => cur };
}

async function askClip(rect, side, url = '') {
  await refreshAi().catch(() => {});
  const what = whatPicker();
  const r = await askWeb(rect, {
    side, title: 'Clip a web page', button: 'Clip', value: url, extra: what.el,
    parse: (v) => {
      const href = safeHref(v.trim());
      return href ? { url: href } : { error: v.trim() ? 'That isn\'t a link. Use a full address that starts with https://' : 'Paste a link first.' };
    },
  });
  if (!r) return null;
  localStorage.setItem('clip-what', what.value());
  return { url: r.url, what: what.value() };
}

// ---------- reading and summarizing ----------

/** Paragraph-sized pieces joined into parts of at most PART characters. */
function splitParts(blocks) {
  const parts = [];
  let cur = '';
  for (const b of blocks) {
    const mark = b.style === 'h2' ? '## ' : b.style === 'bullet' ? '- ' : b.style === 'quote' ? '> ' : '';
    for (let s = mark + b.text; s; s = s.slice(PART)) {
      const piece = s.slice(0, PART);
      if (cur && cur.length + piece.length + 2 > PART) { parts.push(cur); cur = ''; }
      cur += (cur ? '\n\n' : '') + piece;
    }
  }
  if (cur) parts.push(cur);
  return parts;
}

/** Runs the summary, in parts for a long article. Resolves with { blocks, note } or null (already shown). */
async function summarize(art, kind) {
  const all = splitParts(art.blocks);
  const head = art.title ? `Title: ${art.title}\n\n` : '';
  const label = kind === 'points' ? 'Finding key points' : 'Summarizing';
  if (all.length === 1) {
    const r = await runAi('clipSummary', { text: head + all[0], options: { kind }, label });
    return r && { blocks: r.blocks, note: '' };
  }
  const parts = all.slice(0, MAX_PARTS);
  const notes = [];
  for (let i = 0; i < parts.length; i++) {
    const r = await runAi('clipPart', { text: head + parts[i], label: `Reading part ${i + 1} of ${parts.length}` });
    if (!r) return null;
    notes.push(...r.notes);
  }
  const r = await runAi('clipSummary', { text: head + notes.map((n) => `- ${n}`).join('\n').slice(0, 55000), options: { kind, notes: true }, label });
  if (!r) return null;
  const kept = parts.reduce((n, p) => n + p.length, 0) / all.reduce((n, p) => n + p.length, 0);
  return { blocks: r.blocks, note: all.length > parts.length ? `The article is very long. The summary covers the first ${Math.round(kept * 100)}% of it.` : '' };
}

/** The article's blocks as items, up to the size limits. */
function fullText(art) {
  const items = [];
  let chars = 0;
  let used = 0;
  for (const b of art.blocks) {
    if (chars + b.text.length > MAX_FULL || used >= MAX_FULL_BLOCKS) break;
    chars += b.text.length;
    used++;
    items.push(b.grid ? newItem('table', tableFromGrid(b.grid)) : textFromBlock(b));
  }
  const left = countWords(art.blocks.slice(used));
  return { items, note: left ? `The rest was left out: about ${num(left)} more words.` : '' };
}

// ---------- putting it on the board ----------

const CARD_CHARS = 1800; // a new text card starts after this much, or at a heading once a card has some text
/** Text cards of several blocks each. In Space a clip is a few cards, not one per paragraph. */
function mergeText(items) {
  const out = [];
  let run = [];
  const flush = () => {
    if (!run.length) return;
    const html = run.map((it, i) => {
      const body = it.html || esc(it.text).replace(/\n/g, '<br>');
      const line = it.style === 'bullet' ? `• ${body}` : it.style === 'h2' ? `<b>${body}</b>` : it.style === 'quote' ? `<i>${body}</i>` : body;
      const tight = it.style === 'bullet' && run[i + 1] && run[i + 1].style === 'bullet';
      return line + (i === run.length - 1 ? '' : tight ? '<br>' : '<br><br>');
    }).join('');
    out.push(textFromBlock({ style: 'p', html }));
    run = [];
  };
  let size = 0;
  for (const it of items) {
    if (it.type !== 'text') { flush(); size = 0; out.push(it); continue; }
    if (size > CARD_CHARS || (it.style === 'h2' && size > CARD_CHARS / 3)) { flush(); size = 0; }
    run.push(it);
    size += it.text.length;
  }
  flush();
  return out;
}

const CLIP_W = 520;

const heading = (text) => newItem('text', { style: 'h2', text });
const small = (html) => textFromBlock({ style: 'p', html: `<i>${html}</i>` });

/** "By Jo Bloggs · Published 3 March 2026 · Clipped 22 December 2026 from example.com" */
function sourceLine(art, url) {
  const d = new Date();
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const parts = [];
  if (art.author) parts.push(`By ${esc(art.author)}`);
  if (art.date) parts.push(`Published ${esc(dayText(art.date))}`);
  parts.push(`Clipped ${esc(dayText(today))} from <a href="${esc(url)}">${esc(hostOf(url))}</a>`);
  return small(parts.join(' · '));
}

let busy = false;

/**
 * Clips a page. `card` is an existing link card to clip under; otherwise the
 * clip starts with a new one. `anchor` is the empty line it was asked from.
 */
async function clip({ url, what }, { card = null, anchor = null, at = null } = {}) {
  if (busy) { toast('A page is already being clipped.'); return; }
  const wantsAi = WHAT.find((w) => w.key === what).ai;
  if (wantsAi && !(await ensureAi())) return;
  const boardId = api.board() && api.board().id;
  if (!boardId) return;
  busy = true;
  let done = busyPill('Reading the page');
  try {
    const page = await window.cn.invoke('x:clip:fetch', url);
    const linkOnly = card ? null : { label: 'Add a link card', onClick: () => api.insertItems([newItem('link', { url })], at || undefined) };
    if (!page.ok) { toast(page.error, 8000, ['scheme', 'local', 'missing'].includes(page.why) ? null : linkOnly); return; }
    const art = extractArticle(page.html, page.url);
    if (art.problem) { toast(PROBLEMS[art.problem], 8000, linkOnly); return; }

    // The lead image and icon load while the summary is written.
    const extras = card ? null : window.cn.invoke('x:clip:card', { image: art.image, icons: [...art.icons, new URL('/favicon.ico', page.url).href] }).catch(() => ({}));
    done();
    done = () => {};
    let sum = null;
    if (wantsAi) {
      sum = await summarize(art, what === 'points' ? 'points' : 'summary');
      if (!sum && what !== 'both') return; // the reason was shown
    }
    const pic = extras ? await extras : {};

    const items = [];
    if (!card) {
      items.push(newItem('link', {
        url: page.url, title: art.title || hostOf(page.url), desc: art.desc, site: art.site, fetched: Date.now(),
        ...(pic.icon ? { icon: pic.icon } : {}), ...(pic.file ? { file: pic.file, iw: pic.iw || 0, ih: pic.ih || 0 } : {}),
      }));
    }
    items.push(sourceLine(art, page.url));
    if (page.truncated || art.cut) items.push(small('This page is very long, and only the first part of it was read.'));
    if (art.paid) items.push(small('This article is for subscribers, so the text may be cut short.'));
    if (sum) {
      items.push(heading(what === 'points' ? 'Key points' : 'Summary'), ...sum.blocks.map((b) => textFromBlock(b)));
      if (sum.note) items.push(small(esc(sum.note)));
    }
    if (what === 'full' || what === 'both') {
      const full = fullText(art);
      if (sum) items.push(heading('Full text'));
      items.push(...full.items);
      if (full.note) items.push(small(esc(full.note)));
    }
    insertClip(items, { boardId, card, anchor, at });
  } catch (err) {
    console.error(err);
    toast('That page couldn\'t be clipped.');
  } finally {
    done();
    busy = false;
  }
}

function insertClip(items, { boardId, card, anchor, at }) {
  const board = api.board();
  if (!board || board.id !== boardId) { toast('The board changed, so the clip was not added.'); return; }
  const live = (it) => it && board.items.find((x) => x.id === it.id);
  const from = live(card);
  const line = live(anchor);
  const space = api.mode() === 'space';
  if (space) {
    items = mergeText(items);
    for (const it of items) if (it.type !== 'table') it.w = CLIP_W;
    const others = [...board.items];
    if (from) {
      arrange(items, from.x, from.y + estimateH(from) + 16, others);
      board.items.splice(board.items.indexOf(from) + 1, 0, ...items);
    } else {
      // The view turns the screen position into a place on the canvas.
      api.insertItems([items[0]], at || undefined);
      arrange(items, items[0].x, items[0].y, others);
      board.items.push(...items.slice(1));
    }
  } else {
    const last = board.items[board.items.length - 1];
    const empty = (it) => it && it.type === 'text' && !String(it.text || '').trim();
    if (from) place(board, items, { after: from });
    else if (empty(line)) place(board, items, { replace: [line] });
    else if (line) place(board, items, { after: line });
    else if (empty(last)) place(board, items, { replace: [last] });
    else if (last) place(board, items, { after: last });
    else board.items.push(...items);
    for (const it of items) it.auto = true; // Space finds room for them when it's opened
  }
  api.change();
  api.rerender();
  if (space) api.openBoard(board.id, { reveal: items[0].id });
  undoToast('Added the page');
}

// ---------- setup ----------

/** The Tidy block the caret is in, so the clip lands there however long it takes. */
function currentLine() {
  const row = document.activeElement && document.activeElement.closest && document.activeElement.closest('.blk[data-id]');
  const board = api.board();
  return (row && board && board.items.find((it) => it.id === row.dataset.id)) || null;
}

export function setup() {
  registerInsert({
    id: 'clip', label: 'Clip a web page', icon: 'newspaper', kw: 'clip article read save summary web page url website link',
    run: async ({ rect, mode }) => {
      const anchor = mode === 'tidy' ? currentLine() : null;
      const r = await askClip(rect, mode === 'space' ? 'right' : 'below');
      if (r) clip(r, { anchor, at: boardRect().center });
      return null; // it puts itself on the board when it's ready
    },
  });
  registerCommand({
    id: 'clip.page', label: 'Clip a web page', icon: 'newspaper',
    run: async () => {
      const at = boardRect();
      const r = await askClip(at, 'below');
      if (r) clip(r, { at: at.center });
    },
  });
  registerItemActions((items, info) => (items.length === 1 && isLinkCard(items[0]) ? [
    { heading: 'Web page' },
    {
      label: 'Clip this page', icon: 'newspaper',
      onClick: async () => {
        const el = document.querySelector(`[data-id="${items[0].id}"]`);
        const rect = el ? el.getBoundingClientRect() : boardRect();
        const r = await askClip(rect, info.mode === 'space' ? 'right' : 'below', items[0].url);
        if (r) clip(r, r.url === safeHref(items[0].url) ? { card: items[0] } : { at: boardRect().center });
      },
    },
  ] : []));
}
