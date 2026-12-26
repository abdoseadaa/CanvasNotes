// Content of each item type. Both views use these; the view supplies the frame
// around them (a row in Tidy, a movable card in Space).
//
// Each widget returns an element. It may also carry:
//   el.cnFocus(where)  put the caret inside it
//   el.cnTA            its main text field (text items; a rich-text element)
//   el.cnEd            its rich-text editor (text items; see rich.js)
//   el.cnDestroy()     stop playback and similar when it is removed

import { api, fileMissing } from './api.js';
import { othersWrite } from './shared-boards.js';
import { h, svgEl, iconBtn, fmtTime, clamp, round1 } from './dom.js';
import { icon } from './icons.js';
import { STICKY_COLORS, PEN_COLORS, pen, penVar, uid, strokePath, embedUrl, hostOf, mediaUrl } from './model.js';
import { toast } from './ui.js';
import { createEditor, setRich, joinContent } from './rich.js';
import { imageWidget } from './features/images.js';
import { linkWidget } from './features/links.js';
import { pdfWidget } from './features/pdf.js';
import { codeWidget } from './features/code.js';
import { mathWidget } from './features/math.js';
import { soundPinWidget } from './features/sound-pins.js';
import { objectWidget } from './objects.js';
import { chartWidget } from './features/chart.js';
import { embedWidget } from './features/embed.js';
import { siteWidget } from './features/site.js';
import { requestWidget } from './features/request.js';
import { stickerWidget } from './features/stickers.js';
import { applyTint } from './tints.js';
import { dueSlot, tick } from './due.js';
import { moveTask } from './due-core.js';
import { strokeEl } from './strokes.js';
import { drawingWidget, drawrefWidget } from './draw-card.js';

export { strokeEl };
import { tableWidget } from './table.js';
import { cardsWidget } from './cards.js';
import { dbWidget } from './db.js';

export const TEXT_PLACEHOLDER = {
  p: "Type '/' for commands", h1: 'Heading 1', h2: 'Heading 2', bullet: 'List item', quote: 'Quote',
};

/** Features can add to a finished widget: fn(it, el, c). */
export const widgetExtras = [];

/** Stands in for an item that can't be drawn. It can still be selected, moved and deleted. */
export const brokenWidget = () => h('div', {
  class: 'card', style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 12px', color: 'var(--text-3)', fontSize: '13px' },
}, icon('circle-alert', 15), 'This block can\'t be shown');

export function renderWidget(it, c) {
  // Others may write on a shared board: one bad item must not take the board with it.
  let el;
  try { el = widgetFor(it, c); } catch (err) { console.warn(`Item ${it.id} can't be shown`, err); return brokenWidget(); }
  applyTint(el, it);
  for (const fn of widgetExtras) { try { fn(it, el, c); } catch (err) { console.error(err); } }
  return el;
}

function widgetFor(it, c) {
  switch (it.type) {
    case 'text': return textWidget(it, c);
    case 'sticky': return stickyWidget(it, c);
    case 'checklist': return checklistWidget(it, c);
    case 'image': return imageWidget(it, c);
    case 'video': return it.kind === 'link' ? linkWidget(it, c) : videoWidget(it, c);
    case 'link': return linkWidget(it, c);
    case 'pdf': return pdfWidget(it, c);
    case 'audio': return audioWidget(it, c);
    case 'soundpin': return soundPinWidget(it, c);
    case 'drawing': return drawingWidget(it, c);
    case 'drawref': return drawrefWidget(it, c);
    case 'table': return tableWidget(it, c);
    case 'cards': return cardsWidget(it, c);
    case 'db': case 'dblist': return dbWidget(it, c);
    case 'code': return codeWidget(it, c);
    case 'math': return mathWidget(it, c);
    case 'chart': return chartWidget(it, c);
    case 'embed': return embedWidget(it, c);
    case 'site': return siteWidget(it, c);
    case 'request': return requestWidget(it, c);
    case 'sticker': return stickerWidget(it, c);
    case 'divider': return h('div', { class: 'divider-wrap' }, h('div', { class: 'divider' }));
    case 'shape': case 'frame': case 'arrow': return objectWidget(it, c);
    default: return h('div', { class: 'unknown' }, `Unknown item: ${it.type}`);
  }
}

// ---------- text ----------

export function textWidget(it, c) {
  const style = it.style || 'p';
  const ed = createEditor({
    html: it.html,
    text: it.text,
    className: 'tx',
    placeholder: c.mode === 'tidy' ? TEXT_PLACEHOLDER[style] : 'Type something',
    onChange: (v) => { setRich(it, v); c.change(); },
  });
  const wrap = h('div', { class: `txwrap s-${style}`, dir: 'auto' },
    style === 'bullet' ? h('span', { class: 'bullet', 'aria-hidden': 'true' }, '•') : null,
    ed.root, dueSlot(it, c));
  wrap.cnTA = ed.root;
  wrap.cnEd = ed;
  wrap.cnFocus = (where) => ed.focus(where);
  applyTint(wrap, it);
  return wrap;
}

