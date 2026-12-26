// Export the open board as Markdown, PDF or a PNG image.
//
// Markdown is built here in Tidy order and written by main/features/export.js,
// which also copies images and voice notes into a "<name> files" folder.
// PDF and PNG are rendered by main in a hidden window (src/export.html).

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { api, registerCommand } from '../api.js';
import { openMenu, toast } from '../ui.js';
import { flush } from '../store.js';
import { itemText } from '../model.js';
import { itemMarkdownText, fmtDuration } from './export-common.js';
import { drawingFile } from '../draw-dom.js';
import { drawingName, elsOf } from '../draw-core.js';
import { cardsMarkdown } from '../cards.js';
import { tableReader, summaryTexts } from '../table-model.js';
import { dueNote } from '../due-core.js';
import { codeFence, mathFence, requestAsCode } from '../code-text.js';
import { chartSvg } from '../chart-draw.js';
import { buildModel, dataOf } from '../chart-data.js';
import { dbPrint } from '../db-print.js';
import { resolveList } from '../db-source.js';

// ---------- markdown ----------

export const FILES_TOKEN = '\u0000FILES\u0000';

const escLabel = (s) => String(s || '').replace(/([\\[\]])/g, '\\$1').replace(/\s+/g, ' ').trim();
const escUrl = (u) => String(u || '').replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');
const extOf = (f, dflt) => {
  const m = /\.([a-z0-9]{1,8})$/i.exec(String(f || ''));
  return m ? m[1].toLowerCase() : dflt;
};

