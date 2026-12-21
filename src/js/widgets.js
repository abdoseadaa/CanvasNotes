// Content of each item type. Both views use these; the view supplies the frame
// around them (a row in Tidy, a movable card in Space).
//
// Each widget returns an element. It may also carry:
//   el.cnFocus(where)  put the caret inside it
//   el.cnTA            its main textarea (text items)
//   el.cnDestroy()     stop playback and similar when it is removed

import { h, svgEl, autosize, focusTA, iconBtn, fmtTime, clamp, round1 } from './dom.js';
import { icon } from './icons.js';
import { STICKY_COLORS, PEN_COLORS, pen, penVar, uid, strokePath, embedUrl, hostOf, mediaUrl } from './model.js';
import { toast } from './ui.js';
import { applyTint } from './tints.js';
import { strokeEl, paintStroke, newStroke, addPoint, eraseAt, penToolPicker } from './strokes.js';

export { strokeEl };

export const TEXT_PLACEHOLDER = {
  p: "Type '/' for commands", h1: 'Heading 1', h2: 'Heading 2', bullet: 'List item', quote: 'Quote',
};

export function renderWidget(it, c) {
  const el = widgetFor(it, c);
  applyTint(el, it);
  return el;
}

function widgetFor(it, c) {
  switch (it.type) {
    case 'text': return textWidget(it, c);
    case 'sticky': return stickyWidget(it, c);
    case 'checklist': return checklistWidget(it, c);
    case 'image': return imageWidget(it, c);
    case 'video': return videoWidget(it, c);
    case 'audio': return audioWidget(it, c);
    case 'drawing': return drawingWidget(it, c);
    case 'divider': return h('div', { class: 'divider-wrap' }, h('div', { class: 'divider' }));
    default: return h('div', { class: 'unknown' }, `Unknown item: ${it.type}`);
  }
}

// ---------- text ----------

export function textWidget(it, c) {
  const style = it.style || 'p';
  const ta = h('textarea', {
    class: 'tx',
    rows: 1,
    spellcheck: 'true',
    placeholder: c.mode === 'tidy' ? TEXT_PLACEHOLDER[style] : 'Type something',
  });
  ta.value = it.text || '';
  ta.addEventListener('input', () => { it.text = ta.value; autosize(ta); c.change(); });
  const wrap = h('div', { class: `txwrap s-${style}` },
    style === 'bullet' ? h('span', { class: 'bullet', 'aria-hidden': 'true' }, '•') : null,
    ta);
  wrap.cnTA = ta;
  wrap.cnFocus = (where) => focusTA(ta, where);
  applyTint(wrap, it);
  return wrap;
}

// ---------- sticky note ----------

function stickyWidget(it, c) {
  const box = h('div', { class: `sticky c-${it.color || 'yellow'}` });
  const ta = h('textarea', { class: 'tx sticky-tx', rows: 2, placeholder: 'Write a note…', spellcheck: 'true' });
  ta.value = it.text || '';
  ta.addEventListener('input', () => { it.text = ta.value; autosize(ta); c.change(); });
  const dots = STICKY_COLORS.map((col) => h('button', {
    class: `dot c-${col}${col === it.color ? ' on' : ''}`,
    'aria-label': `${col} note`,
    title: col[0].toUpperCase() + col.slice(1),
    onclick: () => {
      it.color = col;
      box.className = `sticky c-${col}`;
      dots.forEach((d) => d.classList.toggle('on', d === dotFor(col)));
      c.change();
    },
  }));
  const dotFor = (col) => dots[STICKY_COLORS.indexOf(col)];
  box.append(ta, h('div', { class: 'sticky-colors' }, dots));
  box.cnFocus = (where) => focusTA(ta, where);
  return box;
}

// ---------- checklist ----------

