import { newItem } from './model.js';
import { isPdf, importPdf } from './features/pdf.js';
import { maybeSite, importSite } from './features/site.js';

const EXT = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg',
  'image/bmp': 'bmp', 'image/avif': 'avif', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
  'audio/ogg': 'ogg', 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac',
  'audio/flac': 'flac', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/ogg': 'ogv',
};

function extFor(file) {
  const fromName = (file.name || '').split('.').pop().toLowerCase();
  if (/^[a-z0-9]{1,8}$/.test(fromName) && fromName !== (file.name || '').toLowerCase()) return fromName;
  return EXT[file.type] || 'bin';
}

async function imageSize(file) {
  try {
    const bmp = await createImageBitmap(file);
    const size = { w: bmp.width, h: bmp.height };
    bmp.close();
    return size;
  } catch {
    return { w: 400, h: 300 };
  }
}

/** Decodes audio to get its length and a small waveform for the player. */
export async function analyzeAudio(arrayBuffer, bars = 48) {
  const ac = new AudioContext();
  try {
    const buf = await ac.decodeAudioData(arrayBuffer);
    const ch = buf.getChannelData(0);
    const step = Math.max(1, Math.floor(ch.length / bars));
    const peaks = [];
    for (let i = 0; i < bars; i++) {
      let m = 0;
      const start = i * step;
      const end = Math.min(ch.length, start + step);
      for (let j = start; j < end; j += 8) m = Math.max(m, Math.abs(ch[j]));
      peaks.push(m);
    }
    const max = Math.max(...peaks, 0.01);
    return { duration: buf.duration, peaks: peaks.map((p) => Math.round(Math.max(0.08, p / max) * 100) / 100) };
  } finally {
    ac.close();
  }
}

/**
 * Saves a dropped or pasted file into the library and returns a new item for it:
 * null when it can't be one, false when the person has been told why not.
 */
export async function importFile(file) {
  if (isPdf(file)) return importPdf(file);
  if (maybeSite(file)) return importSite(file);
  const type = file.type || '';
  const kind = type.split('/')[0];
  if (!['image', 'audio', 'video'].includes(kind)) return null;
  const buf = await file.arrayBuffer();
  const name = await window.cn.saveMedia(new Uint8Array(buf), extFor(file));
  if (kind === 'image') {
    const { w, h } = await imageSize(file);
    return newItem('image', { file: name, iw: w, ih: h, w: Math.min(w, 420) });
  }
  if (kind === 'audio') {
    const info = await analyzeAudio(buf.slice(0)).catch(() => null);
    return newItem('audio', { file: name, duration: info ? info.duration : 0, peaks: info ? info.peaks : null, name: file.name });
  }
  return newItem('video', { kind: 'file', file: name, title: file.name });
}
