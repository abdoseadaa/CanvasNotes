// Sets the theme before the first paint. A plain script in <head>, because
// modules run too late. features/themes.js keeps what it reads up to date; the
// quick note window follows changes through the storage event.
(() => {
  const root = document.documentElement;
  const dark = window.matchMedia('(prefers-color-scheme: dark)');
  function paint() {
    let s = {};
    try { s = JSON.parse(localStorage.getItem('cn-theme')) || {}; } catch { /* plain light or dark */ }
    const theme = s.theme === 'light' || s.theme === 'dark' ? s.theme : dark.matches ? 'dark' : 'light';
    root.dataset.theme = theme;
    if (typeof s[theme] === 'string' && s[theme]) root.dataset.palette = s[theme];
    else delete root.dataset.palette;
  }
  paint();
  dark.addEventListener('change', paint);
  window.addEventListener('storage', (e) => { if (e.key === 'cn-theme') paint(); });
})();
