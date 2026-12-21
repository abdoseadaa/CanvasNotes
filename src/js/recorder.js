import { h, fmtTime } from './dom.js';
import { icon } from './icons.js';
import { newItem } from './model.js';
import { analyzeAudio } from './media.js';
import { toast } from './ui.js';

let busy = false;

/**
 * Shows the recording bar and records from the microphone.
 * Resolves with a new audio item, or null if cancelled or blocked.
 */
export async function recordVoice() {
  if (busy) return null;
  busy = true;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (err) {
    busy = false;
    toast(err && err.name === 'NotFoundError'
      ? 'No microphone found. Plug one in and try again.'
      : 'Microphone access is blocked. In Windows Settings, go to Privacy and security, then Microphone, and allow desktop apps to use it.', 7000);
    return null;
  }

  const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
  const rec = new MediaRecorder(stream, { mimeType });
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };

  const ac = new AudioContext();
  const analyser = ac.createAnalyser();
  analyser.fftSize = 512;
  ac.createMediaStreamSource(stream).connect(analyser);
  const sample = new Uint8Array(analyser.fftSize);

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
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); stop(); }
    };

    const panel = h('div', { class: 'recorder', role: 'dialog', 'aria-label': 'Recording a voice note' },
      h('span', { class: 'rec-dot', 'aria-hidden': 'true' }),
      h('span', { class: 'rec-label' }, 'Recording'),
      timeEl,
      h('div', { class: 'rec-meter', 'aria-hidden': 'true' }, bars),
      h('button', { class: 'btn', onclick: cancel, title: 'Discard (Esc)' }, 'Cancel'),
      h('button', { class: 'btn primary', onclick: stop, title: 'Stop and save (Enter)' }, icon('square', 13), 'Stop'));

    document.body.append(panel);
    window.addEventListener('keydown', onKey, true);
    rec.start(250);
    tick();
  });
}
