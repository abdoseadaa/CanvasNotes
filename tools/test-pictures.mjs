// Tests for generated images: the drawing cleaner, and what is asked of OpenAI and what it costs.
//   node tools/test-pictures.mjs
import { createRequire } from 'module';
import assert from 'assert/strict';

const require = createRequire(import.meta.url);
const { safeSvg } = require('../main/svg-safe.js');
const P = require('../main/ai-pictures.js');
const { tasks } = require('../main/ai-tasks/draw.js');

const SIZE = { w: 1024, h: 1024 };
const clean = (inner, root = 'viewBox="0 0 100 100"') => { const r = safeSvg(`<svg xmlns="http://www.w3.org/2000/svg" ${root}>${inner}</svg>`, SIZE); return r && r.svg; };
const RECT = '<rect width="9" height="9"/>';
const png = 'A'.repeat(200);

const tests = {
  'keeps shapes, gradients and masks'() {
    const inner = '<defs><linearGradient id="a"><stop offset="0" stop-color="#fff"/></linearGradient></defs><g fill="url(#a)" transform="rotate(4 5 5)"><path d="M0 0L9 9Z"/></g>';
    assert.equal(clean(inner), `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 100 100">${inner}</svg>`);
  },
  'drops scripts, handlers and what is inside them'() {
    const s = clean(`<script>alert(1)</script><SCRIPT>x</SCRIPT><foreignObject><div onclick="x"><p>hi</p></div></foreignObject><style>@import "x"</style><rect onload="x" width="9" height="9"/><a href="https://x.com">${RECT}</a><set attributeName="x"/>`);
    assert.equal(s.replace(/^<svg[^>]*>/, ''), `${RECT}</svg>`);
  },
  'nothing loads from outside'() {
    const s = clean('<image href="https://x.com/a.png"/><use href="https://x.com/#a"/><rect fill="url(https://x.com/a)" style="background:url(//x.com)" width="9"/><rect style="fill:u\\72l(x)"/><rect style="fill:&#117;rl(x)"/><rect xlink:href="data:text/html,x" fill="url(#a)"/>');
    assert.ok(!/x\.com|data:|image|\\|&#117/.test(s), s);
    assert.ok(s.includes('fill="url(#a)"'));
  },
  'copies can\'t multiply'() {
    const s = clean(`<defs><g id="a">${RECT}</g><g id="b"><use href="#a"/><use href="#a"/></g></defs><use href="#b"/><g id="c"><use href="#c"/></g>`);
    assert.equal(s.match(/<use/g).length, 1);
    assert.equal(clean('<rect/>'.repeat(5000)), null);
  },
  'mends what is left open and escapes text'() {
    assert.match(clean('<g><text x="1">Tom & Jerry &lt;3</text><g><path d="M0 0"/>'), /<text x="1">Tom &amp; Jerry &lt;3<\/text><g><path d="M0 0"\/><\/g><\/g><\/svg>$/);
    assert.equal(safeSvg('no drawing', SIZE), null);
    assert.equal(clean('<defs></defs>'), null);
    assert.equal(safeSvg('<!DOCTYPE svg [<!ENTITY x "y">]><svg viewBox="0 0 10 10"><text>&x;</text></svg>', SIZE).svg.includes('&amp;x;'), true);
  },
  'size follows the view box'() {
    const a = safeSvg(`<svg viewBox="0 0 300 200">${RECT}</svg>`, SIZE);
    assert.deepEqual([a.w, a.h], [1024, 683]);
    const b = safeSvg(`<svg viewBox="oops">${RECT}</svg>`, SIZE);
    assert.deepEqual([b.w, b.h], [1024, 1024]);
    const c = safeSvg(`<svg width="40px" height="80px">${RECT}</svg>`, SIZE);
    assert.deepEqual([c.w, c.h], [512, 1024]);
  },
  'the drawing task'() {
    const t = tasks.draw;
    assert.match(t.system({ kind: 'sticker', shape: 'tall', style: 'cute' }), /viewBox='0 0 1024 1536'[\s\S]*sticker[\s\S]*kawaii/);
    assert.match(t.system({ change: true }), /<drawing>/);
    assert.ok(!/undefined|\[object/.test(t.system({ style: 'constructor', shape: 'toString', take: 99 })));
    assert.equal(t.clean({ name: ' A  cat ', svg: `<svg viewBox="0 0 9 9">${RECT}</svg>` }, {}).name, 'A cat');
    assert.throws(() => t.clean({ svg: 'sorry' }, {}), /didn't return a drawing/);
    assert.throws(() => t.clean({ svg: `<svg viewBox="0 0 9 9">${RECT}<circle cx=` }, {}), /didn't get finished/);
    assert.equal(t.clean({ name: 'x', svg: `<svg viewBox='0 0 9 9'><rect width='9' height='9'/></svg>\n` }, {}).svg.includes(RECT), true);
  },
  'requests to OpenAI'() {
    const a = P.pictureRequest({ prompt: ' a fox ', kind: 'sticker', style: 'cute', shape: 'wide', quality: 'high', count: 9 }, 'm');
    assert.equal(a.path, 'images/generations');
    assert.deepEqual([a.body.n, a.body.size, a.body.quality, a.body.background, a.body.output_format], [4, '1536x1024', 'high', 'transparent', 'webp']);
    assert.match(a.body.prompt, /^a fox\n\nStyle: cute/);
    const b = P.pictureRequest({ prompt: 'blue', source: { mediaType: 'image/webp', data: png }, quality: 'nope', style: '__proto__' }, 'm');
    assert.equal(b.path, 'images/edits');
    assert.deepEqual([b.body.images[0].image_url.slice(0, 26), b.body.quality, b.body.n], ['data:image/webp;base64,AAA', 'medium', 1]);
    assert.throws(() => P.pictureRequest({ prompt: ' ' }, 'm'), /Describe/);
    assert.throws(() => P.pictureRequest({ prompt: 'x', source: { mediaType: 'image/svg+xml', data: png } }, 'm'), /can't be changed/);
    assert.throws(() => P.pictureRequest({ prompt: 'x', source: { mediaType: 'image/png', data: 'https://x' } }, 'm'), /can't be changed/);
  },
  'costs'() {
    const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);
    near(P.estimate('gpt-image-2.6-flare', { quality: 'medium', shape: 'square' }), 0.04347);
    near(P.estimate('gpt-image-2.5-flare', { quality: 'low', shape: 'tall' }), 0.00474);
    near(P.estimate('gpt-image-9', { quality: 'high', shape: 'wide' }), 0.04116);
    near(P.costOf({ input_tokens: 1100, input_tokens_details: { text_tokens: 100, image_tokens: 1000 }, output_tokens: 1000 }), 0.0005 + 0.008 + 0.03);
    near(P.costOf({ input_tokens: 100, output_tokens: 0 }), 0.0005);
    assert.equal(P.costOf(), 0);
  },
  'models and answers'() {
    assert.deepEqual(P.pictureModels(['gpt-image-1', 'gpt-image-1.5', 'gpt-image-2', 'gpt-image-2.5-flare', 'gpt-image-2.5-flare-2026-09-08', 'gpt-image-2.6-sunburst', 'gpt-image-2.6-flare', 'gpt-5']),
      ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.5-flare']);
    assert.deepEqual(P.picturesIn({ data: [{ b64_json: png }, {}, null, { b64_json: 'x' }] }), [png]);
    assert.deepEqual(P.picturesIn(null), []);
  },
};

let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try { await fn(); console.log(`ok   ${name}`); } catch (err) { failed++; console.log(`FAIL ${name}\n     ${err.message}`); }
}
console.log(failed ? `${failed} failed` : `All ${Object.keys(tests).length} passed`);
process.exitCode = failed ? 1 : 0;
