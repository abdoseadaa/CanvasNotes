// "Send to Claude" and "Send to Claude Code": opens the Claude app with the
// selected notes already in the input, ready to send. main/features/claude.js
// opens it; this turns items into text and collects their files.

import { api, registerItemActions } from '../api.js';
import { estimateH, itemText } from '../model.js';
import { toast } from '../ui.js';
import { dataOf } from '../chart-data.js';
import { elsOf } from '../draw-core.js';
import { drawingPng } from '../draw-dom.js';
import { boardToMarkdown, FILES_TOKEN, snapshot } from './export.js';

const cell = (v) => String(Array.isArray(v) ? v.join(', ') : v === true ? 'Yes' : v === false ? 'No' : v ?? '').replace(/\s+/g, ' ').replace(/\|/g, '\\|');
const ROWS = 500;

/** A chart as the numbers behind it. */
function chartText(it) {
  const d = dataOf(it);
  if (!d || !d.cols.length) return '';
  const row = (l) => `| ${l.join(' | ')} |`;
  return [it.title ? `**${it.title}**\n` : '', row(d.cols.map((c) => cell(c.name))), row(d.cols.map(() => '---')), ...d.rows.slice(0, ROWS).map((r) => row(r.map(cell)))].filter(Boolean).join('\n');
}

/** Items as Markdown, and the pictures and PDFs among them. */
export async function forClaude(items) {
  const parts = []; // { md, list }
  const files = [];
  const add = (f, what) => { files.push(f); parts.push({ md: `[${what}: ${f.name}]` }); };
  // Live lists, their charts and linked drawings bring what they show with them.
  const { items: list } = await snapshot({ id: (api.board() || {}).id, items });
  for (const it of list) {
    const label = String(it.caption || it.title || it.name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const drawn = it.type === 'drawing' ? it : it.type === 'drawref' ? it.snap : null;
    if (it.type === 'image' && it.file) add({ media: it.file, name: label || it.file }, 'Picture');
    else if (it.type === 'pdf' && it.file) add({ media: it.file, name: label || it.file }, 'PDF');
    else if (drawn && elsOf(drawn).length) {
      const n = files.length + 1;
      try { add({ bytes: new Uint8Array(await (await drawingPng(drawn)).arrayBuffer()), name: `${drawn.title || `Drawing ${n}`}.png` }, 'Drawing'); } catch (err) { console.error(err); }
    } else if (it.type === 'chart') parts.push({ md: chartText(it) });
    else if (it.type === 'site') parts.push({ md: itemText(it).slice(0, 20000) });
    else if (it.type === 'text' && it.style === 'p' && !it.html) parts.push({ md: itemText(it) });
    else {
      const { md } = boardToMarkdown({ items: [it] }, { bare: true });
      parts.push({ md: md.replace(new RegExp(`!?\\[([^\\]]*)\\]\\(${FILES_TOKEN}[^)]*\\)`, 'g'), '$1'), list: it.type === 'text' && it.style === 'bullet' });
    }
  }
  const text = parts.map((p) => ({ ...p, md: p.md.trim() })).filter((p) => p.md)
    .reduce((s, p, i, all) => s + (i ? (p.list && all[i - 1].list ? '\n' : '\n\n') : '') + p.md, '');
  return { text, files };
}

/** A frame brings the cards inside it, from top to bottom. */
function withFrames(items) {
  const board = api.board();
  const has = new Set(items);
  if (!board || !items.some((it) => it.type === 'frame')) return items;
  return items.flatMap((f) => {
    if (f.type !== 'frame') return [f];
    const inside = board.items.filter((it) => {
      if (has.has(it) || it.type === 'arrow' || it.type === 'frame') return false;
      const x = (it.x || 0) + (it.w || 0) / 2 - f.x;
      const y = (it.y || 0) + (it.h || estimateH(it)) / 2 - f.y;
      return x >= 0 && y >= 0 && x <= f.w && y <= (f.height || f.h || 0);
    }).sort((a, b) => a.y - b.y || a.x - b.x);
    inside.forEach((it) => has.add(it));
    return [f, ...inside];
  });
}

async function send(to, items, part) {
  let what;
  try { what = part ? { text: part.mid.text, files: [] } : await forClaude(withFrames(items)); } catch (err) { console.error(err); toast('Those notes couldn\'t be prepared.'); return; }
  let r;
  try { r = await window.cn.invoke('x:claude:send', { to, ...what }); } catch (err) { console.error(err); r = { ok: false, error: 'Claude couldn\'t be opened.' }; }
  if (!r.ok) toast(r.error, 7000);
  else if (r.paste === 'text') toast(`Your text is copied. Press Ctrl+V in Claude to paste it.${r.lost ? ' Pictures aren\'t included.' : ''}`, 9000);
}

/** Menu entries. `part` is text selected inside the only item. */
export const claudeEntries = (items, part = null) => [
  ...(part ? [{ heading: 'Selected text', top: true }] : []),
  { label: 'Send to Claude', top: true, icon: 'message-circle', onClick: () => send('chat', items, part) },
  { label: 'Send to Claude Code', top: true, icon: 'square-terminal', onClick: () => send('code', items, part) },
];

const EMPTY = new Set(['arrow', 'divider', 'shape', 'soundpin', 'sticker']);

export function setup() {
  window.cn.on('x:claude:pasting', ({ files, long, copied }) => {
    const what = long && files === 1 ? 'Your notes are too long for the input, so they are copied as a file.' : files === 1 ? 'The file is copied.' : `${files} files are copied.`;
    toast(copied ? `${what} Press Ctrl+V in Claude to add ${files === 1 ? 'it' : 'them'}.` : 'The files couldn\'t be copied, so only the text goes along.', 12000);
  });
  registerItemActions((items) => (items.some((it) => !EMPTY.has(it.type) || itemText(it).trim()) ? claudeEntries(items, claudePart.of(items)) : []));
}

/** Set by features/ai.js, which remembers text selected in a block when its menu opens. */
export const claudePart = { of: () => null };