function checklistWidget(it, c) {
  if (!Array.isArray(it.rows) || !it.rows.length) it.rows = [{ id: uid(), text: '', done: false }];
  const box = h('div', { class: 'card checklist' });
  const title = h('input', { class: 'cl-title', placeholder: 'Checklist', value: it.title || '', spellcheck: 'true' });
  title.addEventListener('input', () => { it.title = title.value; c.change(); });
  title.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); focusRow(0, 'end'); }
  });
  const list = h('div', { class: 'cl-rows' });
  const add = h('button', { class: 'cl-add', onclick: () => addRow(it.rows.length - 1, '') }, icon('plus', 14), 'Add item');
  box.append(title, list, add);

  let tas = [];

  function rowEl(r) {
    const check = h('button', {
      class: `cl-check${r.done ? ' on' : ''}`,
      role: 'checkbox',
      'aria-checked': String(!!r.done),
      'aria-label': 'Done',
    }, icon('check', 12));
    const ta = h('textarea', { class: 'tx cl-tx', rows: 1, placeholder: 'To-do', spellcheck: 'true' });
    ta.value = r.text || '';
    const line = h('div', { class: `cl-row${r.done ? ' done' : ''}` }, check, ta);

    check.addEventListener('click', () => {
      r.done = !r.done;
      line.classList.toggle('done', r.done);
      check.classList.toggle('on', r.done);
      check.setAttribute('aria-checked', String(r.done));
      c.change();
    });
    ta.addEventListener('input', () => { r.text = ta.value; autosize(ta); c.change(); });
    ta.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      const idx = it.rows.indexOf(r);
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        const after = ta.value.slice(ta.selectionEnd);
        r.text = ta.value.slice(0, ta.selectionStart);
        addRow(idx, after);
      } else if (e.key === 'Backspace' && ta.selectionStart === 0 && ta.selectionEnd === 0) {
        if (idx > 0) {
          e.preventDefault();
          e.stopPropagation();
          const prev = it.rows[idx - 1];
          const caret = prev.text.length;
          prev.text += r.text;
          it.rows.splice(idx, 1);
          c.change();
          draw(idx - 1, caret);
        } else if (!r.text && it.rows.length > 1) {
          e.preventDefault();
          e.stopPropagation();
          it.rows.splice(idx, 1);
          c.change();
          draw(0, 'start');
        }
      } else if (e.key === 'ArrowUp' && ta.selectionStart === 0 && ta.selectionEnd === 0) {
        if (idx > 0) { e.preventDefault(); focusRow(idx - 1, 'end'); } else { e.preventDefault(); title.focus(); }
      } else if (e.key === 'ArrowDown' && ta.selectionEnd === ta.value.length && idx < it.rows.length - 1) {
        e.preventDefault();
        focusRow(idx + 1, 'start');
      }
    });
    tas.push(ta);
    return line;
  }

  function draw(focusIdx, where) {
    tas = [];
    list.replaceChildren(...it.rows.map(rowEl));
    tas.forEach(autosize);
    requestAnimationFrame(() => tas.forEach(autosize));
    if (focusIdx != null) focusRow(focusIdx, where);
  }

  function addRow(afterIdx, text) {
    it.rows.splice(afterIdx + 1, 0, { id: uid(), text, done: false });
    c.change();
    draw(afterIdx + 1, 'start');
  }

  function focusRow(i, where) {
    if (tas[i]) focusTA(tas[i], where);
  }

  draw();
  box.cnFocus = (where) => { if (where === 'title') title.focus(); else focusRow(0, 'end'); };
  return box;
}

// ---------- image ----------

function imageWidget(it, c) {
  const box = h('div', { class: 'imgbox' });
  const img = h('img', { class: 'img', src: mediaUrl(it.file), alt: '', draggable: 'false' });
  img.addEventListener('error', () => {
    box.replaceChildren(h('div', { class: 'img-missing' }, icon('image-off', 20), h('span', {}, 'Image file not found')));
  });
  box.append(img);
  if (c.mode === 'tidy') box.style.maxWidth = `${Math.max(120, it.iw || it.w)}px`;
  return box;
}

// ---------- video ----------

