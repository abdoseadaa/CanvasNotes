'use strict';

// Just enough zip for imported pages. Files are stored without compression, so
// a page's videos can be read from the middle and anyone can open the zip in
// Explorer. Reading also takes compressed zips, for the ones people import.

const fsp = require('fs').promises;
const zlib = require('zlib');

const inflate = (buf, max) => new Promise((ok, no) => {
  zlib.inflateRaw(buf, { maxOutputLength: Math.max(1, max) }, (err, out) => (err ? no(err) : ok(out)));
});

/** entries: [{ name, read() => Buffer }]. Writes them to `file` one at a time. */
async function writeZip(file, entries) {
  const out = await fsp.open(file, 'w');
  const dir = [];
  let at = 0;
  const put = async (buf) => { await out.writeFile(buf); at += buf.length; };
  try {
    for (const e of entries) {
      const data = await e.read();
      const name = Buffer.from(e.name, 'utf8');
      const h = Buffer.alloc(26);
      h.writeUInt16LE(20, 0); // version
      h.writeUInt16LE(0x800, 2); // names are UTF-8
      h.writeUInt16LE(0x21, 8); // 1 January 1980
      h.writeUInt32LE(zlib.crc32(data), 10);
      h.writeUInt32LE(data.length, 14);
      h.writeUInt32LE(data.length, 18);
      h.writeUInt16LE(name.length, 22);
      dir.push(Buffer.concat([Buffer.from('504b01021400', 'hex'), h, Buffer.alloc(10), u32(at), name]));
      await put(Buffer.concat([Buffer.from('504b0304', 'hex'), h, name]));
      await put(data);
    }
    const start = at;
    const all = Buffer.concat(dir);
    await put(all);
    const end = Buffer.alloc(22);
    end.write('504b0506', 0, 'hex');
    end.writeUInt16LE(dir.length, 8);
    end.writeUInt16LE(dir.length, 10);
    end.writeUInt32LE(all.length, 12);
    end.writeUInt32LE(start, 16);
    await put(end);
  } finally {
    await out.close();
  }
}

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };

async function readAt(fh, pos, len) {
  const buf = Buffer.alloc(len);
  const { bytesRead } = await fh.read(buf, 0, len, pos);
  if (bytesRead !== len) throw new Error('Damaged zip');
  return buf;
}

/** The files in a zip: Map name -> { name, method, csize, size, at }. */
async function readZip(file) {
  const fh = await fsp.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const tail = await readAt(fh, Math.max(0, size - 65557), Math.min(size, 65557));
    const e = tail.lastIndexOf(Buffer.from('504b0506', 'hex'));
    if (e < 0 || e + 22 > tail.length) throw new Error('Not a zip');
    const len = tail.readUInt32LE(e + 12);
    const start = tail.readUInt32LE(e + 16);
    if (start + len > size) throw new Error('Damaged zip');
    const dir = await readAt(fh, start, len);
    const out = new Map();
    for (let p = 0; p + 46 <= dir.length && dir.readUInt32LE(p) === 0x02014b50;) {
      const flags = dir.readUInt16LE(p + 8);
      const n = dir.readUInt16LE(p + 28);
      const raw = dir.subarray(p + 46, p + 46 + n);
      const name = (flags & 0x800 || !raw.toString('utf8').includes('\ufffd') ? raw.toString('utf8') : raw.toString('latin1')).replace(/\\/g, '/');
      if (!name.endsWith('/')) {
        out.set(name, { name, locked: !!(flags & 1), method: dir.readUInt16LE(p + 10), csize: dir.readUInt32LE(p + 20), size: dir.readUInt32LE(p + 24), at: dir.readUInt32LE(p + 42) });
      }
      p += 46 + n + dir.readUInt16LE(p + 30) + dir.readUInt16LE(p + 32);
    }
    return out;
  } finally {
    await fh.close();
  }
}

/** Where an entry's bytes start: after its own header, whose length only it knows. */
async function dataStart(fh, e) {
  const h = await readAt(fh, e.at, 30);
  if (h.readUInt32LE(0) !== 0x04034b50) throw new Error('Damaged zip');
  return e.at + 30 + h.readUInt16LE(26) + h.readUInt16LE(28);
}

async function startOf(file, e) {
  const fh = await fsp.open(file, 'r');
  try { return await dataStart(fh, e); } finally { await fh.close(); }
}

async function readEntry(file, e, max) {
  if (e.locked) throw new Error('Locked zip');
  if (e.size > max || e.csize > max) throw new Error('Too big');
  const fh = await fsp.open(file, 'r');
  try {
    const raw = await readAt(fh, await dataStart(fh, e), e.csize);
    if (e.method === 0) return raw;
    if (e.method === 8) return await inflate(raw, max);
    throw new Error('Unknown compression');
  } finally {
    await fh.close();
  }
}

module.exports = { writeZip, readZip, readEntry, startOf };
