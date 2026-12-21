// Screen snip overlay: shows the screenshot and lets you drag a rectangle.
// Coordinates sent back are CSS pixels (DIPs) relative to this display.
(() => {
  const shot = document.getElementById('shot');
  const sel = document.getElementById('sel');
  const size = document.getElementById('size');
  let scale = 1;
  let start = null;
  let rect = null;

  window.snip.onInit(({ bytes, scale: s }) => {
    scale = s || 1;
    shot.src = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
  });

  function draw(x, y) {
    const x1 = Math.max(0, Math.min(start.x, x));
    const y1 = Math.max(0, Math.min(start.y, y));
    const x2 = Math.min(innerWidth, Math.max(start.x, x));
    const y2 = Math.min(innerHeight, Math.max(start.y, y));
    rect = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    Object.assign(sel.style, { left: `${x1}px`, top: `${y1}px`, width: `${rect.w}px`, height: `${rect.h}px` });
    sel.classList.toggle('low', y1 < 30);
    size.textContent = `${Math.round(rect.w * scale)} × ${Math.round(rect.h * scale)}`;
  }

  window.addEventListener('pointerdown', (e) => {
    if (e.button === 2) { window.snip.cancel(); return; }
    if (e.button !== 0) return;
    e.preventDefault();
    document.body.setPointerCapture?.(e.pointerId);
    start = { x: e.clientX, y: e.clientY };
    document.body.classList.add('selecting');
    sel.hidden = false;
    draw(e.clientX, e.clientY);
  });
  window.addEventListener('pointermove', (e) => { if (start) draw(e.clientX, e.clientY); });
  window.addEventListener('pointerup', (e) => {
    if (!start || e.button !== 0) return;
    draw(e.clientX, e.clientY);
    start = null;
    if (rect && rect.w >= 3 && rect.h >= 3) {
      window.snip.select(rect);
    } else {
      // A click without a drag: start over.
      sel.hidden = true;
      document.body.classList.remove('selecting');
    }
  });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.snip.cancel(); });
  window.addEventListener('contextmenu', (e) => e.preventDefault());
})();
