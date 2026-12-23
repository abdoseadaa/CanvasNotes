import { hushStickers } from './stickers.js';
import { h, fmtTime } from './dom.js';
import { icon } from './icons.js';
import { newItem } from './model.js';
import { analyzeAudio } from './media.js';
import { toast, openMenu } from './ui.js';

let busy = false;

// ---------- choosing the microphone ----------
// The choice is kept in this PC's local storage, not in the library: device
// ids belong to one PC, and the library may sync to others.

const MIC_KEY = 'cn.mic'; // { id, label }
const CLEAN = { echoCancellation: true, noiseSuppression: true };

function savedMic() {
  try { const v = JSON.parse(localStorage.getItem(MIC_KEY)); return v && typeof v.id === 'string' ? v : null; } catch { return null; }
}
function saveMic(dev) {
  if (!dev || dev.deviceId === 'default') localStorage.removeItem(MIC_KEY);
  else localStorage.setItem(MIC_KEY, JSON.stringify({ id: dev.deviceId, label: dev.label || '' }));
}

const getMic = (id) => navigator.mediaDevices.getUserMedia({ audio: id ? { ...CLEAN, deviceId: { exact: id } } : CLEAN });

/** The saved microphone if it's still there (by id, then by name), else the Windows default. */
export async function openSavedMic() {
  const pref = savedMic();
  if (pref) {
    try { return await getMic(pref.id); } catch (err) { if (err && err.name === 'NotAllowedError') throw err; }
    if (pref.label) {
      const devs = await navigator.mediaDevices.enumerateDevices().catch(() => []);
      const same = devs.find((d) => d.kind === 'audioinput' && d.label === pref.label);
      if (same) { try { return await getMic(same.deviceId); } catch { /* use the default */ } }
    }
  }
  return getMic(null);
}

/** Microphones, with the Windows default first. Chromium lists the default
 *  device twice (as "Default - …" and under its own id) plus a
 *  "Communications" entry; those extras are folded away. */
