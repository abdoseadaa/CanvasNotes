// Turns what people paste (a page's address, a share link, or a site's own
// <iframe> embed code) into the address to show in an embed. No DOM changes.

import { parseVideo, hostOf } from './model.js';

/** An https address without a user name, or null. http is tried as https, since frames only load https. */
function httpsUrl(raw) {
  let s = String(raw || '').trim();
  if (!s || s.length > 4000 || /\s/.test(s)) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s) && /^[\w-]+(\.[\w-]+)+([/?#:]|$)/.test(s)) s = `https://${s}`;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol === 'http:') u.protocol = 'https:';
  if (u.protocol !== 'https:' || !u.hostname.includes('.')) return null;
  u.username = '';
  u.password = '';
  return u;
}

// Sites with a documented address for embedding. Each gets the URL and its
// path parts, and returns the embed address or null to use the page itself.
const SITES = [
  {
    name: 'Figma', host: /^(www\.)?figma\.com$/, // figma.com/developers/embed
    to: (u, p) => {
      const kind = { file: 'design', design: 'design', proto: 'proto', board: 'board', slides: 'slides', deck: 'deck' }[p[0]];
      if (!kind || !/^[A-Za-z0-9]{10,}$/.test(p[1] || '')) return null;
      const out = new URL(`https://embed.figma.com/${kind}/${p[1]}/${p[2] || ''}`);
      for (const k of ['node-id', 'starting-point-node-id', 'page-id', 'scaling']) if (u.searchParams.get(k)) out.searchParams.set(k, u.searchParams.get(k));
      out.searchParams.set('embed-host', 'canvasnotes');
      return out.href;
    },
  },
  {
    name: 'Google Docs', host: /^docs\.google\.com$/,
    to: (u, p) => {
      const [app, d, id] = p;
      if (d !== 'd' || !id) return null;
      if (id === 'e' && p[3]) {
        // "Publish to web" links
        if (app === 'document') return `https://docs.google.com/document/d/e/${p[3]}/pub?embedded=true`;
        if (app === 'spreadsheets') return `https://docs.google.com/spreadsheets/d/e/${p[3]}/pubhtml?widget=true&headers=false`;
        if (app === 'presentation') return `https://docs.google.com/presentation/d/e/${p[3]}/embed`;
        return null;
      }
      if (app === 'presentation') return `https://docs.google.com/presentation/d/${id}/embed`;
      if (app === 'document' || app === 'spreadsheets') return `https://docs.google.com/${app}/d/${id}/preview`;
      return null;
    },
  },
  {
    name: 'CodePen', host: /^(www\.)?codepen\.io$/,
    to: (_u, p) => (['pen', 'full', 'details', 'live'].includes(p[1]) && p[2] ? `https://codepen.io/${p[0]}/embed/${p[2]}?default-tab=result` : null),
  },
  {
    name: 'Spotify', host: /^open\.spotify\.com$/,
    to: (_u, p) => {
      const [kind, id] = /^intl-/.test(p[0] || '') ? p.slice(1) : p;
      return /^(track|album|playlist|artist|episode|show)$/.test(kind) && /^[A-Za-z0-9]+$/.test(id || '') ? `https://open.spotify.com/embed/${kind}/${id}` : null;
    },
  },
  {
    name: 'Loom', host: /^(www\.)?loom\.com$/,
    to: (_u, p) => (p[0] === 'share' && /^[a-f0-9]{16,}$/i.test(p[1] || '') ? `https://www.loom.com/embed/${p[1]}` : null),
  },
];
const isMaps = (u) => (/^(www\.|maps\.)?google\.[a-z.]{2,6}$/.test(u.hostname) && (u.hostname.startsWith('maps.') || u.pathname.startsWith('/maps')))
  || u.hostname === 'maps.app.goo.gl';
export const MAPS_HINT = 'For a map, choose Share, then "Embed a map" in Google Maps and paste that code.';

/** The address to load for an embed's `url`: { src, site } (site is '' for an ordinary page), or null. */
export function embedAddress(url) {
  const u = httpsUrl(url);
  if (!u) return null;
  const parts = u.pathname.split('/').filter(Boolean);
  for (const s of SITES) {
    if (!s.host.test(u.hostname)) continue;
    const src = s.to(u, parts);
    if (src) return { src, site: s.name };
  }
  return { src: u.href, site: '' };
}

/**
 * Reads what was pasted: { url } for an embed, { video } for a YouTube or Vimeo
 * link (those have their own player), or { error } to show.
 */
export function parseEmbed(input) {
  let s = String(input || '').trim();
  if (!s) return { error: 'Paste a link first.' };
  if (/<iframe\b/i.test(s)) {
    const f = new DOMParser().parseFromString(s, 'text/html').querySelector('iframe[src]'); // inert: nothing loads
    s = f ? f.getAttribute('src').trim().replace(/^\/\//, 'https://') : '';
    if (!s) return { error: 'That embed code has no address in it.' };
  }
  const v = parseVideo(s);
  if (v && (v.kind === 'youtube' || v.kind === 'vimeo')) return { video: v };
  const u = httpsUrl(s);
  if (!u) return { error: 'That isn\'t a link. Use a full address that starts with https://' };
  if (isMaps(u) && !u.pathname.startsWith('/maps/embed')) return { error: `This map link can't be shown in a card. ${MAPS_HINT}` };
  return { url: u.href };
}

export { hostOf };
