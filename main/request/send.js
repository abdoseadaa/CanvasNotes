'use strict';

// Sends one HTTP request exactly as it was written and reads the answer.
//
// Unlike main/net-public.js this may reach this PC and the local network:
// testing a server on localhost is what the request block is for. That is safe
// only because a request goes out when someone presses Send, and never by
// itself. Don't call this for an address that came from a page or from AI.
//
//   send({ method, url, headers: [[k, v, secret]], body, follow, shared }, { signal }) -> result
//     secret: the value was hidden, so a redirect to another origin doesn't get it
//     shared: others can write on the board, so a public address can't redirect to this PC or its network
//     { ok: true, status, statusText, http, headers: [[k, v]], url, hops, ms, size, body: Buffer, cut, stopped }
//     { ok: false, code, error }

const http = require('http');
const https = require('https');
const net = require('net');
const zlib = require('zlib');
const { resolvePublic, NetError } = require('../net-public');

const MAX_BODY = 20 * 1024 * 1024;
const MAX_SENT = 10 * 1024 * 1024;
const MAX_HOPS = 10;
const IDLE = 120000; // some servers, such as AI models, think for a while

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const NAME = /^[!#$%&'*+.^_`|~\w-]{1,200}$/;
// Node writes these, or they would break the request.
const OWN = new Set(['content-length', 'transfer-encoding', 'connection', 'upgrade', 'expect', 'keep-alive', 'te', 'trailer']);

class RequestError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const isLoopback = (host) => {
  const h = String(host).replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || (net.isIP(h) === 4 && h.startsWith('127.'));
};

function explain(err, url) {
  const host = url.host;
  const c = String(err.code || '');
  if (err instanceof RequestError) return err;
  if (c === 'ECONNREFUSED') return new RequestError('refused', `Nothing is answering at ${host}. Check that the server is running.`);
  if (c === 'ENOTFOUND' || c === 'EAI_AGAIN') return new RequestError('dns', `${url.hostname} couldn't be found. Check the address and your connection.`);
  if (c === 'ETIMEDOUT' || c === 'EHOSTUNREACH' || c === 'ENETUNREACH') return new RequestError('timeout', `${host} couldn't be reached.`);
  if (c === 'ECONNRESET' || c === 'EPIPE') return new RequestError('reset', `${host} closed the connection without answering.`);
  if (/WRONG_VERSION_NUMBER|PACKET_LENGTH|EPROTO/.test(c)) return new RequestError('tls', `${host} doesn't seem to use https. Try http://`);
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME/.test(c)) return new RequestError('cert', `The certificate of ${host} isn't trusted (${c.toLowerCase().replace(/_/g, ' ')}).`);
  if (c.startsWith('HPE_')) return new RequestError('http', `${host} answered with something that isn't HTTP.`);
  return new RequestError('other', `The request failed: ${String(err.message || err).slice(0, 200)}`);
}

/** Header rows ready for Node, which takes Latin-1; other text goes out as UTF-8. */
function readHeaders(rows) {
  const out = [];
  for (const [k, v, secret] of rows) {
    const name = String(k).trim();
    if (!name) continue;
    if (!NAME.test(name)) throw new RequestError('header', `"${name.slice(0, 40)}" isn't a valid header name.`);
    if (OWN.has(name.toLowerCase())) continue;
    const val = String(v ?? '').trim();
    if (/[\0\r\n]/.test(val)) throw new RequestError('header', `The value of ${name} can't have line breaks.`);
    out.push([name, /[^\x00-\xff]/.test(val) ? Buffer.from(val, 'utf8').toString('latin1') : val, !!secret]);
  }
  return out;
}

function decoder(res) {
  const enc = String(res.headers['content-encoding'] || '').toLowerCase().trim();
  const lax = { finishFlush: zlib.constants.Z_SYNC_FLUSH };
  if (enc === 'gzip' || enc === 'x-gzip') return zlib.createGunzip(lax);
  if (enc === 'deflate') return zlib.createInflate(lax);
  if (enc === 'br') return zlib.createBrotliDecompress();
  if (enc === 'zstd' && zlib.createZstdDecompress) return zlib.createZstdDecompress();
  return null;
}

/** One request and its answer. body() reads the rest of it. */
function once(url, method, headers, body, signal) {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const has = (n) => headers.some(([k]) => k.toLowerCase() === n);
    const raw = [];
    if (!has('host')) raw.push('Host', url.host);
    for (const [k, v] of headers) raw.push(k, v);
    if (!has('user-agent')) raw.push('User-Agent', 'CanvasNotes');
    if (!has('accept')) raw.push('Accept', '*/*');
    if (!has('accept-encoding')) raw.push('Accept-Encoding', 'gzip, deflate, br');
    if (body) raw.push('Content-Length', String(body.length));
    else if (/^(POST|PUT|PATCH)$/.test(method)) raw.push('Content-Length', '0');
    raw.push('Connection', 'close');
    const req = lib.request(url, {
      method, headers: raw, agent: false, signal, maxHeaderSize: 256 * 1024, setDefaultHeaders: false,
      // Servers on this PC make their own certificates, and nothing leaves the PC on the way to them.
      ...(lib === https && isLoopback(url.hostname) ? { rejectUnauthorized: false } : {}),
    });
    req.setTimeout(IDLE, () => req.destroy(new RequestError('timeout', `${url.host} took too long to answer.`)));
    req.on('error', reject);
    req.on('response', resolve);
    req.end(body || undefined);
  });
}