/** Board -> { md, assets }. Asset links use FILES_TOKEN for the folder name; main fills it in. */
export function boardToMarkdown(board, { bare = false } = {}) { // bare: without the title
  const blocks = []; // { md, list }
  const assets = [];
  const n = { image: 0, drawing: 0, audio: 0, video: 0, chart: 0 };
  const asset = (kind, ext, data) => {
    n[kind] = (n[kind] || 0) + 1;
    const name = `${kind === 'audio' ? 'voice-note' : kind}-${n[kind]}.${ext}`;
    assets.push({ name, ...data });
    return `${FILES_TOKEN}/${name}`;
  };
  const push = (md, list = false) => { if (md && md.trim()) blocks.push({ md, list }); };
  const lines = (s) => String(s || '').replace(/\r\n?/g, '\n').split('\n');

  // The board title becomes the top heading, unless the board already starts with it.
  const title = String(board.title || 'Untitled').replace(/\s+/g, ' ').trim();
  const first = (board.items || []).find((it) => it && !(it.type === 'text' && !itemText(it).trim()));
  const startsWithTitle = first && first.type === 'text' && first.style === 'h1' && itemText(first).replace(/\s+/g, ' ').trim().toLowerCase() === title.toLowerCase();
  if (!startsWithTitle && !bare) push(`# ${title}`);

  for (const it of board.items || []) {
    if (!it || !it.type) continue;
    switch (it.type) {
      case 'text': {
        const t = itemMarkdownText(it) + dueNote(it);
        if (!t.trim()) break;
        const style = it.style || 'p';
        if (style === 'h1') push(`# ${t.replace(/\s*\n\s*/g, ' ').trim()}`);
        else if (style === 'h2') push(`## ${t.replace(/\s*\n\s*/g, ' ').trim()}`);
        else if (style === 'bullet') push(lines(t).filter((l) => l.trim()).map((l) => `- ${l}`).join('\n'), true);
        else if (style === 'quote') push(lines(t).map((l) => `> ${l}`).join('\n'));
        else push(lines(t).join('  \n'));
        break;
      }
      case 'sticky': {
        const t = itemMarkdownText(it) + dueNote(it);
        if (!t.trim()) break;
        push(['> [!NOTE]', ...lines(t).map((l) => (l ? `> ${l}` : '>'))].join('\n'));
        break;
      }
      case 'checklist': {
        const rows = (it.rows || []).filter((r) => r && String(r.text || '').trim());
        const out = [];
        if (String(it.title || '').trim()) out.push(`**${String(it.title).trim()}**`);
        rows.forEach((r) => out.push(`- [${r.done ? 'x' : ' '}] ${String(r.text).replace(/\s*\n\s*/g, ' ')}${dueNote(r)}`));
        if (out.length) push(out.join('\n'));
        break;
      }
      case 'image': {
        if (!it.file) break;
        const link = asset('image', extOf(it.file, 'png'), { media: it.file });
        push(`![${escLabel(it.caption || '')}](${link})`);
        break;
      }
      case 'sticker': {
        if (!it.file) break;
        const still = it.poster ? it.poster.file : it.file;
        const link = asset('sticker', extOf(still, 'webp'), { media: still });
        push(`![${escLabel(it.name || 'Sticker')}](${link})`);
        break;
      }
      case 'video': {
        if (it.kind === 'file' && it.file) {
          const link = asset('video', extOf(it.file, 'mp4'), { media: it.file });
          push(`[${escLabel(it.title || it.name || 'Video')}](${link})`);
        } else if (it.url) {
          push(`[${escLabel(it.title || it.url)}](${escUrl(it.url)})`);
        }
        break;
      }
      case 'soundpin':
      case 'audio': {
        if (!it.file) break;
        const link = asset('audio', extOf(it.file, 'webm'), { media: it.file });
        const d = fmtDuration(it.duration);
        push(`[${escLabel(it.type === 'soundpin' ? itemText(it) : it.name || 'Voice note')}${d ? ` (${d})` : ''}](${link})`);
        break;
      }
      case 'drawing': {
        if (!it.svg) break; // see withDrawings()
        const link = asset('drawing', 'svg', { svg: it.svg });
        push(`![${escLabel(it.title || 'Drawing')}](${link})`);
        break;
      }
      case 'drawref': {
        if (!it.svg) break;
        const link = asset('drawing', 'svg', { svg: it.svg });
        push(`![${escLabel(drawingName(it.snap))}](${link})`);
        break;
      }
      case 'chart': {
        const link = asset('chart', 'svg', { svg: chartSvg(it) });
        push(`![${escLabel(buildModel(it).title)}](${link})`);
        break;
      }
      case 'site': {
        if (it.poster && it.poster.file) push(`![${escLabel(it.title || 'Page')}](${asset('page', 'jpg', { media: it.poster.file })})`);
        if (it.file) push(`[${escLabel(it.title || 'Page')} (zip)](${asset('page', 'zip', { media: it.file })})`);
        break;
      }
      case 'embed':
        if (it.url) push(`[${escLabel(it.title || it.url)}](${escUrl(it.url)})`);
        break;
      case 'divider':
        push('---');
        break;
      case 'table': {
        const cols = it.cols || [];
        const read = tableReader(it);
        const esc = (s) => s.replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|').trim();
        const rows = (it.rows || []).map((r) => cols.map((c) => esc(read(r, c))));
        const sums = summaryTexts(it);
        if (sums && rows.length) rows.push(sums.map((s) => (s ? `**${esc(s)}**` : '')));
        if (!cols.length || !rows.length) break;
        const row = (cells) => `| ${cells.join(' | ')} |`;
        const head = it.header ? rows.shift() : cols.map(() => '');
        push([row(head), row(cols.map(() => '---')), ...rows.map(row)].join('\n'));
        break;
      }
      case 'db':
      case 'dblist': {
        const p = dbPrint(it);
        const esc = (s) => String(s).replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|').trim();
        const row = (cells) => `| ${cells.join(' | ')} |`;
        push(`**${escLabel(p.title)}**`);
        if (!p.rows.length) break;
        const cell = (r, i, j) => {
          const v = p.fields[j].kind === 'image' ? p.rows[i].v[p.fields[j].id] : null;
          return v && v.file ? `![${esc(escLabel(v.name))}](${asset('image', extOf(v.file, 'png'), { media: v.file })})` : esc(r[j]);
        };
        push([row(p.head.map(esc)), row(p.fields.map((f) => (f.kind === 'number' ? '---:' : '---'))), ...p.body.map((r, i) => row(r.map((_, j) => cell(r, i, j)))),
          ...(p.sums ? [row(p.sums.map((s) => (s ? `**${esc(s)}**` : '')))] : [])].join('\n'));
        for (const [i, r] of p.rows.entries()) if (r.note && String(r.note.text || '').trim()) push(`**${esc(p.body[i][0]) || 'Untitled'}**  \n${lines(r.note.text).join('  \n')}`);
        break;
      }
      case 'cards':
        push(cardsMarkdown(it));
        break;
      case 'code': push(codeFence(it)); break;
      case 'request': push(codeFence(requestAsCode(it))); break;
      case 'math': push(mathFence(it)); break;
      default: {
        // Item types added later still export their text.
        const t = itemText(it);
        if (t.trim()) push(lines(t).join('  \n'));
      }
    }
  }

  let md = '';
  blocks.forEach((b, i) => {
    if (i) md += b.list && blocks[i - 1].list ? '\n' : '\n\n';
    md += b.md;
  });
  return { md: `${md}\n`, assets };
}

