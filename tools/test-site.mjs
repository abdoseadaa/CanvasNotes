// Tests for imported pages: which files are picked, and the zip they are kept in.
//   node tools/test-site.mjs
import { createRequire } from 'module';
import assert from 'assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

const require = createRequire(import.meta.url);
const { pickSite, SiteError } = require('../main/site/pick.js');
const { writeZip, readZip, readEntry } = require('../main/site/zip.js');
const { createSources } = require('../main/site/sources.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-site-'));
let n = 0;
const make = (files) => {
  const dir = path.join(root, String(++n));
  for (const [name, text] of Object.entries(files)) { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); }
  return dir;
};
const names = async (p) => { const r = await pickSite(p); return [r.entry, ...r.files.map((f) => f.name).filter((x) => x !== r.entry).sort()]; };
const refuses = (p, re) => assert.rejects(pickSite(p), (e) => e instanceof SiteError && re.test(e.message));

const VITE = '<div id="root"></div><script type="module" src="/src/main.tsx"></script>';
const tests = {
  async 'plain site, without packages, hidden files and maps'() {
    assert.deepEqual(await names(make({ 'index.html': '<p>', 'a/b.css': 'x', 'a/b.css.map': 'x', '.env': 'KEY', '.git/config': 'x', 'node_modules/x/i.js': 'x', 'package.json': '{}' })), ['index.html', 'a/b.css', 'package.json']);
  },
  async 'a project uses its build'() {
    assert.deepEqual(await names(make({ 'package.json': '{}', 'index.html': VITE, 'src/main.tsx': 'x', 'dist/index.html': '<p>', 'dist/assets/i.js': 'x' })), ['index.html', 'assets/i.js']);
    assert.deepEqual(await names(make({ 'package.json': '{}', 'src/main.ts': 'x', 'dist/shop/browser/index.html': '<p>' })), ['index.html']);
    assert.deepEqual(await names(make({ 'package.json': '{}', 'public/index.html': '%PUBLIC_URL%', 'build/index.html': '<p>' })), ['index.html']);
  },
  async 'source that was never built is refused'() {
    await refuses(make({ 'package.json': '{}', 'index.html': VITE, 'src/main.tsx': 'x' }), /built first/);
    await refuses(path.join(make({ 'index.html': VITE }), 'index.html'), /Drop the project's folder/);
    await refuses(path.join(make({ 'a.jsx': 'x' }), 'a.jsx'), /React source/);
  },
  async 'a folder in a folder, and a page with another name'() {
    assert.deepEqual(await names(make({ 'site/deep/page 2.html': '<p>', 'site/deep/page 10.html': '<p>' })), ['page 2.html', 'page 10.html']);
    await refuses(make({ 'a.css': 'x' }), /no HTML page/);
  },
  async 'one file brings what it uses, and nothing private or outside'() {
    const dir = make({
      'p/index.html': '<link href="s.css"><script type="module" src="./m.js"></script><img src="../out.png"><a href="taxes.pdf"></a><script src="gone.js"></script>',
      'p/s.css': 'body{background:url("i/bg.png")}', 'p/i/bg.png': 'x', 'p/m.js': 'import("./lazy.js")', 'p/lazy.js': 'x', 'p/taxes.pdf': 'x', 'p/data.json': 'x', 'p/other.js': 'x', 'out.png': 'x',
    });
    const r = await pickSite(path.join(dir, 'p', 'index.html'));
    assert.deepEqual(r.files.map((f) => f.name).sort(), ['i/bg.png', 'index.html', 'lazy.js', 'm.js', 's.css']);
    assert.equal(r.missing, 2); // out.png and gone.js
  },
  async 'where a page came from stays on this PC'() {
    let disk = { 'old.site.zip': path.join(root, 'a'), 'bad.site.zip': 'relative/path', 'worse.site.zip': 7 };
    const s = createSources({ load: () => disk, save: (all) => { disk = all; } });
    assert.equal(await s.get('old.site.zip'), path.join(root, 'a'));
    assert.equal(await s.get('bad.site.zip'), null);
    assert.equal(await s.get('worse.site.zip'), null);
    assert.equal(await s.get('constructor'), null);
    for (let i = 0; i < 1001; i++) await s.remember(`n${i}`, path.join(root, `p${i}`));
    assert.equal(await s.get('old.site.zip'), null); // the oldest are forgotten
    assert.equal(await s.get('n1000'), path.join(root, 'p1000'));
    assert.equal(Object.keys(disk).length, 1000);
  },
  async 'other files are not pages'() {
    assert.equal(await pickSite(path.join(make({ 'a.txt': 'x' }), 'a.txt')), null);
  },
  async 'zip: written, read back, and no way out of it'() {
    const f = path.join(root, 'a.zip');
    const put = { 'index.html': 'café ☕', 'empty.txt': '', '../evil.js': 'x', 'a/ü.css': 'y'.repeat(70000) };
    await writeZip(f, Object.entries(put).map(([name, t]) => ({ name, read: async () => Buffer.from(t) })));
    const all = await readZip(f);
    for (const [name, t] of Object.entries(put)) assert.equal((await readEntry(f, all.get(name), 1e6)).toString(), t);
    assert.deepEqual(await names(f), ['index.html', 'a/ü.css', 'empty.txt']);
    await assert.rejects(readEntry(f, all.get('a/ü.css'), 100), /Too big/);
    fs.writeFileSync(path.join(root, 'bad.zip'), 'nope');
    await refuses(path.join(root, 'bad.zip'), /couldn't be opened/);
  },
};

let ok = 0;
for (const [name, fn] of Object.entries(tests)) {
  try { await fn(); ok++; } catch (err) { console.error(`FAILED: ${name}\n`, err); process.exitCode = 1; }
}
fs.rmSync(root, { recursive: true, force: true });
console.log(`${ok} of ${Object.keys(tests).length} tests passed`);
