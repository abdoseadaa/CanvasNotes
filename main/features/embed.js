'use strict';

// Web page embeds: says whether a page allows being shown in a frame, and
// keeps framed pages away from the app.
//
//   window.cn.invoke('x:embed:check', url)
//     -> { ok: true, title } | { ok: false, why: 'refused' | 'local' | 'missing' | 'offline' | ..., error }
//
//   window.cn.on('x:embed:blocked', ({ url, error }))   a frame's page refused after all
//   window.cn.on('x:embed:popup', (url))                 a framed page wants a new window (from main.js)
//
// The answer comes from the page's own headers (X-Frame-Options and
// frame-ancestors). They are only read, never changed or removed.

const { ipcMain, session } = require('electron');
const { fetchPublic, NetError } = require('../net-public');

/**
 * Do these response headers let an app page frame the site? `raw` is Node's
 * flat [name, value, ...] list, so repeated headers all count.
 */
function allowsFraming(raw) {
  const all = (name) => {
    const out = [];
    for (let i = 0; i + 1 < raw.length; i += 2) if (String(raw[i]).toLowerCase() === name) out.push(String(raw[i + 1]));
    return out;
  };
  // frame-ancestors, when present, replaces X-Frame-Options. Every policy must allow us.
  let listed = false;
  for (const policy of all('content-security-policy').flatMap((v) => v.split(','))) {
    const dir = policy.split(';').map((d) => d.trim().split(/\s+/)).find((d) => d[0].toLowerCase() === 'frame-ancestors');
    if (!dir) continue;
    listed = true;
    // The app's pages are app://canvasnotes. "*" and "https:" only stand for web pages, so only "app:" lets us in.
    if (!dir.slice(1).some((s) => /^app:(\/\/(canvasnotes|\*))?\/?$/i.test(s))) return false;
  }
  if (listed) return true;
  // DENY and SAMEORIGIN both rule us out; browsers ignore other values.
  return !all('x-frame-options').flatMap((v) => v.split(',')).some((v) => /^\s*(deny|sameorigin)\s*$/i.test(v));
}

const REFUSED = 'This site doesn\'t allow being shown inside other apps.';

async function check(url) {
  if (typeof url !== 'string' || url.length > 4000 || !/^https:\/\//i.test(url)) return { ok: false, why: 'scheme', error: 'Only https pages can be shown on a board.' };
  try {
    const r = await fetchPublic(url, { headersOnly: true, timeout: 9000, accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' });
    if (!r.url.startsWith('https://')) return { ok: false, why: 'scheme', error: 'This page isn\'t secure (https), so it can\'t be shown here.' };
    // A site that turns our check away (403, 429, 503) often shows the page fine in a real frame, so let the
    // frame try. If it's refused there too, x:embed:blocked says so.
    if ([403, 429, 503].includes(r.status)) return { ok: true };
    if (!allowsFraming(r.raw)) return { ok: false, why: 'refused', error: REFUSED };
    if (r.status === 404 || r.status === 410) return { ok: false, why: 'missing', error: 'This page doesn\'t exist anymore.' };
    if (/attachment/i.test(String(r.headers['content-disposition'] || ''))) return { ok: false, why: 'file', error: 'This link is a file to download, not a page.' };
    return { ok: true };
  } catch (err) {
    if (err instanceof NetError) return { ok: false, why: err.code, error: err.message };
    console.error('embed check', err);
    return { ok: false, why: 'offline', error: 'That site couldn\'t be reached.' };
  }
}

exports.register = (ctx) => {
  ipcMain.handle('x:embed:check', (_e, url) => check(url));

  // Pages in frames can't open the app's own pages or media, wherever they are nested.
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['app://*/*'] }, (d, cb) => {
    const top = d.frame && d.frame.top;
    const from = d.frame && d.frame !== top ? 'frame' : 'page';
    cb({ cancel: from === 'frame' });
  });

  // Frames only ever go to web pages: no app:, file: or links that start other programs.
  ctx.onWindowCreated.push((win) => {
    win.webContents.on('will-frame-navigate', (e) => {
      if (e.isMainFrame) return;
      const at = (e.frame && e.frame.url) || '';
      const site = /^site:\/\/[a-z0-9-]+\//.exec(e.url);
      if (site) {
        // An imported page (site.js): only the app opens one, and it stays within its own files.
        const from = (e.initiator && e.initiator.url) || '';
        if (!from.startsWith('app://canvasnotes/') && !from.startsWith(site[0])) e.preventDefault();
      } else if (/^site:/.test(at) && /^https?:/i.test(e.url)) {
        // Its links to the web go to the browser, not into the card.
        e.preventDefault();
        ctx.send('x:embed:popup', e.url);
      } else if (!/^(https?:|about:(blank|srcdoc)$)/i.test(e.url)) e.preventDefault();
    });
    win.webContents.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => {
      if (!isMainFrame && code === -27) ctx.send('x:embed:blocked', { url, error: REFUSED }); // ERR_BLOCKED_BY_RESPONSE
    });
  });
};

// Exported for tests.
exports._allowsFraming = allowsFraming;
exports._check = check;
