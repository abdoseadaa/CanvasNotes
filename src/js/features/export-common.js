// Helpers shared by the exporters (export.js builds Markdown, export-page.js
// renders PDF and PNG in a hidden window).

import { itemText } from '../model.js';

// ---------- rich text ----------

const ALLOWED = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'DEL', 'CODE', 'MARK', 'A', 'BR', 'P', 'DIV', 'SPAN', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'SUB', 'SUP']);

function parseHtml(html) {
  const doc = new DOMParser().parseFromString(`<body>${String(html || '')}</body>`, 'text/html');
  return doc.body;
}

/** Rich text html, reduced to an allowlist of tags and safe links, as DOM nodes. */
export function sanitizedNodes(html) {
  const src = parseHtml(html);
  const walk = (node, out) => {
    for (const n of node.childNodes) {
      if (n.nodeType === 3) { out.append(document.createTextNode(n.nodeValue)); continue; }
      if (n.nodeType !== 1) continue;
      if (!ALLOWED.has(n.tagName)) {
        if (!['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'TEMPLATE'].includes(n.tagName)) walk(n, out);
        continue;
      }
      const el = document.createElement(n.tagName.toLowerCase());
      if (n.tagName === 'A') {
        const href = n.getAttribute('href') || '';
        if (/^(https?:|mailto:)/i.test(href)) el.setAttribute('href', href);
      }
      walk(n, el);
      out.append(el);
    }
  };
  const frag = document.createDocumentFragment();
  walk(src, frag);
  return frag;
}

/** Rich text html as inline Markdown. */
export function htmlToMarkdown(html) {
  const src = parseHtml(html);
  const inline = (node) => {
    let s = '';
    for (const n of node.childNodes) {
      if (n.nodeType === 3) { s += n.nodeValue; continue; }
      if (n.nodeType !== 1) continue;
      const inner = inline(n);
      const wrap = (m) => (inner.trim() ? inner.replace(/^(\s*)([\s\S]*?)(\s*)$/, `$1${m}$2${m}$3`) : inner);
      switch (n.tagName) {
        case 'B': case 'STRONG': s += wrap('**'); break;
        case 'I': case 'EM': s += wrap('*'); break;
        case 'S': case 'STRIKE': case 'DEL': s += wrap('~~'); break;
        case 'CODE': s += inner ? `\`${inner}\`` : ''; break;
        case 'A': {
          const href = n.getAttribute('href') || '';
          s += /^(https?:|mailto:)/i.test(href) ? `[${inner || href}](${href.replace(/\)/g, '%29').replace(/ /g, '%20')})` : inner;
          break;
        }
        case 'BR': s += '\n'; break;
        case 'P': case 'DIV': case 'BLOCKQUOTE': case 'PRE': s += `${s && !s.endsWith('\n') ? '\n' : ''}${inner}\n`; break;
        case 'LI': s += `${s && !s.endsWith('\n') ? '\n' : ''}- ${inner}\n`; break;
        case 'SCRIPT': case 'STYLE': break;
        default: s += inner;
      }
    }
    return s;
  };
  return inline(src).replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '');
}

/** The text of a text-like item as Markdown (rich text keeps bold, links and so on). */
export function itemMarkdownText(it) {
  if (typeof it.html === 'string' && it.html.trim() && (it.type === 'text' || it.type === 'sticky')) {
    try { return htmlToMarkdown(it.html); } catch { /* fall back to plain text */ }
  }
  return itemText(it);
}

export function fmtDuration(s) {
  if (!Number.isFinite(+s) || +s <= 0) return '';
  const m = Math.floor(s / 60);
  const ss = Math.floor(s % 60);
  return `${m}:${String(ss).padStart(2, '0')}`;
}

export const youtubeThumb = (it) => (it.kind === 'youtube' && /^[\w-]{6,20}$/.test(it.vid || '') ? `https://i.ytimg.com/vi/${it.vid}/hqdefault.jpg` : null);
export const videoThumb = (it) => youtubeThumb(it) || (typeof it.thumb === 'string' && /^https:\/\/i\.vimeocdn\.com\//.test(it.thumb) ? it.thumb : null);
