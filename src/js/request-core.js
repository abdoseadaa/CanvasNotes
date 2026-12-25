// HTTP requests as data: addresses and their parameters, cURL in and out, and
// tidy JSON. No imports and no page code: the tests load it too
// (node tools/test-request.mjs).
//
// A request item: { type: 'request', title, method, url, headers, auth, bodyKind, body, fields }
//   headers, fields  rows of { k, v, off }. A header can hold `secret`, the id of a value
//                    kept encrypted outside the board (main/features/request.js), in place of v.
//   auth             { kind: 'none' | 'bearer' | 'basic', user, secret }
//   bodyKind         'none' | 'json' | 'form' | 'text'; body is the text, fields the form

export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
export const BODY_KINDS = ['none', 'json', 'form', 'text'];
export const newRequest = () => ({ title: '', method: 'GET', url: '', headers: [], auth: { kind: 'none' }, bodyKind: 'none', body: '', fields: [] });

const arr = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const str = (v) => (v == null ? '' : String(v));
const live = (rows) => arr(rows).filter((r) => !r.off && str(r.k).trim());

/** Headers whose value is a key or a token, so it shouldn't sit in the board as plain text. */
export const isSecretName = (name) => /^(proxy-)?authorization$|^cookie$|api[-_]?key|token|secret|password/i.test(str(name).trim());

// ---------- addresses ----------

const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|[\w-]+|[\w.-]+\.(localhost|local|test|lan|internal))(:\d+)?([/?#]|$)/i;

/** The address to send to, or '' when it isn't one. Without a scheme: http on this PC and network, https elsewhere. */
export function fullUrl(raw) {
  let s = str(raw).trim();
  if (!s) return '';
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(s)) s = `${LOCAL.test(s) ? 'http' : 'https'}://${s}`;
  try {
    const u = new URL(s);
    return /^https?:$/.test(u.protocol) && u.hostname ? u.href : '';
  } catch { return ''; }
}

const cut = (url) => {
  const m = /^([^?#]*)(\?[^#]*)?(#.*)?$/s.exec(str(url));
  return { base: m[1], query: m[2] ? m[2].slice(1) : '', hash: m[3] || '' };
};
const decode = (s) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; } };
const encode = (s) => encodeURIComponent(s).replace(/%(2C|3A|40|2F|24|7B|7D|5B|5D)/gi, (m) => decodeURIComponent(m));

/** The parameters in an address, each with the text it came from. */
export const getParams = (url) => cut(url).query.split('&').filter(Boolean).map((raw) => {
  const i = raw.indexOf('=');
  return { k: decode(i < 0 ? raw : raw.slice(0, i)), v: i < 0 ? '' : decode(raw.slice(i + 1)), raw };
});

/** The address with these parameters. A row that wasn't changed keeps the way it was written. */
export function setParams(url, rows) {
  const { base, hash } = cut(url);
  const q = rows.filter((r) => str(r.k) || str(r.v)).map((r) => {
    if (r.raw != null) { const [was] = getParams(`?${r.raw}`); if (was && was.k === r.k && was.v === r.v) return r.raw; }
    return `${encode(str(r.k))}=${encode(str(r.v))}`;
  }).join('&');
  return `${base}${q ? `?${q}` : ''}${hash}`;
}

export const formText = (rows) => {
  const p = new URLSearchParams();
  for (const r of live(rows)) p.append(str(r.k), str(r.v));
  return p.toString();
};

// ---------- what is sent ----------

const TYPES = { json: 'application/json', form: 'application/x-www-form-urlencoded', text: 'text/plain; charset=utf-8' };

/** What the main process needs: { method, url, headers: [{ k, v | secret }], auth, body }. */
export function sendable(it) {
  const headers = live(it.headers).map((r) => (r.secret ? { k: str(r.k).trim(), secret: r.secret } : { k: str(r.k).trim(), v: str(r.v) }));
  const kind = BODY_KINDS.includes(it.bodyKind) ? it.bodyKind : 'none';
  const body = kind === 'none' ? null : kind === 'form' ? formText(it.fields) : str(it.body);
  if (body && !headers.some((r) => /^content-type$/i.test(r.k))) headers.push({ k: 'Content-Type', v: TYPES[kind] });
  const auth = it.auth && it.auth.kind !== 'none' ? { kind: it.auth.kind, user: str(it.auth.user), secret: it.auth.secret || null } : null;
  return { method: METHODS.includes(it.method) ? it.method : 'GET', url: fullUrl(it.url), headers, auth, body: body || null };
}

/** The request as plain HTTP, for exports, search and AI. Secrets show as dots. */
export function requestHttp(it) {
  const s = sendable(it);
  const lines = [`${s.method} ${s.url || str(it.url).trim()}`.trim()];
  if (s.auth) lines.push(`Authorization: ${s.auth.kind === 'basic' ? 'Basic' : 'Bearer'} ••••••`);
  for (const r of s.headers) lines.push(`${r.k}: ${r.secret ? '••••••' : r.v}`);
  return `${lines.join('\n')}${s.body ? `\n\n${s.body}` : ''}`;
}
export const requestText = (it) => [str(it.title), it.url || it.body ? requestHttp(it) : ''].filter(Boolean).join('\n');

// ---------- cURL ----------

/** Splits a command into words the way bash does. Commands copied for Windows' cmd (^ before special characters) work too. */
export function shellWords(cmd) {
  let s = str(cmd).trim().replace(/^\$\s+/, '');
  if (/\^\r?\n|\^"/.test(s)) s = s.replace(/\^\r?\n\s*/g, ' ').replace(/\^([\s\S])/g, '$1');
  s = s.replace(/[\\`]\r?\n/g, ' ');
  const out = [];
  let word = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (/\s/.test(c)) { if (word !== null) out.push(word); word = null; continue; }
    if (word === null) { if (/[;|&]/.test(c)) break; word = ''; }
    if (c === "'") {
      const e = s.indexOf("'", i + 1);
      if (e < 0) return null;
      word += s.slice(i + 1, e);
      i = e;
    } else if (c === '$' && s[i + 1] === "'") {
      const ESC = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0', a: '\x07', e: '\x1b' };
      for (i += 2; i < s.length && s[i] !== "'"; i++) {
        if (s[i] !== '\\') { word += s[i]; continue; }
        const hex = /^(?:u([\da-f]{1,4})|x([\da-f]{1,2}))/i.exec(s.slice(i + 1, i + 6));
        if (hex) { word += String.fromCharCode(parseInt(hex[1] || hex[2], 16)); i += hex[0].length; } else { i++; word += ESC[s[i]] ?? s[i] ?? ''; }
      }
      if (i >= s.length) return null;
    } else if (c === '"') {
      for (i++; i < s.length && s[i] !== '"'; i++) {
        if (s[i] === '\\' && /["\\$`]/.test(s[i + 1] || '')) i++;
        word += s[i];
      }
      if (i >= s.length) return null;
    } else if (c === '\\') { word += s[++i] ?? ''; } else word += c;
  }
  if (word !== null) out.push(word);
  return out;
}