// ---------- sticky note ----------

function stickyWidget(it, c) {
  const box = h('div', { class: `sticky c-${it.color || 'yellow'}` });
  const ed = createEditor({
    html: it.html,
    text: it.text,
    className: 'tx sticky-tx',
    placeholder: 'Write a note…',
    onChange: (v) => { setRich(it, v); c.change(); },
  });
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
  box.append(ed.root, dueSlot(it, c), h('div', { class: 'sticky-colors' }, dots));
  box.cnFocus = (where) => ed.focus(where);
  return box;
}

// ---------- checklist ----------

function checklistWidget(it, c) {
  if (!Array.isArray(it.rows) || !it.rows.length) it.rows = [{ id: uid(), text: '', done: false }];
  const box = h('div', { class: 'card checklist' });
  const title = h('input', { class: 'cl-title', dir: 'auto', placeholder: 'Checklist', value: it.title || '', spellcheck: 'true' });
  title.addEventListener('input', () => { it.title = title.value; c.change(); });
  title.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); focusRow(0, 'end'); }
  });
  const list = h('div', { class: 'cl-rows' });
  const add = h('button', { class: 'cl-add', onclick: () => addRow(it.rows.length - 1, '') }, icon('plus', 14), 'Add item');
  box.append(title, list, add);

  let eds = [];

  function rowEl(r) {
    const check = h('button', {
      class: 'cl-check',
      role: 'checkbox',
      'aria-label': 'Done',
    }, icon('check', 12));
    const ed = createEditor({
      html: r.html,
      text: r.text,
      className: 'tx cl-tx',
      placeholder: 'To-do',
      onChange: (v) => { setRich(r, v); c.change(); },
    });
    const line = h('div', { class: `cl-row${r.done ? ' done' : ''}`, 'data-row': r.id, dir: 'auto' }, check, ed.root);
    const slot = dueSlot(r, {
      change: c.change,
      add: true,
      onPaint: () => {
        line.classList.toggle('done', !!r.done);
        check.classList.toggle('on', !!r.done);
        check.setAttribute('aria-checked', String(!!r.done));
      },
    });
    line.append(slot);

    check.addEventListener('click', () => {
      tick(r, !r.done);
      slot.cnPaint();
      c.change();
    });
    ed.root.addEventListener('keydown', (e) => {
      if (e.isComposing || e.defaultPrevented) return;
      const idx = it.rows.indexOf(r);
      const sel = ed.caret() || { start: 0, end: 0 };
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        const parts = ed.splitAt(sel.start, sel.end);
        setRich(r, parts.before);
        // Enter at the start pushes the whole to-do down, with its tick and date.
        addRow(idx, parts.after, parts.before.text || !parts.after.text ? null : r);
      } else if (e.key === 'Backspace' && sel.start === 0 && sel.end === 0) {
        if (idx > 0) {
          e.preventDefault();
          e.stopPropagation();
          const prev = it.rows[idx - 1];
          const caret = (prev.text || '').length;
          if (!prev.text) moveTask(r, prev);
          setRich(prev, joinContent(prev, r));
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
      } else if (e.key === 'ArrowUp' && sel.start === 0 && sel.end === 0) {
        if (idx > 0) { e.preventDefault(); focusRow(idx - 1, 'end'); } else { e.preventDefault(); title.focus(); }
      } else if (e.key === 'ArrowDown' && sel.end === ed.length() && idx < it.rows.length - 1) {
        e.preventDefault();
        focusRow(idx + 1, 'start');
      }
    });
    eds.push(ed);
    return line;
  }

  function draw(focusIdx, where) {
    eds = [];
    list.replaceChildren(...it.rows.map(rowEl));
    if (focusIdx != null) focusRow(focusIdx, where);
  }

  function addRow(afterIdx, content, taskFrom) {
    const row = { id: uid(), text: '', done: false };
    setRich(row, typeof content === 'string' ? { text: content } : content);
    if (taskFrom) moveTask(taskFrom, row);
    it.rows.splice(afterIdx + 1, 0, row);
    c.change();
    draw(afterIdx + 1, 'start');
  }

  function focusRow(i, where) {
    if (eds[i]) eds[i].focus(where);
  }

  draw();
  box.cnFocus = (where) => { if (where === 'title') title.focus(); else focusRow(0, 'end'); };
  return box;
}

// ---------- image ----------
// Image, link and PDF cards live in features/images.js, links.js and pdf.js.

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
      // On a board others can write on, a video on the web waits for a press.
      preload: it.kind === 'remote' && othersWrite(api.openId()) ? 'none' : 'metadata',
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
  a.addEventListener('error', () => { time.textContent = fileMissing('Audio'); });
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

// ---------- pen colors (the Space pen) ----------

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
