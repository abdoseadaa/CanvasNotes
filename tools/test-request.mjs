// Tests for the request block: addresses, cURL, JSON, and the sender against a server started here.
//   node tools/test-request.mjs
import { createRequire } from 'module';
import assert from 'assert/strict';
import http from 'http';
import zlib from 'zlib';
import * as R from '../src/js/request-core.js';

const { send } = createRequire(import.meta.url)('../main/request/send.js');

const seen = [];
const server = http.createServer((q, a) => {
  let body = '';
  q.setEncoding('utf8').on('data', (d) => { body += d; }).on('end', () => {
    seen.push({ method: q.method, url: q.url, headers: q.headers, body });
    const at = q.url.split('?')[0];
    if (at === '/gzip') { a.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' }); a.end(zlib.gzipSync('{"a":1}')); return; }
    if (at === '/br') { a.writeHead(200, { 'content-encoding': 'br' }); a.end(zlib.brotliCompressSync('hello')); return; }
    if (at === '/to') { a.writeHead(+new URL(q.url, 'http://x').searchParams.get('c'), { location: '/echo' }); a.end(); return; }
    if (at === '/away') { a.writeHead(307, { location: `http://127.0.0.1:${other.address().port}/echo` }); a.end(); return; }
    if (at === '/loop') { a.writeHead(302, { location: '/loop' }); a.end(); return; }
    if (at === '/hang') return;
    if (at === '/half') { a.writeHead(200); a.write('data: one\n'); return; }
    if (at === '/huge') { a.writeHead(200); const mb = Buffer.alloc(1 << 20, 97); let n = 0; const go = () => { while (n++ < 25) if (!a.write(mb)) { a.once('drain', go); return; } a.end(); }; go(); return; }
    if (at === '/none') { a.writeHead(204); a.end(); return; }
    a.writeHead(at === '/500' ? 500 : 200, { 'content-type': 'application/json', 'set-cookie': ['a=1', 'b=2'], 'x-name': Buffer.from('é').toString('latin1') });
    a.end(JSON.stringify({ method: q.method, url: q.url, body }));
  });
});
const other = http.createServer((q, a) => { seen.push({ other: true, headers: q.headers, method: q.method }); a.end('other'); });
await Promise.all([server, other].map((s) => new Promise((r) => { s.listen(0, '127.0.0.1', r); })));
const at = `http://127.0.0.1:${server.address().port}`;
const go = (path, o = {}, x) => send({ method: 'GET', url: at + path, headers: [], ...o }, x);
const last = () => seen[seen.length - 1];
const curl = (c) => { const r = R.parseCurl(c); assert.ok(!r.error, r.error); return r.req; };

const tests = {
  'addresses get the right scheme'() {
    for (const [a, b] of [['localhost:3000/x', 'http://localhost:3000/x'], ['api.example.com/v1', 'https://api.example.com/v1'], ['192.168.1.5', 'http://192.168.1.5/'],
      ['http://a.b', 'http://a.b/'], ['app.test', 'http://app.test/'], ['devbox:8080', 'http://devbox:8080/'], ['ftp://a.b', ''], ['javascript:alert(1)', ''], ['file:///c:/x', ''], ['', ''], ['a b', '']]) assert.equal(R.fullUrl(a), b, a);
  },
  'parameters keep the way they were written'() {
    const u = 'https://a.b/x?q=a+b&t=%7e&flag&e=#top';
    const p = R.getParams(u);
    assert.deepEqual(p.map((r) => [r.k, r.v]), [['q', 'a b'], ['t', '~'], ['flag', ''], ['e', '']]);
    assert.equal(R.setParams(u, p), u);
    p[0].v = 'c&d';
    assert.equal(R.setParams(u, p), 'https://a.b/x?q=c%26d&t=%7e&flag&e=#top');
    assert.equal(R.setParams(u, []), 'https://a.b/x#top');
    assert.equal(R.setParams('a.b', [{ k: 'ids', v: '1,2' }, { k: '', v: '' }]), 'a.b?ids=1,2');
    assert.equal(R.getParams('a?x=%E0%A4%A')[0].v, '%E0%A4%A');
  },
  'cURL from Chrome, for bash'() {
    const r = curl(`curl 'https://api.x.com/v1/items?a=1' \\\n  -H 'accept: */*' \\\n  -H 'authorization: Bearer abc.def' \\\n  -b 'sid=9; t=1' \\\n  -H 'content-type: application/json' \\\n  --data-raw $'{"n":"it\\'s","u":"\\u00e9"}' \\\n  --compressed`);
    assert.equal(r.method, 'POST');
    assert.equal(r.url, 'https://api.x.com/v1/items?a=1');
    assert.deepEqual(r.auth, { kind: 'bearer', secret: { v: 'abc.def' } });
    assert.deepEqual(r.headers, [{ k: 'accept', v: '*/*' }, { k: 'Cookie', secret: { v: 'sid=9; t=1' } }]);
    assert.equal(r.bodyKind, 'json');
    assert.deepEqual(JSON.parse(r.body), { n: "it's", u: 'é' });
  },
  'cURL from Chrome, for cmd'() {
    const r = curl('curl ^"https://a.b/x?p=1^&q=2^" ^\r\n  -H ^"accept: text/html^" ^\r\n  --data-raw ^"^{^\\^"a^\\^":1^}^"');
    assert.equal(r.url, 'https://a.b/x?p=1&q=2');
    assert.deepEqual(JSON.parse(r.body), { a: 1 });
  },
  'cURL options'() {
    assert.equal(curl('curl -sSLXDELETE https://a.b').method, 'DELETE');
    assert.deepEqual(curl('curl -u me:pa:ss a.b').auth, { kind: 'basic', user: 'me', secret: { v: 'pa:ss' } });
    assert.equal(curl('curl -G a.b/s -d q=1 --data-urlencode "t=a b"').url, 'a.b/s?q=1&t=a%20b');
    assert.equal(curl('curl -I a.b').method, 'HEAD');
    const f = curl('curl a.b -d x=1 -d "y=a%20b"');
    assert.deepEqual([f.method, f.bodyKind, f.fields], ['POST', 'form', [{ k: 'x', v: '1' }, { k: 'y', v: 'a b' }]]);
    assert.equal(curl("curl -o out.json -m 5 'a.b' | jq .").url, 'a.b');
    assert.deepEqual(curl('curl a.b -H "X-Api-Key: k1"').headers, [{ k: 'X-Api-Key', secret: { v: 'k1' } }]);
    assert.equal(curl('curl --request=PUT --url=a.b --json \'{"a":[]}\'').body, '{\n  "a": []\n}');
    assert.ok(R.parseCurl('curl -F f=@a.png a.b').error);
    assert.ok(R.parseCurl("curl 'a.b").error);
    assert.ok(R.parseCurl('curl -s').error);
    assert.ok(R.parseCurl('curl a.b -d @f.json').warn);
    assert.ok(R.parseCurl('curl -X PURGE a.b').error);
  },
  'a request survives going to cURL and back'() {
    const it = { ...R.newRequest(), method: 'PUT', url: "https://a.b/it's?x=1&y=2", headers: [{ k: 'X-A', v: 'q"\\$`' }, { k: 'Off', v: '1', off: true }], bodyKind: 'json', body: '{\n  "a": "it\'s"\n}' };
    const back = curl(R.toCurl(R.sendable(it)));
    assert.deepEqual([back.method, back.url, back.headers, back.body], ['PUT', "https://a.b/it's?x=1&y=2", [{ k: 'X-A', v: 'q"\\$`' }], it.body]);
    assert.equal(R.toCurl(R.sendable({ ...R.newRequest(), url: 'https://a.b/' })), 'curl https://a.b/');
  },
  'secrets never show in the text of a request'() {
    const it = { ...R.newRequest(), url: 'a.b', headers: [{ k: 'X-Key', secret: 'id-1' }], auth: { kind: 'bearer', secret: 'id-2' } };
    const t = R.requestText(it);
    assert.ok(!/id-\d/.test(t) && t.includes('X-Key: ••••••') && t.includes('Bearer ••••••'), t);
    assert.equal(R.requestText(R.newRequest()), '');
  },
  'JSON keeps long numbers, escapes and repeated keys'() {
    assert.equal(R.prettyJson('{"id":12345678901234567890,"id":1.0,"s":"a,b:{\\"\\u00e9","e":[ ],"o":{ },"l":[1,[2]]}'),
      '{\n  "id": 12345678901234567890,\n  "id": 1.0,\n  "s": "a,b:{\\"\\u00e9",\n  "e": [],\n  "o": {},\n  "l": [\n    1,\n    [\n      2\n    ]\n  ]\n}');
    assert.equal(R.prettyJson('{a:1}'), null);
    assert.equal(R.prettyJson('"x"'), '"x"');
    const big = JSON.stringify(Array.from({ length: 20000 }, (_, i) => ({ i, t: 'x'.repeat(20), n: null })));
    const t0 = performance.now();
    assert.deepEqual(JSON.parse(R.prettyJson(big)), JSON.parse(big));
    assert.ok(performance.now() - t0 < 1500);
  },
  'typed request lines'() {
    assert.deepEqual(R.requestLine('GET https://a.b/c'), { method: 'GET', url: 'https://a.b/c' });
    assert.ok(R.requestLine('POST localhost:3000/x'));
    for (const t of ['GET started', 'get https://a.b', 'DELETE it', 'GET https://a.b now', 'PUT down']) assert.equal(R.requestLine(t), null, t);
  },
  'kinds of response'() {
    const b = (s) => new TextEncoder().encode(s);
    assert.equal(R.kindOf('application/problem+json; charset=utf-8', b('{}')).kind, 'json');
    assert.equal(R.kindOf('', b(' [1]')).kind, 'json');
    assert.equal(R.kindOf('text/html', b('<p>')).lang, 'xml');
    assert.equal(R.kindOf('application/octet-stream', new Uint8Array([1, 0, 2])).kind, 'binary');
    assert.equal(R.kindOf('image/png', new Uint8Array([1])).kind, 'image');
    assert.equal(R.kindOf('image/png', new Uint8Array()).kind, 'empty');
  },
  async 'sends what was written'() {
    const r = await go('/echo?a=1', { method: 'POST', headers: [['X-Test', 'é→'], ['Content-Type', 'application/json'], ['Content-Length', '999']], body: '{"é":1}' });
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.body).body, '{"é":1}');
    assert.equal(last().headers['content-length'], '8');
    assert.equal(Buffer.from(last().headers['x-test'], 'latin1').toString('utf8'), 'é→');
    assert.equal(last().headers['user-agent'], 'CanvasNotes');
    assert.deepEqual(r.headers.filter(([k]) => k === 'set-cookie').map(([, v]) => v), ['a=1', 'b=2']);
    assert.ok(r.ms > 0 && r.size === r.body.length);
    assert.equal((await go('/500')).status, 500);
    assert.equal((await go('/none', { method: 'DELETE' })).status, 204);
    assert.equal((await go('/echo', { method: 'HEAD' })).size, 0);
    await go('/echo', { method: 'GET', body: 'x=1' });
    assert.equal(last().body, 'x=1');
  },
  async 'unpacks answers'() {
    assert.equal(String((await go('/gzip')).body), '{"a":1}');
    assert.equal(String((await go('/br')).body), 'hello');
  },
  async 'follows redirects as browsers do'() {
    let r = await go('/to?c=302', { method: 'POST', body: 'x', headers: [['Content-Type', 'text/plain']] });
    assert.deepEqual([r.hops, last().method, last().body, last().headers['content-type']], [1, 'GET', '', undefined]);
    r = await go('/to?c=307', { method: 'POST', body: 'x' });
    assert.deepEqual([last().method, last().body], ['POST', 'x']);
    assert.equal((await go('/to?c=302', { follow: false })).status, 302);
    assert.equal((await go('/loop')).code, 'redirects');
  },
  async 'tokens stay behind when a redirect goes to another site'() {
    await go('/away', { headers: [['Authorization', 'Bearer t'], ['X-Api-Key', 'k'], ['Cookie', 'c=1'], ['X-Ok', '1']] });
    const h = last().headers;
    assert.ok(last().other);
    assert.deepEqual([h.authorization, h['x-api-key'], h.cookie, h['x-ok']], [undefined, undefined, undefined, '1']);
  },
  async 'stops, and keeps what arrived'() {
    const a = new AbortController();
    setTimeout(() => a.abort(), 80);
    assert.equal((await go('/hang', {}, { signal: a.signal })).code, 'stopped');
    const b = new AbortController();
    setTimeout(() => b.abort(), 200);
    const r = await go('/half', {}, { signal: b.signal });
    assert.deepEqual([r.ok, r.stopped, String(r.body)], [true, true, 'data: one\n']);
  },
  async 'cuts very large answers'() {
    const r = await go('/huge');
    assert.deepEqual([r.cut, r.size], [true, 20 * 1024 * 1024]);
  },
  async 'says what went wrong'() {
    assert.equal((await send({ method: 'GET', url: 'http://127.0.0.1:1/', headers: [] })).code, 'refused');
    assert.equal((await send({ method: 'GET', url: 'file:///c:/x', headers: [] })).code, 'url');
    assert.equal((await send({ method: 'GET', url: at.replace('http', 'https'), headers: [] })).code, 'tls');
    assert.equal((await go('/echo', { headers: [['Bad Name', 'x']] })).code, 'header');
    assert.equal((await go('/echo', { headers: [['A', 'x\r\nB: y']] })).code, 'header');
    assert.equal((await go('/echo', { method: 'CONNECT' })).code, 'method');
  },
};

let bad = 0;
for (const [name, fn] of Object.entries(tests)) {
  try { await fn(); } catch (err) { bad++; console.error(`FAIL ${name}\n`, err); }
}
for (const s of [server, other]) { s.closeAllConnections(); s.close(); }
const n = Object.keys(tests).length;
console.log(bad ? `${bad} of ${n} failed` : `${n} tests passed`);
process.exitCode = bad ? 1 : 0;