function readAll(res, url, signal) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let size = 0;
    let over = false;
    const dec = decoder(res);
    const src = dec ? res.pipe(dec) : res;
    const all = (extra) => resolve({ body: Buffer.concat(parts), ...extra });
    src.on('data', (d) => {
      if (over) return;
      const room = MAX_BODY - size;
      parts.push(d.length > room ? d.subarray(0, room) : d);
      size += Math.min(d.length, room);
      if (d.length > room) { over = true; res.destroy(); all({ cut: true }); }
    });
    src.on('end', () => all({}));
    if (dec) dec.on('error', () => (over ? null : size ? all({ cut: true }) : reject(new RequestError('decode', `The answer from ${url.host} couldn't be unpacked.`))));
    // Stopped, or the server hung up in the middle: keep what arrived.
    res.on('error', () => { if (!over) all(signal && signal.aborted ? { stopped: true } : { cut: true }); });
  });
}

/** Is this address on this PC or its network? One that can't be looked up isn't. */
const isLocal = (url) => resolvePublic(url.href).then(() => false, (err) => err instanceof NetError && err.code === 'local');

async function send(spec, { signal } = {}) {
  let url;
  try { url = new URL(spec.url); } catch { return { ok: false, code: 'url', error: 'That address isn\'t valid.' }; }
  const start = performance.now();
  try {
    if (!/^https?:$/.test(url.protocol)) throw new RequestError('url', 'Only http and https addresses work.');
    let method = String(spec.method);
    if (!METHODS.has(method)) throw new RequestError('method', 'That method isn\'t supported.');
    let headers = readHeaders(spec.headers || []);
    // A name and password in the address work like Basic auth, as in cURL.
    if (url.username && !headers.some(([k]) => k.toLowerCase() === 'authorization')) {
      headers.push(['Authorization', `Basic ${Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString('base64')}`]);
    }
    url.username = '';
    url.password = '';
    let body = spec.body ? Buffer.from(String(spec.body), 'utf8') : null;
    if (body && body.length > MAX_SENT) throw new RequestError('big', 'The body is larger than 10 MB.');
    let hops = 0;
    for (;;) {
      const res = await once(url, method, headers, body, signal);
      const to = res.headers.location;
      if (spec.follow !== false && [301, 302, 303, 307, 308].includes(res.statusCode) && to) {
        res.destroy();
        if (++hops > MAX_HOPS) throw new RequestError('redirects', `${url.host} keeps redirecting.`);
        let next;
        try { next = new URL(to, url); } catch { throw new RequestError('redirects', 'The redirect goes to an address that isn\'t valid.'); }
        if (!/^https?:$/.test(next.protocol)) throw new RequestError('redirects', 'The redirect leaves the web.');
        if ((res.statusCode === 303 && method !== 'HEAD') || (res.statusCode < 303 && method === 'POST')) {
          method = 'GET';
          body = null;
          headers = headers.filter(([k]) => !/^content-/i.test(k));
        }
        // Another site gets none of the tokens. (See isSecretName in request-core.js.)
        if (next.origin !== url.origin) headers = headers.filter(([k, , secret]) => !secret && !/^(proxy-)?authorization$|^cookie$|^host$|api[-_]?key|token|secret|password/i.test(k));
        // What was asked for was a public address, and the answer may end up on a board others read.
        if (spec.shared && next.origin !== url.origin && await isLocal(next) && !(await isLocal(url))) throw new RequestError('redirects', `${url.host} redirects to ${next.host}, which is on this PC or your network. Send it there yourself if that's right.`);
        next.username = '';
        next.password = '';
        url = next;
        continue;
      }
      const got = await readAll(res, url, signal);
      const list = [];
      for (let i = 0; i < res.rawHeaders.length; i += 2) list.push([res.rawHeaders[i], Buffer.from(res.rawHeaders[i + 1], 'latin1').toString('utf8')]);
      return {
        ok: true, status: res.statusCode, statusText: res.statusMessage || '', http: res.httpVersion, headers: list,
        url: url.href, hops, ms: performance.now() - start, size: got.body.length, cut: false, stopped: false, ...got,
      };
    }
  } catch (err) {
    if (signal && signal.aborted) return { ok: false, code: 'stopped', error: 'Stopped.' };
    const e = explain(err, url);
    return { ok: false, code: e.code, error: e.message };
  }
}

module.exports = { send, MAX_BODY };
