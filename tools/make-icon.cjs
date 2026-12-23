// Draws the app icon and writes every file made from it. Run: npx electron tools/make-icon.cjs
//   build/icon.ico, build/icon.png: the app, its shortcuts and the installer
//   src/icon.ico, src/icon.png: windows, the tray and notifications
//   src/icon-small.svg: the logo in the sidebar
// The icon is a C made of dots on dotted paper. Sizes under 32 pixels leave the paper's dots out, and the
// smallest use fewer, larger ones. Dots sit on whole pixels at every size so they stay sharp.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SIZES = [16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 128, 256];
const COLORS = { top: '#FFFFFF', bottom: '#ECEBE6', ink: '#1D2130', paper: '#C3C5CD', accent: '#FF6A2B' };

// The C from its top tip round to its bottom tip, as [column, row], then the dot in its opening.
const FULL = { rows: 5, on: [[3, 0], [2, 0], [1, 0], [0, 1], [0, 2], [0, 3], [1, 4], [2, 4], [3, 4]], accent: [4, 2] };
const TINY = { rows: 4, on: [[2, 0], [1, 0], [0, 1], [0, 2], [1, 3], [2, 3]], accent: [3, 1.5] };

function draw(size) {
  const tiny = size <= 20;
  const shape = tiny ? TINY : FULL;
  const step = Math.round(size * (tiny ? 0.19 : size < 48 ? 0.152 : 35 / 256));
  const start = (size - step * (shape.rows - 1)) / 2;
  const n = (v) => +v.toFixed(2);
  const dot = ([c, r], radius, fill) => `<circle cx="${n(start + c * step)}" cy="${n(start + r * step)}" r="${n(radius)}" fill="${fill}"/>`;
  const taken = new Set([...shape.on, shape.accent].map(String));
  let dots = '';
  if (size >= 32) {
    for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++) if (!taken.has(`${c},${r}`)) dots += dot([c, r], step * 0.143, COLORS.paper);
  }
  for (const at of shape.on) dots += dot(at, step * (size >= 32 ? 0.4 : 0.43), COLORS.ink);
  dots += dot(shape.accent, step * (size >= 32 ? 0.46 : 0.52), COLORS.accent);
  const edge = Math.max(1, size * 6 / 256);
  const box = `x="${n(edge / 2)}" y="${n(edge / 2)}" width="${n(size - edge)}" height="${n(size - edge)}" rx="${n(size * 58 / 256 - edge / 2)}"`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">`
    + `<defs><linearGradient id="p" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${COLORS.top}"/><stop offset="1" stop-color="${COLORS.bottom}"/></linearGradient></defs>`
    + `<rect width="${size}" height="${size}" rx="${n(size * 58 / 256)}" fill="url(#p)"/>`
    + `<rect ${box} fill="none" stroke="#000" stroke-opacity="${size < 48 ? 0.16 : 0.1}" stroke-width="${n(edge)}"/>${dots}</svg>\n`;
}

// Runs in the page: the drawing as PNG bytes and as plain pixels.
const raster = (svg, size) => `(async () => {
  const img = new Image();
  img.src = 'data:image/svg+xml,' + encodeURIComponent(${JSON.stringify(svg)});
  await img.decode();
  const c = document.createElement('canvas');
  c.width = c.height = ${size};
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(img, 0, 0, ${size}, ${size});
  return { png: c.toDataURL('image/png').split(',')[1], rgba: Array.from(x.getImageData(0, 0, ${size}, ${size}).data) };
})()`;

// Below 256 pixels an entry is a bitmap (some parts of Windows don't read small PNG entries).
function bitmap(rgba, size) {
  const head = Buffer.alloc(40);
  head.writeUInt32LE(40, 0); head.writeInt32LE(size, 4); head.writeInt32LE(size * 2, 8);
  head.writeUInt16LE(1, 12); head.writeUInt16LE(32, 14); head.writeUInt32LE(size * size * 4, 20);
  const px = Buffer.alloc(size * size * 4);
  const row = Math.ceil(size / 32) * 4;
  const mask = Buffer.alloc(row * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const from = (y * size + x) * 4;
    const to = ((size - 1 - y) * size + x) * 4;
    px[to] = rgba[from + 2]; px[to + 1] = rgba[from + 1]; px[to + 2] = rgba[from]; px[to + 3] = rgba[from + 3];
    if (!rgba[from + 3]) mask[(size - 1 - y) * row + (x >> 3)] |= 0x80 >> (x & 7);
  }
  return Buffer.concat([head, px, mask]);
}

function ico(images) {
  const head = Buffer.alloc(6 + images.length * 16);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(images.length, 4);
  let at = head.length;
  images.forEach(({ size, data }, i) => {
    const e = 6 + i * 16;
    head[e] = head[e + 1] = size % 256;
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(data.length, e + 8); head.writeUInt32LE(at, e + 12);
    at += data.length;
  });
  return Buffer.concat([head, ...images.map((i) => i.data)]);
}

app.setPath('userData', path.join(app.getPath('temp'), 'canvasnotes-icon'));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL('about:blank');
  const run = (svg, size) => win.webContents.executeJavaScript(raster(svg, size));
  const images = [];
  for (const size of SIZES) {
    const { png, rgba } = await run(draw(size), size);
    images.push({ size, data: size === 256 ? Buffer.from(png, 'base64') : bitmap(rgba, size) });
  }
  const big = Buffer.from((await run(draw(256), 512)).png, 'base64');
  for (const dir of ['build', 'src']) {
    fs.writeFileSync(path.join(ROOT, dir, 'icon.ico'), ico(images));
    fs.writeFileSync(path.join(ROOT, dir, 'icon.png'), big);
  }
  fs.writeFileSync(path.join(ROOT, 'src', 'icon-small.svg'), draw(24));
  console.log(`Wrote the icon in ${SIZES.length} sizes`);
  app.exit(0);
}).catch((err) => { console.error(err); app.exit(1); });
