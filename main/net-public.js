'use strict';

// Fetches pages from the public internet only.
//
// The web clipper and web embeds fetch addresses that come from pasted links
// and from pages themselves (redirects, images). Those must never reach this
// PC, the router or anything else on the local network. So every hop is looked
// up first, refused unless all its addresses are public, and then connected to
// exactly the address that was checked, which leaves no gap for a name that
// answers differently the second time.

const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');
const os = require('os');
const tls = require('tls');
const zlib = require('zlib');

const MAX_REDIRECTS = 6;
const MAX_HEADER = 64 * 1024;
// Says what this is. Some sites (Wikipedia, Medium) refuse a client that claims to be Chrome but isn't.
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) CanvasNotes';

/** code: 'scheme' | 'local' | 'offline' | 'timeout' | 'secure' | 'redirects' */
class NetError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const refuseLocal = () => new NetError('local', 'That address is on this PC or your local network.');

// ---------- which addresses are public ----------

const V4_BLOCKED = new net.BlockList();
for (const [a, p] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) V4_BLOCKED.addSubnet(a, p, 'ipv4');

const V6_PUBLIC = new net.BlockList();
V6_PUBLIC.addSubnet('2000::', 3, 'ipv6');
const V6_BLOCKED = new net.BlockList();
// Teredo, benchmarking, ORCHID, documentation and 6to4 (which wraps an IPv4 address).
for (const [a, p] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) V6_BLOCKED.addSubnet(a, p, 'ipv6');

/** The eight 16-bit groups of an IPv6 address. */
function v6Groups(ip) {
  let s = ip.split('%')[0];
  const dot = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s);
  if (dot) s = `${dot[1]}${((+dot[2] << 8) | +dot[3]).toString(16)}:${((+dot[4] << 8) | +dot[5]).toString(16)}`;
  const [a, b] = s.split('::');
  const head = a ? a.split(':') : [];
  const tail = b ? b.split(':') : [];
  const fill = b === undefined ? 0 : 8 - head.length - tail.length;
  return [...head, ...Array(Math.max(0, fill)).fill('0'), ...tail].map((g) => parseInt(g, 16) || 0);
}
const v4From = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

/** Networks this PC is part of: its own addresses, and neighbors that have public ones. */
function ownNetworks() {
  const list = new net.BlockList();
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) {
      const fam = a.family === 'IPv6' || a.family === 6 ? 'ipv6' : 'ipv4';
      const ip = a.address.split('%')[0];
      const bits = Number(String(a.cidr || '').split('/')[1]);
      try {
        list.addAddress(ip, fam);
        if (bits >= (fam === 'ipv4' ? 16 : 48)) list.addSubnet(ip, bits, fam);
      } catch { /* an address we can't parse */ }
    }
  }
  return list;
}

/** True only for addresses on the public internet. `own` can be passed in to reuse it. */
function isPublicAddress(ip, own = ownNetworks()) {
  const fam = net.isIP(String(ip).split('%')[0]);
  if (fam === 4) return !V4_BLOCKED.check(ip, 'ipv4') && !own.check(ip, 'ipv4');
  if (fam !== 6) return false;
  if (String(ip).includes('%')) return false; // link-local scope
  const g = v6Groups(ip);
  // An IPv4 address inside an IPv6 one (mapped, or NAT64) counts as that IPv4 address.
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isPublicAddress(v4From(g[6], g[7]), own);
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isPublicAddress(v4From(g[6], g[7]), own);
  return V6_PUBLIC.check(ip, 'ipv6') && !V6_BLOCKED.check(ip, 'ipv6') && !own.check(ip, 'ipv6');
}

/** Checks a URL and looks its host up. Resolves with { url, addresses } or throws a NetError. */
async function resolvePublic(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new NetError('scheme', 'That isn\'t a web address.'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new NetError('scheme', 'Only http and https links work.');
  u.username = '';
  u.password = '';
  u.hash = '';
  const host = u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host || /(^|\.)(localhost|local|internal|lan|home\.arpa)$/i.test(host)) throw refuseLocal();
  let addresses;
  if (net.isIP(host)) addresses = [{ address: host, family: net.isIP(host) }];
  else {
    if (!host.includes('.')) throw refuseLocal(); // a bare name is a computer on the network
    try { addresses = await dns.promises.lookup(host, { all: true }); } catch { throw new NetError('offline', 'That site couldn\'t be found.'); }
  }
  const own = ownNetworks();
  if (!addresses.length) throw new NetError('offline', 'That site couldn\'t be found.');
  if (!addresses.every((a) => isPublicAddress(a.address, own))) throw refuseLocal();
  return { url: u, addresses };
}