export const looksLikeCurl = (text) => /^\s*(\$\s+)?curl(\.exe)?\s+\S/i.test(str(text)) && str(text).length < 1e6;

const WITH_VALUE = new Set(['-A', '-b', '-c', '-C', '-d', '-D', '-e', '-E', '-F', '-H', '-K', '-m', '-o', '-r', '-T', '-u', '-U', '-w', '-x', '-X', '-y', '-Y', '-z',
  '--url', '--request', '--header', '--data', '--data-raw', '--data-ascii', '--data-binary', '--data-urlencode', '--json', '--user', '--user-agent', '--referer', '--cookie',
  '--form', '--form-string', '--output', '--max-time', '--connect-timeout', '--retry', '--retry-delay', '--proxy', '--proxy-user', '--cacert', '--cert', '--key', '--resolve',
  '--cookie-jar', '--write-out', '--upload-file', '--range', '--oauth2-bearer', '--max-redirs', '--config', '--dump-header', '--interface', '--ciphers', '--limit-rate']);

/**
 * A cURL command as a request: { req, warn }, or { error }. Tokens and passwords
 * come back as plain text: `secret: { v }`, for the caller to put away.
 */
export function parseCurl(cmd) {
  const words = shellWords(cmd);
  if (!words || !/^curl(\.exe)?$/i.test(words[0] || '')) return { error: 'That isn\'t a complete cURL command.' };
  const req = newRequest();
  const data = [];
  let method = '';
  let toQuery = false;
  let head = false;
  let json = false;
  let warn = '';
  const header = (k, v) => req.headers.push(isSecretName(k) ? { k, secret: { v } } : { k, v });
  for (let i = 1; i < words.length; i++) {
    let w = words[i];
    if (w[0] !== '-' || w === '-') { if (!req.url) req.url = w; continue; }
    let val = null;
    if (w.startsWith('--')) {
      const eq = w.indexOf('=');
      if (eq > 0) { val = w.slice(eq + 1); w = w.slice(0, eq); }
    } else if (w.length > 2) { // -XPOST, or several short ones together: -sSL
      const one = w.slice(0, 2);
      if (WITH_VALUE.has(one)) { val = w.slice(2); w = one; } else { words.splice(i + 1, 0, `-${w.slice(2)}`); w = one; }
    }
    if (WITH_VALUE.has(w) && val === null) val = words[++i] ?? '';
    switch (w) {
      case '--url': req.url = val; break;
      case '-X': case '--request': method = val.toUpperCase(); break;
      case '-I': case '--head': head = true; break;
      case '-G': case '--get': toQuery = true; break;
      case '-H': case '--header': {
        const m = /^([^:;]+)[:;]\s*([\s\S]*)$/.exec(val);
        if (!m) break;
        const bearer = /^authorization$/i.test(m[1].trim()) && /^bearer\s+(\S+)\s*$/i.exec(m[2]);
        if (bearer) req.auth = { kind: 'bearer', secret: { v: bearer[1] } }; else header(m[1].trim(), m[2].trim());
        break;
      }
      case '-d': case '--data': case '--data-ascii': case '--data-binary':
        if (val[0] === '@') warn = 'The file in this command isn\'t read, so put its text in the body.';
        data.push(val); break;
      case '--data-raw': data.push(val); break;
      case '--json': json = true; data.push(val); break;
      case '--data-urlencode': {
        const eq = val.indexOf('=');
        data.push(eq < 0 ? encodeURIComponent(val) : `${val.slice(0, eq)}${eq ? '=' : ''}${encodeURIComponent(val.slice(eq + 1))}`);
        break;
      }
      case '-u': case '--user': {
        const c = val.indexOf(':');
        req.auth = { kind: 'basic', user: c < 0 ? val : val.slice(0, c), ...(c < 0 ? {} : { secret: { v: val.slice(c + 1) } }) };
        break;
      }
      case '--oauth2-bearer': req.auth = { kind: 'bearer', secret: { v: val } }; break;
      case '-A': case '--user-agent': header('User-Agent', val); break;
      case '-e': case '--referer': header('Referer', val); break;
      case '-b': case '--cookie': if (val.includes('=')) header('Cookie', val); break;
      case '-F': case '--form': case '--form-string': case '-T': case '--upload-file': return { error: 'Requests that upload files aren\'t supported yet.' };
      default: break;
    }
  }
  if (!req.url) return { error: 'That cURL command has no address.' };
  if (!fullUrl(req.url)) return { error: 'That cURL command\'s address can\'t be used here.' };
  if (data.length && toQuery) {
    const { base, query, hash } = cut(req.url);
    req.url = `${base}?${[query, ...data].filter(Boolean).join('&')}${hash}`;
  } else if (data.length) readBody(req, data.join(json ? '' : '&'), json);
  method = method || (head ? 'HEAD' : data.length && !toQuery ? 'POST' : 'GET');
  if (!METHODS.includes(method)) return { error: `The method ${method.slice(0, 20)} isn't supported.` };
  req.method = method;
  return { req, warn };
}

