// Icons come from the Lucide library (loaded as a plain script before the app).
const L = window.lucide;
const toPascal = (n) => n.replace(/(^|-)([a-z0-9])/g, (_m, _d, c) => c.toUpperCase());

export function icon(name, size = 18) {
  const node = L && L.icons && (L.icons[toPascal(name)] || L.icons[name]);
  if (!node) {
    console.warn('Missing icon:', name);
    const s = document.createElement('span');
    s.className = 'ic';
    s.style.width = s.style.height = `${size}px`;
    return s;
  }
  const el = L.createElement(node);
  el.setAttribute('width', String(size));
  el.setAttribute('height', String(size));
  el.setAttribute('aria-hidden', 'true');
  el.classList.add('ic');
  return el;
}
