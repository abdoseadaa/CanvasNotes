'use strict';

// Link previews: fetches a web page, reads its Open Graph / Twitter tags and
// title, and saves the preview image into the media folder, so link cards
// work offline and the page's CSP never has to allow remote images.
//
//   window.cn.invoke('x:link:preview', url)
//     -> { url, title, desc, site, icon, file, iw, ih } or null

const { ipcMain, net, nativeImage } = require('electron');
const path = require('path');
const fsp = require('fs').promises;
const crypto = require('crypto');

const PAGE_LIMIT = 1.5 * 1024 * 1024;
const IMAGE_LIMIT = 8 * 1024 * 1024;
const ICON_LIMIT = 256 * 1024;
const PAGE_TIMEOUT = 9000;
const IMAGE_TIMEOUT = 9000;
const MAX_IMAGE_W = 1200;
// A desktop browser user agent, so sites send their normal page and tags.
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

const IMAGE_EXT = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
  'image/avif': 'avif', 'image/bmp': 'bmp', 'image/svg+xml': 'svg', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico',
};

const isHttp = (u) => { try { return /^https?:$/.test(new URL(u).protocol); } catch { return false; } };

/** Fetches a URL and reads at most `limit` bytes of it. */
async function fetchLimited(url, { limit, timeout, accept }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await net.fetch(url, {
      signal: ctrl.signal,
      redirect: 'follow',
      credentials: 'omit',
      headers: { 'User-Agent': UA, Accept: accept, 'Accept-Language': 'en-US,en;q=0.8' },
    });
    if (!res.ok || !res.body) return { failed: res.status || 0, url: res.url || url };
    const len = Number(res.headers.get('content-length') || 0);
    if (len && len > limit * 4) { ctrl.abort(); return null; }
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    let truncated = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
      if (total >= limit) { truncated = true; reader.cancel().catch(() => {}); break; }
    }
    return {
      url: res.url || url,
      type: (res.headers.get('content-type') || '').toLowerCase(),
      buf: Buffer.concat(chunks.map((c) => Buffer.from(c))).subarray(0, limit),
      truncated,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ---------- HTML parsing (just the <head> bits we need) ----------

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…',
  rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', copy: '©', reg: '®', trade: '™',
  middot: '·', bull: '•', eacute: 'é', egrave: 'è', aacute: 'á', agrave: 'à', ouml: 'ö', uuml: 'ü', auml: 'ä', szlig: 'ß',
};

function decodeEntities(s) {
  return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; } catch { return m; }
    }
    const v = ENTITIES[e.toLowerCase()];
    return v === undefined ? m : v;
  });
}

const clean = (s, max) => decodeEntities(s).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

