// Helpers shared by the exporters (export.js builds Markdown, export-page.js
// renders PDF and PNG in a hidden window).

import { itemText, strokePath, PEN_COLORS } from '../model.js';

/** Pen colors as printed: exports always use the light palette. */
export const PEN_HEX = { ink: '#1f1f1e', red: '#e03e3e', blue: '#2f6fde', green: '#2f9e44', orange: '#e8890c' };

/** A drawing as a standalone SVG document. */
export function drawingSvg(it, colors = PEN_HEX) {
  const vw = Math.max(1, +it.vw || 640);
  const vh = Math.max(1, +it.vh || 280);
  const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
  const paths = (Array.isArray(it.strokes) ? it.strokes : []).map((st) => {
    if (!st || !Array.isArray(st.pts) || !st.pts.length) return '';
    const pts = st.pts.filter((p) => Array.isArray(p) && Number.isFinite(+p[0]) && Number.isFinite(+p[1])).map((p) => [+p[0], +p[1]]);
    if (!pts.length) return '';
    const col = colors[PEN_COLORS.includes(st.color) ? st.color : 'ink'];
    const size = Math.max(0.5, Math.min(64, +st.size || 4));
    return `<path d="${esc(strokePath(pts))}" fill="none" stroke="${col}" stroke-width="${size}" stroke-linecap="round" stroke-linejoin="round"/>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vw} ${vh}" width="${Math.round(+it.w || vw)}" height="${Math.round(((+it.w || vw) * vh) / vw)}">${paths}</svg>`;
}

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