// ---------- running exports ----------

let busy = false;

/** The drawing a linked card shows, or undefined. */
async function drawingBehind(it, board) {
  if (it.board === board.id) return board.items.find((x) => x.id === it.item && x.type === 'drawing');
  const r = await window.cn.invoke('x:draw:get', it.board, it.item).catch(() => null);
  return r ? r.item : undefined;
}

/** A copy of the board with every drawing as SVG, for Markdown. */
async function withDrawings(board) {
  const items = await Promise.all(board.items.map(async (it) => {
    if (it.type !== 'drawing' && it.type !== 'drawref') return it;
    const src = it.type === 'drawing' ? it : await drawingBehind(it, board);
    return src && elsOf(src).length ? { ...it, snap: src, svg: await drawingFile(src) } : it;
  }));
  return { ...board, items };
}

/** A copy of the board to draw. Live lists and their charts get their rows with it, as those are on other boards. */
export async function snapshot(board) {
  const copy = JSON.parse(JSON.stringify(board));
  for (const it of copy.items) {
    if (it.type === 'dblist') it.snap = await resolveList(it).catch(() => null);
    else if (it.type === 'chart' && !it.data) it.data = dataOf(it) || undefined;
    else if (it.type === 'drawref') it.snap = await drawingBehind(it, copy);
  }
  return copy;
}

/** The same for the page behind a web link. Anyone may see that, so nothing of other boards is on it. */
export async function copyForWeb(board) {
  const copy = JSON.parse(JSON.stringify(board));
  copy.items = copy.items.filter((it) => it && it.type !== 'dblist' && !(it.type === 'chart' && !it.data) && !(it.type === 'drawref' && it.board !== board.id));
  for (const it of copy.items) if (it.type === 'drawref') it.snap = await drawingBehind(it, copy);
  return copy;
}

const baseName = (p) => String(p || '').split(/[\\/]/).pop();

/** kind: 'markdown' | 'pdf' | 'png'. opts.testPath skips the Save dialog in test runs. */
export async function exportBoard(kind, opts = {}) {
  const board = api.board();
  if (!board) return null;
  if (busy) { toast('An export is already running.'); return null; }
  busy = true;
  try {
    await flush();
    const title = board.title || 'Untitled';
    let res = null;
    if (kind === 'markdown') {
      const { md, assets } = boardToMarkdown(await withDrawings(await snapshot(board)));
      res = await window.cn.invoke('x:export:markdown', { title, md, assets, testPath: opts.testPath });
    } else if (kind === 'pdf') {
      toast('Making the PDF…', 2000);
      res = await window.cn.invoke('x:export:pdf', { title, board: await snapshot(board), testPath: opts.testPath });
    } else if (kind === 'png') {
      toast('Making the image…', 2000);
      const theme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
      res = await window.cn.invoke('x:export:png', { title, board: await snapshot(board), theme, testPath: opts.testPath });
    }
    if (res && res.file) toast(`Exported ${baseName(res.file)}${board.locked ? '. The exported file isn\'t encrypted.' : ''}`);
    return res;
  } catch (err) {
    console.error(err);
    toast('The export didn\'t work. Try again.');
    return { error: String(err && err.message ? err.message : err) };
  } finally {
    busy = false;
  }
}

function exportMenu(at) {
  openMenu(at, [
    { heading: 'Export board' },
    { label: 'Markdown (.md)', icon: 'file-text', onClick: () => exportBoard('markdown') },
    { label: 'PDF', icon: 'file-down', onClick: () => exportBoard('pdf') },
    { label: 'PNG image of Space', icon: 'image', onClick: () => exportBoard('png') },
  ]);
}

export function setup() {
  registerCommand({ id: 'export.markdown', label: 'Export board as Markdown', icon: 'file-text', run: () => exportBoard('markdown') });
  registerCommand({ id: 'export.pdf', label: 'Export board as PDF', icon: 'file-down', run: () => exportBoard('pdf') });
  registerCommand({ id: 'export.png', label: 'Export board as PNG image', icon: 'image', run: () => exportBoard('png') });

  const tools = document.querySelector('#topbar-tools');
  if (tools) {
    tools.append(h('button', {
      class: 'ibtn', id: 'export-btn', title: 'Export', 'aria-label': 'Export board', 'aria-haspopup': 'menu',
      onclick: (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        exportMenu({ x: r.right - 220, y: r.bottom + 6, flipY: r.top });
      },
    }, icon('share', 16)));
  }
}
