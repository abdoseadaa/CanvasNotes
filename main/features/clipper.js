'use strict';

// Web clipper: fetches a page for the app to read (src/js/clip-extract.js finds
// the article in it) and saves its lead image and icon. Only public web
// addresses are fetched; see main/net-public.js.
//
//   x:clip:fetch (url)              -> { ok: true, url, html, truncated } | { ok: false, why, error }
//   x:clip:card ({ image, icons })  -> { file, iw, ih, icon }   (each may be missing)

const { ipcMain } = require('electron');
const { fetchPublic, NetError } = require('../net-public');
const { decodeHtml, saveImage, fetchIcon } = require('./linkpreview');

const PAGE_LIMIT = 4 * 1024 * 1024;
const ACCEPT = 'text/html,application/xhtml+xml;q=0.9,text/plain;q=0.8,*/*;q=0.5';

const isUrl = (u) => typeof u === 'string' && u.length > 0 && u.length <= 4000;
const no = (why, error) => ({ ok: false, why, error });

async function fetchPage(url) {
  if (!isUrl(url)) return no('scheme', 'That isn\'t a web address.');
  let r;
  try {
    r = await fetchPublic(url, { limit: PAGE_LIMIT, timeout: 20000, accept: ACCEPT });
  } catch (err) {
    if (err instanceof NetError) return no(err.code, err.message);
    console.error('clip fetch', err);
    return no('offline', 'That page couldn\'t be loaded.');
  }
  if (r.status === 401 || r.status === 407) return no('login', 'This page asks you to sign in, so it can\'t be clipped.');
  if (r.status === 402) return no('login', 'This page is for subscribers, so it can\'t be clipped.');
  if (r.status === 403 || r.status === 429 || r.status === 451) return no('refused', 'This site doesn\'t let apps read its pages.');
  if (r.status === 404 || r.status === 410) return no('missing', 'This page doesn\'t exist anymore.');
  if (r.status < 200 || r.status >= 300) return no('offline', `The site answered with an error (${r.status}).`);
  const type = r.type.split(';')[0].trim();
  if (type === 'application/pdf') return no('file', 'This link is a PDF. Save it and add it to the board as a PDF.');
  const text = decodeHtml(r.buf, r.type);
  if (type === 'text/plain') {
    const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    return { ok: true, url: r.url, html: `<main>${escaped.split(/\r?\n\s*\r?\n/).map((p) => `<p>${p}</p>`).join('')}</main>`, truncated: r.truncated };
  }
  if (type && !/^(text\/html|application\/xhtml\+xml)$/.test(type)) return no('file', 'This link is a file, not a page.');
  return { ok: true, url: r.url, html: text, truncated: r.truncated };
}

/** Fetches for linkpreview.js's image helpers, from public addresses only. */
async function getPublic(url, { limit, timeout, accept }) {
  try {
    const r = await fetchPublic(url, { limit, timeout, accept });
    return r.status >= 200 && r.status < 300 ? r : { failed: r.status };
  } catch { return null; }
}

exports.register = (ctx) => {
  ipcMain.handle('x:clip:fetch', (_e, url) => fetchPage(url));
  ipcMain.handle('x:clip:card', async (_e, req) => {
    const { image, icons } = req && typeof req === 'object' ? req : {};
    const [img, icon] = await Promise.all([
      isUrl(image) ? saveImage(ctx.paths.MEDIA, image, getPublic).catch(() => null) : null,
      fetchIcon((Array.isArray(icons) ? icons : []).filter(isUrl).slice(0, 3), getPublic).catch(() => null),
    ]);
    return { ...(img || {}), ...(icon ? { icon } : {}) };
  });
};