function videoWidget(it, c) {
  const box = h('div', { class: 'card video' });
  const titleEl = h('span', { class: 'v-title' }, it.title || hostOf(it.url) || 'Video');
  const openBtn = it.url ? iconBtn('external-link', 'Open in browser', () => window.cn.openExternal(it.url)) : null;
  const metaIcon = it.kind === 'link' ? 'link' : it.kind === 'file' ? 'film' : 'circle-play';
  const meta = h('div', { class: 'vmeta' }, icon(metaIcon, 15), titleEl, openBtn);

  if (it.kind === 'youtube' || it.kind === 'vimeo') {
    const frame = h('div', { class: 'vframe' });
    const play = () => {
      frame.replaceChildren(h('iframe', {
        src: embedUrl(it),
        allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen',
        allowfullscreen: true,
        referrerpolicy: 'strict-origin-when-cross-origin',
        title: it.title || 'Video',
      }));
    };
    const showThumb = () => {
      const src = it.kind === 'youtube' ? `https://i.ytimg.com/vi/${it.vid}/hqdefault.jpg` : it.thumb;
      frame.replaceChildren(
        src ? h('img', { class: 'vthumb', src, alt: '', draggable: 'false' }) : h('div', { class: 'vthumb blank' }),
        h('button', { class: 'vplay', 'aria-label': 'Play video', title: 'Play', onclick: play }, icon('play', 22)));
    };
    showThumb();
    box.append(frame, meta);
    if (!it.title || (it.kind === 'vimeo' && !it.thumb)) {
      window.cn.videoInfo(it.url).then((info) => {
        if (!info) return;
        let changed = false;
        if (info.title && !it.title) { it.title = info.title; titleEl.textContent = info.title; changed = true; }
        if (it.kind === 'vimeo' && info.thumbnail_url && !it.thumb) { it.thumb = info.thumbnail_url; showThumb(); changed = true; }
        if (changed) c.change();
      });
    }
  } else if (it.kind === 'file' || it.kind === 'remote') {
    box.append(h('video', {
      class: 'vfile',
      src: it.kind === 'file' ? mediaUrl(it.file) : it.url,
      controls: true,
      preload: 'metadata',
    }), meta);
  } else {
    box.classList.add('linkcard');
    titleEl.textContent = it.title || it.url;
    box.append(meta);
  }
  box.cnDestroy = () => box.querySelectorAll('video').forEach((v) => v.pause());
  return box;
}

// ---------- voice note ----------

function audioWidget(it) {
  const a = new Audio();
  a.preload = 'metadata';
  a.src = mediaUrl(it.file);
  const dur = () => (Number.isFinite(a.duration) && a.duration > 0 ? a.duration : it.duration || 0);

  const playBtn = h('button', { class: 'a-play', 'aria-label': 'Play voice note', title: 'Play' }, icon('play', 16));
  const peaks = it.peaks && it.peaks.length ? it.peaks : Array.from({ length: 40 }, (_, i) => 0.3 + 0.25 * Math.abs(Math.sin(i * 1.7)));
  const bars = peaks.map((p) => h('span', { style: { height: `${Math.max(3, Math.round(p * 28))}px` } }));
  const wave = h('div', { class: 'wave', title: 'Click to jump' }, bars);
  const time = h('span', { class: 'a-time' }, fmtTime(it.duration));
  const head = h('div', { class: 'a-head' }, icon('mic', 13), h('span', { class: 'a-name' }, it.name || 'Voice note'));
  const box = h('div', { class: 'card audio' }, head, h('div', { class: 'a-main' }, playBtn, wave, time));

  let raf = 0;
  const paint = () => {
    const d = dur();
    const n = d ? Math.round((a.currentTime / d) * bars.length) : 0;
    bars.forEach((b, i) => b.classList.toggle('on', i < n));
    time.textContent = a.currentTime > 0 ? `${fmtTime(a.currentTime)} / ${fmtTime(d)}` : fmtTime(d);
  };
  const loop = () => { paint(); raf = requestAnimationFrame(loop); };

  playBtn.addEventListener('click', () => {
    if (a.paused) a.play().catch(() => toast('This voice note couldn\'t be played.'));
    else a.pause();
  });
  a.addEventListener('play', () => { playBtn.replaceChildren(icon('pause', 16)); playBtn.setAttribute('aria-label', 'Pause'); loop(); });
  a.addEventListener('pause', () => { playBtn.replaceChildren(icon('play', 16)); playBtn.setAttribute('aria-label', 'Play voice note'); cancelAnimationFrame(raf); paint(); });
  a.addEventListener('ended', () => { a.currentTime = 0; paint(); });
  a.addEventListener('error', () => { time.textContent = 'File missing'; });
  wave.addEventListener('click', (e) => {
    const d = dur();
    if (!d) return;
    const r = wave.getBoundingClientRect();
    a.currentTime = clamp(((e.clientX - r.left) / r.width) * d, 0, d);
    paint();
  });
  box.cnDestroy = () => { cancelAnimationFrame(raf); a.pause(); a.removeAttribute('src'); a.load(); };
  return box;
}