function attrs(tag) {
  const out = {};
  const re = /([^\s=/"'<>]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m;
  const body = tag.replace(/^<\s*[a-z]+/i, '').replace(/\/?>$/, '');
  while ((m = re.exec(body))) out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  return out;
}

function decodeHtml(buf, type) {
  let charset = (/charset=["']?([\w-]+)/i.exec(type) || [])[1];
  if (!charset) {
    const head = buf.subarray(0, 4096).toString('latin1');
    charset = (/<meta[^>]+charset=["']?([\w-]+)/i.exec(head) || [])[1];
  }
  try { return new TextDecoder(charset || 'utf-8').decode(buf); } catch { return new TextDecoder('utf-8').decode(buf); }
}

function parseHead(html, pageUrl) {
  const end = html.search(/<\/head\s*>|<body[\s>]/i);
  const head = end > 0 ? html.slice(0, end) : html.slice(0, 300000);
  const meta = {};
  for (const tag of head.match(/<meta\b[^>]*>/gi) || []) {
    const a = attrs(tag);
    const key = (a.property || a.name || a.itemprop || '').toLowerCase();
    if (key && a.content != null && !(key in meta)) meta[key] = a.content;
  }
  let base = pageUrl;
  const baseTag = /<base\b[^>]*>/i.exec(head);
  if (baseTag) { const href = attrs(baseTag[0]).href; if (href) { try { base = new URL(href, pageUrl).href; } catch { /* keep page url */ } } }
  const abs = (u) => { if (!u) return null; try { const r = new URL(decodeEntities(u.trim()), base); return isHttp(r.href) ? r.href : null; } catch { return null; } };

  const icons = [];
  let imageSrc = null;
  for (const tag of head.match(/<link\b[^>]*>/gi) || []) {
    const a = attrs(tag);
    const rel = (a.rel || '').toLowerCase().split(/\s+/);
    if (rel.includes('image_src') && !imageSrc) imageSrc = a.href;
    if (!a.href || !(rel.includes('icon') || rel.includes('apple-touch-icon') || rel.includes('apple-touch-icon-precomposed'))) continue;
    const size = parseInt((a.sizes || '').split('x')[0], 10) || (rel.includes('apple-touch-icon') ? 180 : 16);
    const svg = /svg/.test(a.type || '') || /\.svg(\?|$)/i.test(a.href);
    // Prefer icons around 32-64px; huge ones are wasteful, tiny ones blurry.
    const score = svg ? 40 : size >= 32 && size <= 96 ? 100 - Math.abs(48 - size) : size > 96 ? 30 : size;
    icons.push({ href: abs(a.href), score });
  }
  icons.sort((x, y) => y.score - x.score);

  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head);
  const title = clean(meta['og:title'] || meta['twitter:title'] || (titleTag && titleTag[1]) || '', 300);
  const desc = clean(meta['og:description'] || meta['twitter:description'] || meta.description || '', 600);
  const site = clean(meta['og:site_name'] || meta['application-name'] || '', 120);
  const image = abs(meta['og:image:secure_url'] || meta['og:image'] || meta['og:image:url'] || meta['twitter:image'] || meta['twitter:image:src'] || imageSrc);
  return { title, desc, site, image, icons: icons.map((i) => i.href).filter(Boolean) };
}

// ---------- images ----------

/** `get` fetches like fetchLimited; the web clipper passes one that only reaches public addresses. */
async function saveImage(MEDIA, url, get = fetchLimited) {
  const r = await get(url, { limit: IMAGE_LIMIT, timeout: IMAGE_TIMEOUT, accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8' });
  if (!r || r.failed || r.truncated || r.buf.length < 64) return null;
  const type = r.type.split(';')[0].trim();
  let ext = IMAGE_EXT[type];
  if (!ext || ext === 'ico') return null;
  let buf = r.buf;
  let iw = 0;
  let ih = 0;
  if (ext === 'png' || ext === 'jpg') {
    let img = nativeImage.createFromBuffer(buf);
    if (!img.isEmpty()) {
      let { width, height } = img.getSize();
      if (width > MAX_IMAGE_W) {
        img = img.resize({ width: MAX_IMAGE_W, quality: 'good' });
        ({ width, height } = img.getSize());
        buf = ext === 'jpg' ? img.toJPEG(86) : img.toPNG();
      }
      iw = width;
      ih = height;
    }
  }
  const name = `${Date.now().toString(36)}-${crypto.randomBytes(5).toString('hex')}.${ext}`;
  await fsp.writeFile(path.join(MEDIA, name), buf);
  return { file: name, iw, ih };
}

/** Small favicon as a data: URL, so it is stored right in the board. */
async function fetchIcon(urls, get = fetchLimited) {
  for (const url of urls.slice(0, 3)) {
    const r = await get(url, { limit: ICON_LIMIT, timeout: 5000, accept: 'image/*' });
    if (!r || r.failed || r.truncated || r.buf.length < 32) continue;
    const type = r.type.split(';')[0].trim();
    if (!type.startsWith('image/') && !/\.ico(\?|$)/i.test(url)) continue;
    const img = type === 'image/png' || type === 'image/jpeg' ? nativeImage.createFromBuffer(r.buf) : null;
    if (img && !img.isEmpty()) {
      const { width } = img.getSize();
      const small = width > 64 ? img.resize({ width: 64, quality: 'best' }) : img;
      return `data:image/png;base64,${small.toPNG().toString('base64')}`;
    }
    if (r.buf.length > 48 * 1024) continue;
    const safeType = IMAGE_EXT[type] ? type : 'image/x-icon';
    return `data:${safeType};base64,${r.buf.toString('base64')}`;
  }
  return null;
}

async function preview(MEDIA, rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length > 4000 || !isHttp(rawUrl)) return null;
  const page = await fetchLimited(rawUrl, { limit: PAGE_LIMIT, timeout: PAGE_TIMEOUT, accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' });
  if (!page) return null; // offline or timed out: the card can try again later
  const finalUrl = isHttp(page.url) ? page.url : rawUrl;
  const u = new URL(finalUrl);
  const out = { url: rawUrl, finalUrl, title: '', desc: '', site: '', icon: null, file: null, iw: 0, ih: 0 };
  let fileName = '';
  try { fileName = decodeURIComponent(u.pathname.split('/').pop() || ''); } catch { fileName = u.pathname.split('/').pop() || ''; }

  if (page.failed) {
    // The site answered but won't show the page to us (404, bot checks...):
    // keep the card simple, with the site's icon.
    out.icon = await fetchIcon([`${u.origin}/favicon.ico`]).catch(() => null);
    return out;
  }

  if (/text\/html|application\/xhtml/.test(page.type) || !page.type) {
    const info = parseHead(decodeHtml(page.buf, page.type), finalUrl);
    Object.assign(out, { title: info.title, desc: info.desc, site: info.site });
    const [img, icon] = await Promise.all([
      info.image ? saveImage(MEDIA, info.image).catch(() => null) : null,
      fetchIcon([...info.icons, `${u.origin}/favicon.ico`]).catch(() => null),
    ]);
    if (img) Object.assign(out, img);
    out.icon = icon;
  } else if (page.type.startsWith('image/')) {
    out.title = fileName || u.hostname;
    const img = await saveImage(MEDIA, finalUrl).catch(() => null);
    if (img) Object.assign(out, img);
  } else {
    out.title = fileName || u.hostname;
    out.icon = await fetchIcon([`${u.origin}/favicon.ico`]).catch(() => null);
  }
  if (!out.title) out.title = u.hostname.replace(/^www\./, '');
  return out;
}

exports.register = (ctx) => {
  ipcMain.handle('x:link:preview', async (_e, url) => {
    try {
      return await preview(ctx.paths.MEDIA, url);
    } catch (err) {
      console.error('Link preview failed', err);
      return null;
    }
  });
};

// Shared with the web clipper.
exports.decodeHtml = decodeHtml;
exports.saveImage = saveImage;
exports.fetchIcon = fetchIcon;
// Exported for tests.
exports._parseHead = parseHead;