// ---------- requests ----------

let ca;
/** Node's certificates plus the ones Windows trusts, which some antivirus and office networks need. */
function trusted() {
  if (ca === undefined) {
    ca = null;
    try { if (tls.getCACertificates) ca = [...tls.getCACertificates('default'), ...tls.getCACertificates('system')]; } catch { ca = null; }
  }
  return ca;
}

const UNZIP = {
  gzip: () => zlib.createGunzip(), 'x-gzip': () => zlib.createGunzip(), deflate: () => zlib.createInflate(), br: () => zlib.createBrotliDecompress(),
};

function requestOnce({ url, addresses }, { limit, accept, headersOnly, deadline }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let req = null;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (req) req.destroy();
      if (err) reject(err); else resolve(val);
    };
    const timer = setTimeout(() => finish(new NetError('timeout', 'That site took too long to answer.')), Math.max(1, deadline - Date.now()));
    const failed = (err) => finish(err instanceof NetError ? err : /CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO/i.test(String(err && err.code))
      ? new NetError('secure', 'That site\'s security certificate isn\'t valid.')
      : new NetError('offline', 'That site couldn\'t be reached.'));
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const options = {
      method: 'GET', agent: false, maxHeaderSize: MAX_HEADER,
      // Connect to the checked addresses only.
      lookup: (_h, o, cb) => (o && o.all ? cb(null, addresses) : cb(null, addresses[0].address, addresses[0].family)),
      headers: { 'User-Agent': UA, Accept: accept || '*/*', 'Accept-Language': 'en-US,en;q=0.8', 'Accept-Encoding': 'gzip, deflate, br' },
    };
    if (url.protocol === 'https:') { if (trusted()) options.ca = trusted(); if (!net.isIP(host)) options.servername = host; }
    try { req = (url.protocol === 'https:' ? https : http).request(url, options); } catch (err) { failed(err); return; }
    req.on('error', failed);
    req.on('response', (res) => {
      const base = { status: res.statusCode, headers: res.headers, raw: res.rawHeaders, url: url.href };
      if (!isPublicAddress(res.socket && res.socket.remoteAddress)) { finish(refuseLocal()); return; }
      const redirect = [301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location;
      if (headersOnly || redirect) { finish(null, { ...base, buf: Buffer.alloc(0), redirect: redirect || null }); return; }
      const unzip = UNZIP[String(res.headers['content-encoding'] || '').trim().toLowerCase()];
      const body = unzip ? res.pipe(unzip()) : res;
      const chunks = [];
      let total = 0;
      const end = (truncated) => finish(null, { ...base, buf: Buffer.concat(chunks).subarray(0, limit), truncated });
      res.on('error', failed);
      res.on('aborted', () => (total ? end(true) : failed(new Error('aborted'))));
      if (unzip) body.on('error', failed);
      body.on('data', (d) => { chunks.push(d); total += d.length; if (total >= limit) end(true); });
      body.on('end', () => end(false));
    });
    req.end();
  });
}

/**
 * Fetches a public web address, following redirects and checking each one.
 * Resolves with { url, status, headers, raw, type, buf, truncated }: at most
 * `limit` bytes, unpacked. With headersOnly the body is not read.
 */
async function fetchPublic(raw, { limit = 1024 * 1024, timeout = 12000, accept, headersOnly = false } = {}) {
  const deadline = Date.now() + timeout;
  let next = raw;
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const r = await requestOnce(await resolvePublic(next), { limit, accept, headersOnly, deadline });
    if (!r.redirect) return { ...r, type: String(r.headers['content-type'] || '').toLowerCase() };
    try { next = new URL(r.redirect, r.url).href; } catch { throw new NetError('offline', 'That site sent an address that doesn\'t work.'); }
  }
  throw new NetError('redirects', 'That site redirects in circles.');
}

module.exports = { NetError, isPublicAddress, resolvePublic, fetchPublic };