// ---------- drawing ----------

export function penPicker(onPick) {
  const dots = PEN_COLORS.map((col) => h('button', {
    class: `pen-dot${pen.color === col ? ' on' : ''}`,
    style: { background: penVar(col) },
    'aria-label': col === 'ink' ? 'Black pen' : `${col} pen`,
    title: col === 'ink' ? 'Ink' : col[0].toUpperCase() + col.slice(1),
    onclick: () => {
      pen.color = col;
      document.querySelectorAll('.pen-dot').forEach((d) => d.classList.toggle('on', d.dataset.col === col));
      onPick && onPick();
    },
  }));
  dots.forEach((d, i) => { d.dataset.col = PEN_COLORS[i]; });
  return dots;
}

function drawingWidget(it, c) {
  const s = svgEl('svg', { viewBox: `0 0 ${it.vw} ${it.vh}`, class: 'draw-svg' });
  const paint = () => s.replaceChildren(...it.strokes.map(strokeEl));
  paint();
  const box = h('div', { class: 'drawing' }, s);
  if (c.mode !== 'tidy') return box;

  // In Tidy a drawing is a pad you can draw on directly.
  box.classList.add('pad');
  // Show sketches at the size they were drawn, never stretched past it.
  box.style.maxWidth = `${Math.max(160, it.w)}px`;
  const hint = it.strokes.length ? null : h('div', { class: 'pad-hint' }, 'Draw here');
  box.append(h('div', { class: 'pad-tools' }, penToolPicker(), h('span', { class: 'pad-sep' }), penPicker(), iconBtn('trash-2', 'Clear drawing', () => {
    if (!it.strokes.length) return;
    if (window.confirm('Clear this drawing? This can\'t be undone.')) { it.strokes = []; paint(); c.change(); }
  })));
  if (hint) box.append(hint);

  s.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    s.setPointerCapture(e.pointerId);
    const r = s.getBoundingClientRect();
    const sx = it.vw / r.width;
    const sy = it.vh / r.height;
    const local = (ev) => [clamp((ev.clientX - r.left) * sx, 0, it.vw), clamp((ev.clientY - r.top) * sy, 0, it.vh)];
    let add;
    if (pen.tool === 'eraser') {
      // Removes whole strokes it touches.
      let erased = 0;
      add = (ev) => {
        const [x, y] = local(ev);
        if (eraseAt(it.strokes, x, y, 8 * sx)) { erased++; paint(); }
      };
      add(e);
      const up0 = () => { if (erased) c.change(); };
      track(add, up0);
      return;
    }
    const st = newStroke(e.pointerType === 'pen');
    it.strokes.push(st);
    const path = strokeEl(st);
    s.append(path);
    add = (ev) => {
      const [x, y] = local(ev);
      const l = st.pts[st.pts.length - 1];
      if (l && Math.hypot(x - l[0], y - l[1]) < 1.2) return;
      addPoint(st, x, y, ev);
      paintStroke(path, st);
    };
    add(e);
    track(add, () => { if (hint) hint.remove(); c.change(); });
  });

  function track(add, done) {
    const move = (ev) => {
      const evs = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [];
      (evs.length ? evs : [ev]).forEach(add);
    };
    const up = () => {
      s.removeEventListener('pointermove', move);
      s.removeEventListener('pointerup', up);
      s.removeEventListener('pointercancel', up);
      done();
    };
    s.addEventListener('pointermove', move);
    s.addEventListener('pointerup', up);
    s.addEventListener('pointercancel', up);
  }
  return box;
}
