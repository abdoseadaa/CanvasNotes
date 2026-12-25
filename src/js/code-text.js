// Code and math blocks as text: fenced Markdown for export, copying and AI,
// and back from fenced Markdown when it is pasted.

import { h } from './dom.js';
import { newItem } from './model.js';
import { requestHttp } from './request-core.js';
import { langId } from './code-langs.js';
import { shownLang } from './code-highlight.js';
import { mathML } from './math-render.js';

/** ```lang … ``` with a fence longer than any run of backticks inside. '' for an empty block. */
export function codeFence(it) {
  const text = String(it.text || '').replace(/\s+$/, '');
  if (!text) return '';
  const runs = text.match(/`{3,}/g) || [];
  const fence = '`'.repeat(Math.max(3, ...runs.map((r) => r.length + 1)));
  const name = String(it.name || '').replace(/["`\r\n]/g, '').trim();
  const lang = shownLang(it) || (name ? 'text' : '');
  return `${fence}${lang}${name ? ` title="${name}"` : ''}\n${text}\n${fence}`;
}

/** A request as a code block, for everywhere that shows one as text. */
export const requestAsCode = (it) => ({ id: `${it.id}-http`, type: 'code', lang: 'http', name: String(it.title || ''), text: it.url || it.body ? requestHttp(it) : '' });

/** $$ … $$ on its own lines. Blank lines would end the block in Markdown, so they go. */
export function mathFence(it) {
  const tex = String(it.tex || '').replace(/\n\s*\n/g, '\n').trim();
  return tex ? `$$\n${tex}\n$$` : '';
}

export const codeHtml = (it) => h('pre', {}, h('code', {}, it.text || ''));
/** MathML, which word processors paste as an equation. */
export const mathHtml = (it) => h('p', {}, mathML(it.tex) || mathFence(it));

// ---------- pasting ----------

const MARKS = [[/^#\s+/, 'h1'], [/^#{2,6}\s+/, 'h2'], [/^[-*+]\s+/, 'bullet'], [/^>\s?/, 'quote']];

function textItems(lines) {
  const out = [];
  let para = [];
  const flush = () => { if (para.length) out.push(newItem('text', { text: para.join('\n') })); para = []; };
  for (const line of lines) {
    if (!line.trim()) { flush(); continue; }
    const mark = MARKS.find(([re]) => re.test(line));
    if (!mark) { para.push(line); continue; }
    flush();
    out.push(newItem('text', { style: mark[1], text: line.replace(mark[0], '').trim() }));
  }
  flush();
  return out;
}

/** Text with closed ``` or $$ blocks as items, or null when it has none. */
export function itemsFromFenced(text) {
  const src = String(text || '').replace(/\r\n?/g, '\n');
  if (!/^ {0,3}(```|~~~|\$\$)/m.test(src)) return null;
  const lines = src.split('\n');
  const out = [];
  let plain = [];
  let found = false;
  const add = (it) => { out.push(...textItems(plain), it); plain = []; found = true; };
  for (let i = 0; i < lines.length; i++) {
    const code = /^( {0,3})(`{3,}|~{3,})\s*([^\s`]*)([^`]*)$/.exec(lines[i]);
    if (code) {
      const mark = code[2];
      const end = lines.findIndex((l, k) => k > i && l.trim().length >= mark.length && /^ {0,3}(`+|~+)\s*$/.test(l) && l.trim()[0] === mark[0]);
      if (end > 0) {
        const info = /^[\w+#.-]{1,30}$/.test(code[3]) ? code[3].toLowerCase() : '';
        const name = /\b(?:title|filename)="([^"]{1,120})"/.exec(`${code[3]} ${code[4]}`);
        const lang = info === 'text' && name ? '' : langId(info) || info;
        const strip = code[1].length ? new RegExp(`^ {0,${code[1].length}}`) : null;
        const body = lines.slice(i + 1, end).map((l) => (strip ? l.replace(strip, '') : l)).join('\n');
        add(newItem('code', { text: body, lang, name: name ? name[1] : '' }));
        i = end;
        continue;
      }
    }
    const one = /^\s*\$\$(.+)\$\$\s*$/.exec(lines[i]);
    if (one) { add(newItem('math', { tex: one[1].trim() })); continue; }
    if (/^\s*\$\$/.test(lines[i])) {
      const end = lines.findIndex((l, k) => k > i && /\$\$\s*$/.test(l));
      if (end > 0) {
        const tex = [lines[i].replace(/^\s*\$\$/, ''), ...lines.slice(i + 1, end), lines[end].replace(/\$\$\s*$/, '')].join('\n').trim();
        if (tex) { add(newItem('math', { tex })); i = end; continue; }
      }
    }
    plain.push(lines[i]);
  }
  if (!found) return null;
  out.push(...textItems(plain));
  return out;
}
