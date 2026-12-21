// Tiny Chrome DevTools Protocol driver for testing the Electron app.
// usage: node cdp.mjs <port> <command> [...args]
//   eval "<js>"            evaluate (awaits promises), prints JSON
//   shot <file.png>        screenshot
//   click x y [count]      mouse click
//   drag x1 y1 x2 y2       mouse drag
//   type "text"            insert text
//   key <Key> [mods]       key press, mods like ctrl,shift
//   logs                   print console messages collected for 1s
import fs from 'node:fs';

const [port, cmd, ...args] = process.argv.slice(2);
const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
// CDP_PAGE=quick.html picks another window (e.g. the quick note); default is the main page.
const want = process.env.CDP_PAGE || 'index.html';
const pages = list.filter((t) => t.type === 'page' && t.url.startsWith('app://'));
const page = pages.find((t) => t.url.includes(want)) || (process.env.CDP_PAGE ? null : pages[0]);
if (!page) { console.error('no page', list.map((t) => t.url)); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0;
const waiting = new Map();
const events = [];
ws.addEventListener('message', (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
  else if (msg.method) events.push(msg);
});
const send = (method, params = {}) => new Promise((res) => { const i = ++id; waiting.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MODS = { alt: 1, ctrl: 2, meta: 4, shift: 8 };

async function mouse(type, x, y, extra = {}) {
  await send('Input.dispatchMouseEvent', { type, x: +x, y: +y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra });
}

if (cmd === 'eval') {
  const r = await send('Runtime.evaluate', { expression: args[0], awaitPromise: true, returnByValue: true });
  console.log(JSON.stringify(r.result.result ? r.result.result.value : r.result, null, 1));
  if (r.result.exceptionDetails) console.log('EXCEPTION', JSON.stringify(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails));
} else if (cmd === 'shot') {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(args[0], Buffer.from(r.result.data, 'base64'));
  console.log('saved', args[0]);
} else if (cmd === 'click') {
  const n = +(args[2] || 1);
  for (let i = 1; i <= n; i++) {
    await mouse('mousePressed', args[0], args[1], { clickCount: i });
    await mouse('mouseReleased', args[0], args[1], { clickCount: i });
  }
  await sleep(150);
} else if (cmd === 'drag') {
  const [x1, y1, x2, y2] = args.map(Number);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1, buttons: 0 });
  await mouse('mousePressed', x1, y1);
  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1 + ((x2 - x1) * i) / steps, y: y1 + ((y2 - y1) * i) / steps, button: 'left', buttons: 1 });
    await sleep(16);
  }
  await mouse('mouseReleased', x2, y2);
  await sleep(150);
} else if (cmd === 'type') {
  await send('Input.insertText', { text: args[0] });
  await sleep(100);
} else if (cmd === 'key') {
  const key = args[0];
  const mods = (args[1] || '').split(',').filter(Boolean).reduce((a, m) => a | MODS[m], 0);
  const codes = { Enter: 13, Backspace: 8, Escape: 27, ArrowUp: 38, ArrowDown: 40, Delete: 46, Tab: 9 };
  const vk = codes[key] || key.toUpperCase().charCodeAt(0);
  const text = key === 'Enter' && !mods ? '\r' : key.length === 1 && !(mods & 2) ? key : undefined;
  await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, windowsVirtualKeyCode: vk, modifiers: mods, text });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, windowsVirtualKeyCode: vk, modifiers: mods });
  await sleep(120);
} else if (cmd === 'logs') {
  await send('Runtime.enable');
  await send('Log.enable');
  await sleep(1000);
  for (const e of events) {
    if (e.method === 'Runtime.consoleAPICalled') console.log(e.params.type, e.params.args.map((a) => a.value ?? a.description).join(' '));
    if (e.method === 'Runtime.exceptionThrown') console.log('EXC', e.params.exceptionDetails.exception?.description);
    if (e.method === 'Log.entryAdded') console.log('LOG', e.params.entry.level, e.params.entry.text);
  }
}
ws.close();
process.exit(0);