function readBody(req, text, json) {
  const at = req.headers.findIndex((r) => /^content-type$/i.test(r.k));
  const type = at < 0 ? '' : str(req.headers[at].v).toLowerCase();
  const plain = (t) => type === t || type === `${t}; charset=utf-8` || type === `${t};charset=utf-8`;
  const drop = () => { if (at >= 0) req.headers.splice(at, 1); };
  const isJson = () => { if (!/^\s*[[{]/.test(text)) return false; try { JSON.parse(text); return true; } catch { return false; } };
  if (json || /\bjson\b/.test(type) || (!type && isJson())) {
    req.bodyKind = 'json';
    req.body = prettyJson(text) ?? text;
    if (!type || plain('application/json')) drop(); // sent anyway
  } else if ((!type || type.startsWith('application/x-www-form-urlencoded')) && /^[^=&\s{[]+=[^\n]*$/.test(text)) {
    req.bodyKind = 'form';
    req.fields = getParams(`?${text}`).map(({ k, v }) => ({ k, v }));
    drop();
  } else {
    req.bodyKind = 'text';
    req.body = text;
    if (!type) req.headers.push({ k: 'Content-Type', v: 'application/x-www-form-urlencoded' }); // what cURL sends
  }
}

const quote = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);

/** A bash command for a request from sendable(), with its secrets already filled in (secret -> v). */
export function toCurl(s) {
  const parts = [`curl${s.method === 'GET' && !s.body ? '' : s.method === 'HEAD' ? ' -I' : s.method === 'POST' && s.body ? '' : ` -X ${s.method}`} ${quote(s.url)}`];
  if (s.auth) parts.push(s.auth.kind === 'basic' ? `-u ${quote(`${s.auth.user}:${s.auth.v || ''}`)}` : `-H ${quote(`Authorization: Bearer ${s.auth.v || ''}`)}`);
  for (const r of s.headers) parts.push(`-H ${quote(r.v ? `${r.k}: ${r.v}` : `${r.k};`)}`);
  if (s.body) parts.push(`--data-raw ${quote(s.body)}`);
  return parts.join(' \\\n  ');
}

/** `GET https://…` typed on a line, as { method, url }, or null. */
export function requestLine(text) {
  const m = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\S+)$/.exec(str(text).trim());
  if (!m || !fullUrl(m[2]) || !/^https?:\/\/|^localhost\b|^[\w-]+:\d+|^[\w-]+(\.[\w-]+)+/i.test(m[2])) return null;
  return { method: m[1], url: m[2] };
}

// ---------- results ----------

/**
 * JSON with line breaks and indents, or null when it isn't valid JSON. It works
 * on the text itself, so long numbers, repeated keys and escapes stay as sent.
 */
export function prettyJson(text) {
  const s = str(text).replace(/^\uFEFF/, '');
  try { JSON.parse(s); } catch { return null; }
  const out = [];
  let depth = 0;
  const line = () => `\n${'  '.repeat(depth)}`;
  const re = /"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/g;
  let m;
  while ((m = re.exec(s))) {
    const t = m[0];
    if (t === '{' || t === '[') {
      const close = /^\s*([}\]])/.exec(s.slice(re.lastIndex, re.lastIndex + 200));
      if (close) { out.push(t + close[1]); re.lastIndex += close[0].length; } else { depth++; out.push(t, line()); }
    } else if (t === '}' || t === ']') { depth--; out.push(line(), t); } else if (t === ',') out.push(',', line());
    else if (t === ':') out.push(': ');
    else out.push(t);
  }
  return out.join('');
}

