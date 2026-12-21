// Finds the article in a web page: title, author, date, lead image and the
// main text as blocks. Used by the web clipper (features/clipper.js).
//
// The page is parsed with DOMParser, which runs no scripts and loads nothing.
// Output html is built from scratch out of text and a few inline tags; none of
// the page's own markup is passed on. Text the page hides is skipped.

const JUNK = 'script, style, noscript, template, iframe, object, embed, svg, canvas, video, audio, form, button, input, select, textarea, dialog, '
  + 'nav, footer, aside, [hidden], [aria-hidden="true"], [role="navigation"], [role="complementary"], [role="banner"], [role="contentinfo"], '
  + '.reflist, ol.references, .mw-references-wrap, .mw-cite-backlink, [role="dialog"], [role="alert"], [role="search"], .mw-editsection, .reference, .navbox, .infobox, .sr-only, .visually-hidden, .screen-reader-text';
const UNLIKELY = /(^|[\s_-])(ads?|advert\w*|banner|breadcrumbs?|byline-share|comments?|cookies?|consent|disqus|footer|hatnote|menu|metadata|modal|nav\w*|newsletter|outbrain|paywall|popup|promo\w*|recirc\w*|recommend\w*|related|share\w*|sidebar|signup|social\w*|sponsor\w*|subscri\w*|taboola|tags?|toc|toolbar|widget)($|[\s_-])/i;
const BLOCKY = new Set(['ADDRESS', 'ARTICLE', 'BLOCKQUOTE', 'DD', 'DETAILS', 'DIV', 'DL', 'DT', 'FIGCAPTION', 'FIGURE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'HEADER', 'HR', 'LI', 'MAIN', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'UL', 'TBODY', 'THEAD', 'TR', 'TD', 'TH', 'CENTER']);
const MAX_BLOCKS = 8000;

const squash = (s) => String(s || '').replace(/[\s\u00a0]+/g, ' ').trim();
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function absolute(href, base) {
  if (!String(href || '').trim()) return null;
  try { const u = new URL(String(href).trim(), base); return /^https?:$/.test(u.protocol) && u.href.length < 2000 ? u.href : null; } catch { return null; }
}

// ---------- facts about the page ----------

/** Objects in the page's JSON-LD, flattened. */
function linkedData(doc) {
  const out = [];
  const take = (v, depth) => {
    if (!v || typeof v !== 'object' || depth > 4 || out.length > 200) return;
    if (Array.isArray(v)) { v.forEach((x) => take(x, depth + 1)); return; }
    out.push(v);
    if (v['@graph']) take(v['@graph'], depth + 1);
  };
  for (const s of [...doc.querySelectorAll('script[type="application/ld+json"]')].slice(0, 20)) {
    try { take(JSON.parse(s.textContent), 0); } catch { /* broken data is common */ }
  }
  return out;
}

const isoDay = (v) => {
  const s = String(v || '').trim();
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  if (m) return Number.isNaN(+new Date(`${m[1]}T00:00`)) ? null : m[1];
  const d = s.length > 5 ? new Date(s) : null;
  if (!d || Number.isNaN(+d) || d.getFullYear() < 1900) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function facts(doc, url) {
  const meta = (...names) => {
    for (const n of names) {
      const el = doc.querySelector(`meta[property="${n}"], meta[name="${n}"], meta[itemprop="${n}"]`);
      const v = el && squash(el.getAttribute('content'));
      if (v) return v;
    }
    return '';
  };
  const ld = linkedData(doc);
  const article = ld.find((o) => /Article|Posting|Report|Recipe|WebPage/i.test(String(o['@type'])) && (o.headline || o.author || o.datePublished)) || {};
  const people = (a) => (Array.isArray(a) ? a : [a]).map((p) => squash(typeof p === 'string' ? p : p && p.name)).filter((n) => n && !/^https?:/i.test(n)).slice(0, 4).join(', ');
  const og = meta('og:title', 'twitter:title');
  const h1 = doc.querySelector('article h1, main h1, h1');
  const by = doc.querySelector('[rel="author"], [itemprop="author"] [itemprop="name"], [itemprop="author"], .byline a, .author-name');
  const authorMeta = meta('author', 'article:author', 'parsely-author');
  const time = doc.querySelector('article time[datetime], [itemprop="datePublished"], time[pubdate], main time[datetime]');
  const link = doc.querySelector('link[rel="image_src"]');
  let title = og || squash(article.headline) || squash(h1 && h1.textContent) || squash(doc.title);
  // "Tide - Wikipedia" is just "Tide" when the page's heading says so.
  const top = squash(h1 && h1.textContent);
  if (top && title.startsWith(top) && /^\s*[-|–—·]\s/.test(title.slice(top.length))) title = top;
  return {
    title: title.slice(0, 300),
    author: (people(article.author) || (/^https?:/i.test(authorMeta) ? '' : authorMeta) || squash(by && by.textContent).replace(/^by\s+/i, '')).slice(0, 160),
    date: isoDay(article.datePublished) || isoDay(meta('article:published_time', 'datePublished', 'date', 'dc.date', 'parsely-pub-date'))
      || isoDay(time && (time.getAttribute('datetime') || time.getAttribute('content'))),
    site: meta('og:site_name', 'application-name').slice(0, 120),
    desc: meta('og:description', 'description', 'twitter:description').slice(0, 600),
    image: absolute(meta('og:image:secure_url', 'og:image', 'twitter:image') || (link && link.getAttribute('href')), url),
    icons: [...doc.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"]')].map((l) => absolute(l.getAttribute('href'), url)).filter(Boolean).slice(0, 3),
    paid: ld.some((o) => String(o.isAccessibleForFree).toLowerCase() === 'false') || /^(locked|metered)$/i.test(meta('article:content_tier')),
  };
}

// ---------- finding the main text ----------

function linkDensity(el) {
  const all = squash(el.textContent).length || 1;
  let links = 0;
  for (const a of el.querySelectorAll('a')) links += squash(a.textContent).length;
  return links / all;
}

const hiddenStyle = (el) => /display\s*:\s*none|visibility\s*:\s*hidden/i.test(el.getAttribute('style') || '');

function strip(doc) {
  // Inside the body only: some pages hide the whole body until their scripts run.
  doc.body.querySelectorAll(JUNK).forEach((el) => el.remove());
  doc.body.querySelectorAll('[style]').forEach((el) => { if (hiddenStyle(el)) el.remove(); });
  const total = squash(doc.body.textContent).length || 1;
  for (const el of [...doc.body.querySelectorAll('div, section, ul, ol, p, span, header, table')]) {
    if (!el.isConnected || !UNLIKELY.test(`${el.className && el.className.baseVal === undefined ? el.className : ''} ${el.id}`)) continue;
    // A wrapper with an unlucky name may still hold the article.
    if (squash(el.textContent).length > total * 0.4 || el.querySelector('article, main, h1')) continue;
    el.remove();
  }
}

/** The element that holds the article: paragraphs give points to what contains them. */
function mainElement(doc) {
  const score = new Map();
  const give = (el, n) => { if (el && el !== doc.documentElement) score.set(el, (score.get(el) || 0) + n); };
  const paras = [...doc.body.querySelectorAll('p, pre, blockquote, li, td, dd')];
  // Pages without <p>: count divs that hold text directly.
  for (const d of doc.body.querySelectorAll('div')) if ([...d.childNodes].some((n) => n.nodeType === 3 && squash(n.data).length > 60)) paras.push(d);
  for (const p of paras) {
    const t = squash(p.textContent);
    if (t.length < 25) continue;
    const minor = p.tagName === 'LI' || p.tagName === 'TD' ? 0.35 : 1;
    const n = (1 + Math.min(10, (t.match(/[,，、;]/g) || []).length) + Math.min(3, t.length / 100)) * minor * (1 - linkDensity(p));
    if (p.tagName === 'DIV') give(p, n);
    give(p.parentElement, n);
    if (p.parentElement) give(p.parentElement.parentElement, n / 2);
  }
  let best = null;
  let top = 0;
  for (const [el, n] of score) {
    const v = n * (1 - linkDensity(el));
    if (v > top) { top = v; best = el; }
  }
  if (!best) return doc.body;
  // Articles are often split over sibling sections: climb while that adds a lot of real text.
  const good = (el) => [...el.querySelectorAll('p, li, pre, blockquote')].filter((p) => squash(p.textContent).length > 40 && linkDensity(p) < 0.5).reduce((n, p) => n + squash(p.textContent).length, 0);
  let have = good(best);
  for (let up = best.parentElement, i = 0; up && up !== doc.documentElement && i < 6; up = up.parentElement, i++) {
    const n = good(up);
    if (n > have * 1.25 && linkDensity(up) < 0.4) { best = up; have = n; }
    if (up.tagName === 'ARTICLE' || up.tagName === 'MAIN') break;
  }
  return best;
}

// ---------- blocks ----------

/** Inline content as { html, text }, with bold, italic, code, links and line breaks only. */
function inline(node, base, pre = false) {
  let html = '';
  let text = '';
  const wrap = (tag, el, attrs = '') => {
    const r = inline(el, base, pre);
    if (r.text.trim()) html += `<${tag}${attrs}>${r.html}</${tag}>`; else html += r.html;
    text += r.text;
  };
  for (const n of node.childNodes) {
    if (n.nodeType === 3) {
      const s = pre ? n.data.replace(/\r\n?/g, '\n') : n.data.replace(/[\s\u00a0]+/g, ' ');
      html += esc(s).replace(/\n/g, '<br>');
      text += s;
      continue;
    }
    if (n.nodeType !== 1) continue;
    switch (n.tagName) {
      case 'BR': html += '<br>'; text += '\n'; break;
      case 'B': case 'STRONG': wrap('b', n); break;
      case 'I': case 'EM': case 'CITE': wrap('i', n); break;
      case 'CODE': case 'KBD': case 'SAMP': if (pre) wrap('span', n); else wrap('code', n); break;
      case 'A': {
        const href = absolute(n.getAttribute('href'), base);
        const own = href && !(n.getAttribute('href') || '').startsWith('#');
        if (own) wrap('a', n, ` href="${esc(href)}"`); else { const r = inline(n, base, pre); html += r.html; text += r.text; }
        break;
      }
      case 'IMG': break;
      default: { const r = inline(n, base, pre); html += r.html; text += r.text; }
    }
  }
  return { html, text };
}
const trimHtml = (s) => s.replace(/<\/?span>/g, '').replace(/^(\s|<br>)+|(\s|<br>)+$/g, '');

/** A data table as a grid of text, or null when it only lays things out. */
function gridOf(table) {
  if (table.querySelector('table')) return null;
  const rows = [...table.rows].slice(0, 200).map((r) => [...r.cells].slice(0, 20));
  const width = Math.max(0, ...rows.map((r) => r.length));
  if (rows.length < 2 || width < 2 || rows.filter((r) => r.length === width).length < rows.length * 0.6) return null;
  const grid = rows.map((r) => Array.from({ length: width }, (_, i) => squash(r[i] && r[i].textContent).slice(0, 500)));
  return grid.some((r) => r.some((v) => v.length > 300)) ? null : grid;
}

/** Old pages separate paragraphs with two <br> in a row. */
const isBreak = (n) => n && n.nodeType === 1 && n.tagName === 'BR';
function nextBreak(br) {
  let n = br.nextSibling;
  while (n && n.nodeType === 3 && !squash(n.data)) n = n.nextSibling;
  return isBreak(n);
}
const hasGaps = (el) => [...el.querySelectorAll('br')].some(nextBreak);

/** { blocks, cut }: `cut` when the page has more blocks than are kept. */
function toBlocks(root, base) {
  const out = [];
  let cut = false;
  const push = (style, r) => {
    if (out.length >= MAX_BLOCKS) { cut = true; return; }
    const html = trimHtml(r.html);
    const text = r.text.trim();
    if (text) out.push({ style, html, text });
  };
  const flow = (el, style) => {
    // Loose text and inline tags between blocks become a paragraph.
    let run = null;
    const end = () => { if (run) { push(style, inline(run, base)); run = null; } };
    for (const n of [...el.childNodes]) {
      const blocky = n.nodeType === 1 && (BLOCKY.has(n.tagName) || [...n.children].some((k) => BLOCKY.has(k.tagName)) || hasGaps(n));
      if (isBreak(n) && nextBreak(n)) end();
      else if (blocky) { end(); visit(n, style); } else if (n.nodeType === 3 || n.nodeType === 1) { if (!run) run = el.ownerDocument.createElement('span'); run.append(n.cloneNode(true)); }
    }
    end();
  };
  const visit = (el, style) => {
    switch (el.tagName) {
      case 'H1': case 'H2': case 'H3': push('h2', inline(el, base)); break;
      case 'H4': case 'H5': case 'H6': { const r = inline(el, base); push('p', { html: `<b>${r.html.replace(/<\/?b>/g, '')}</b>`, text: r.text }); break; }
      case 'LI': flow(el, 'bullet'); break;
      case 'BLOCKQUOTE': flow(el, 'quote'); break;
      case 'PRE': { const r = inline(el, base, true); push('p', { html: `<code>${trimHtml(r.html)}</code>`, text: r.text }); break; }
      case 'TABLE': { const grid = gridOf(el); if (grid) out.push({ grid, text: grid.map((r) => r.join('\t')).join('\n') }); else flow(el, style); break; }
      case 'FIGURE': case 'FIGCAPTION': case 'HR': break;
      default: flow(el, style);
    }
  };
  visit(root, 'p');
  return { blocks: out, cut };
}

// ---------- the whole page ----------

/**
 * extractArticle(html, url) ->
 *   { title, author, date: 'YYYY-MM-DD' | null, site, desc, image, icons, blocks, cut, chars, words, problem }
 * blocks: { style: 'p' | 'h2' | 'bullet' | 'quote', html, text } or { grid, text }.
 * problem: 'login' | 'script' | 'empty' when there is too little text to clip, else null;
 * `paid` is true when the page says it's for subscribers.
 */
export function extractArticle(html, url) {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  const b = doc.querySelector('base[href]');
  const base = (b && absolute(b.getAttribute('href'), url)) || url;
  const info = facts(doc, base);
  const scripts = doc.scripts.length;
  const needsJs = /(enable|requires?|activate|turn on|need)[^.]{0,40}javascript|javascript[^.]{0,40}(disabled|required|enabled)/i.test([...doc.querySelectorAll('noscript')].map((n) => n.textContent).join(' ') + squash(doc.body.textContent).slice(0, 2000));
  const hasPassword = !!doc.querySelector('input[type="password"]');
  strip(doc);
  const main = toBlocks(mainElement(doc), base);
  let { blocks } = main;

  // The title and byline are shown apart from the text.
  const same = (a, c) => squash(a).toLowerCase() === squash(c).toLowerCase();
  blocks = blocks.filter((x, i) => !(i < 4 && x.text && (same(x.text, info.title) || (info.author && same(x.text.replace(/^by\s+/i, ''), info.author)))));
  // Headings with nothing under them.
  blocks = blocks.filter((x, i) => !(x.style === 'h2' && (!blocks[i + 1] || blocks[i + 1].style === 'h2')));

  const chars = blocks.reduce((n, x) => n + x.text.length, 0);
  let problem = null;
  if (chars < 280) {
    if (hasPassword || /\/(login|signin|sign-in|sso|auth)\b/i.test(url)) problem = 'login';
    else if (needsJs || (scripts >= 2 && chars < 140) || (scripts && chars < 20)) problem = 'script';
    else if (chars < 80) problem = 'empty';
  }
  return { ...info, blocks, cut: main.cut, chars, words: countWords(blocks), problem };
}

export function countWords(blocks) {
  return blocks.reduce((n, x) => n + (x.text.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}'’-]*/gu) || []).length, 0);
}