async function listMics() {
  const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId !== 'communications');
  const def = devs.find((d) => d.deviceId === 'default');
  const rest = devs.filter((d) => d.deviceId !== 'default');
  const defName = def ? def.label.replace(/^Default\s*-\s*/i, '') : '';
  return [
    { deviceId: 'default', label: defName ? `Windows default: ${defName}` : 'Windows default' },
    ...rest.map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Microphone ${i + 1}` })),
  ];
}

const micName = (track) => {
  const l = (track && track.label) || 'Microphone';
  return l.replace(/^Default\s*-\s*/i, '');
};

/**
 * Shows the recording bar and records from the microphone.
 * Resolves with a new audio item, or null if cancelled or blocked.
 */
export async function recordVoice() {
  hushStickers();
  if (busy) return null;
  busy = true;
  let stream;
  try {
    stream = await openSavedMic();
  } catch (err) {
    busy = false;
    toast(err && err.name === 'NotFoundError'
      ? 'No microphone found. Plug one in and try again.'
      : 'Microphone access is blocked. In Windows Settings, go to Privacy and security, then Microphone, and allow desktop apps to use it.', 7000);
    return null;
  }

  // The microphone feeds the recorder through an audio graph, so switching
  // microphones mid-recording just swaps the source: no gap, one file.
  const ac = new AudioContext();
  if (ac.state === 'suspended') await ac.resume().catch(() => {});
  const analyser = ac.createAnalyser();
  analyser.fftSize = 512;
  const dest = ac.createMediaStreamDestination();
  let source = null;
  const attach = (s) => {
    if (source) source.disconnect();
    source = ac.createMediaStreamSource(s);
    source.connect(analyser);
    source.connect(dest);
  };
  attach(stream);
  const sample = new Uint8Array(analyser.fftSize);

  const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
  const rec = new MediaRecorder(dest.stream, { mimeType });
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };

  const micLabel = h('span', { class: 'rec-mic-name' }, micName(stream.getAudioTracks()[0]));
  let switching = false;
  async function switchMic(dev) {
    if (switching) return;
    switching = true;
    try {
      const s = await getMic(dev.deviceId === 'default' ? null : dev.deviceId);
      const old = stream;
      stream = s;
      attach(s);
      old.getTracks().forEach((t) => t.stop());
      saveMic(dev);
      micLabel.textContent = micName(s.getAudioTracks()[0]);
    } catch (err) {
      console.error(err);
      toast("Couldn't use that microphone.");
    } finally {
      switching = false;
    }
  }
  async function micMenu(btn) {
    let mics;
    try { mics = await listMics(); } catch { mics = []; }
    if (!mics.length) { toast('No microphones found.'); return; }
    const cur = stream.getAudioTracks()[0];
    const curId = cur && cur.getSettings ? cur.getSettings().deviceId : '';
    const pref = savedMic();
    const r = btn.getBoundingClientRect();
    openMenu({ x: r.left, y: r.bottom + 4, flipY: r.top }, [
      { heading: 'Microphone' },
      ...mics.map((m) => ({
        label: m.label,
        icon: 'mic',
        active: m.deviceId === 'default' ? !pref : m.deviceId === curId,
        onClick: () => switchMic(m),
      })),
    ]);
  }

  const BARS = 26;
  const bars = Array.from({ length: BARS }, () => h('span'));
  const levels = new Array(BARS).fill(0);
  const timeEl = h('span', { class: 'rec-time' }, '0:00');

  return new Promise((resolve) => {
    const t0 = performance.now();
    let raf = 0;
    let finished = false;

    const tick = () => {
      analyser.getByteTimeDomainData(sample);
      let peak = 0;
      for (const v of sample) peak = Math.max(peak, Math.abs(v - 128) / 128);
      levels.push(Math.min(1, peak * 2.4));
      levels.shift();
      bars.forEach((b, i) => { b.style.height = `${3 + levels[i] * 24}px`; });
      timeEl.textContent = fmtTime((performance.now() - t0) / 1000);
      raf = requestAnimationFrame(tick);
    };

    const cleanup = () => {
      cancelAnimationFrame(raf);
      stream.getTracks().forEach((t) => t.stop());
      ac.close();
      panel.remove();
      window.removeEventListener('keydown', onKey, true);
      busy = false;
    };

    const stop = () => {
      if (finished) return;
      finished = true;
      const elapsed = (performance.now() - t0) / 1000;
      rec.onstop = async () => {
        cleanup();
        try {
          const blob = new Blob(chunks, { type: 'audio/webm' });
          const ab = await blob.arrayBuffer();
          const name = await window.cn.saveMedia(new Uint8Array(ab), 'webm');
          const info = await analyzeAudio(ab.slice(0)).catch(() => null);
          resolve(newItem('audio', { file: name, duration: info && Number.isFinite(info.duration) ? info.duration : elapsed, peaks: info ? info.peaks : null }));
        } catch (err) {
          console.error(err);
          toast('The recording couldn\'t be saved.');
          resolve(null);
        }
      };
      rec.stop();
    };

    const cancel = () => {
      if (finished) return;
      finished = true;
      rec.onstop = () => { cleanup(); resolve(null); };
      rec.stop();
    };

    const onKey = (e) => {
      if (document.querySelector('.menu')) return; // the microphone menu handles its own keys
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); stop(); }
    };

    const panel = h('div', { class: 'recorder', role: 'dialog', 'aria-label': 'Recording a voice note' },
      h('span', { class: 'rec-dot', 'aria-hidden': 'true' }),
      h('span', { class: 'rec-label' }, 'Recording'),
      timeEl,
      h('div', { class: 'rec-meter', 'aria-hidden': 'true' }, bars),
      h('button', {
        class: 'btn rec-mic', title: 'Choose the microphone',
        onclick: (e) => micMenu(e.currentTarget),
      }, icon('mic', 14), micLabel, icon('chevron-down', 13)),
      h('button', { class: 'btn', onclick: cancel, title: 'Discard (Esc)' }, 'Cancel'),
      h('button', { class: 'btn primary', onclick: stop, title: 'Stop and save (Enter)' }, icon('square', 13), 'Stop'));

    document.body.append(panel);
    window.addEventListener('keydown', onKey, true);
    rec.start(250);
    tick();
  });
}