export const fmtSize = (n) => (n < 1000 ? `${n} B` : n < 1e6 ? `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)} KB` : `${(n / 1e6).toFixed(1)} MB`);
export const fmtMs = (n) => (n < 1000 ? `${Math.round(n)} ms` : `${(n / 1000).toFixed(n < 1e4 ? 2 : 1)} s`);

/** How to show a response: 'json' | 'image' | 'text' | 'binary' | 'empty', with a language for code colors. */
export function kindOf(type, bytes) {
  const t = str(type).toLowerCase().split(';')[0].trim();
  if (!bytes.length) return { kind: 'empty' };
  if (/^image\/(png|jpeg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon|svg\+xml)$/.test(t)) return { kind: 'image', type: t };
  if (/[/+]json$|^application\/(x-)?(ld|nd)?json/.test(t)) return { kind: 'json', lang: 'json' };
  // Anything else is text unless it holds bytes text never has.
  const head = bytes.subarray(0, 4000);
  if (head.some((b) => b === 0 || (b < 32 && ![9, 10, 12, 13, 27].includes(b)))) return { kind: 'binary' };
  const c = String.fromCharCode(...head.subarray(0, 60)).trimStart()[0];
  if ((!t || t === 'text/plain') && (c === '{' || c === '[')) return { kind: 'json', lang: 'json' };
  return { kind: 'text', lang: /html|xml/.test(t) ? 'xml' : /javascript/.test(t) ? 'javascript' : /css/.test(t) ? 'css' : /yaml/.test(t) ? 'yaml' : 'plain' };
}
