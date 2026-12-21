'use strict';

// Themes in the main process: the window takes the saved light or dark setting
// and the theme's own background before its page loads, so nothing flashes.
//   x:themes:set ({ theme, light, dark })   the page changed the theme
//                                         (theme:set in main.js sets light or dark)

const fs = require('fs');
const path = require('path');
const { ipcMain, nativeTheme } = require('electron');

const PLAIN = { light: { '--bg': '#ffffff', '--card': '#ffffff' }, dark: { '--bg': '#191919', '--card': '#232323' } };

function clean(theme, palettes) {
  const id = (v) => (typeof v === 'string' && /^[a-z]{1,20}$/.test(v) ? v : '');
  const p = palettes && typeof palettes === 'object' ? palettes : {};
  return { theme: ['light', 'dark'].includes(theme) ? theme : 'system', light: id(p.light), dark: id(p.dark) };
}

function register(ctx) {
  const { LIB, SRC } = ctx.paths;
  let css = '';
  let now = clean();
  try { css = fs.readFileSync(path.join(SRC, 'css', 'themes.css'), 'utf8'); } catch (err) { console.error(err); }
  try {
    const lib = JSON.parse(fs.readFileSync(path.join(LIB, 'library.json'), 'utf8'));
    now = clean(lib.theme, lib.palettes);
  } catch { /* first start */ }
  nativeTheme.themeSource = now.theme;

  /** '--bg' or '--card' of the theme in use, as a hex color. */
  ctx.themeColor = (name) => {
    const theme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
    const id = now[theme];
    const block = id && new RegExp(`:root\\[data-palette="${id}"\\][^{]*\\{([^}]*)\\}`).exec(css);
    const m = block && new RegExp(`${name}:\\s*(#[0-9a-f]{6})\\b`, 'i').exec(block[1]);
    return m ? m[1] : PLAIN[theme][name];
  };

  const paintWindow = () => {
    const w = ctx.getWindow();
    if (w && !w.isDestroyed()) w.setBackgroundColor(ctx.themeColor('--bg'));
  };
  nativeTheme.on('updated', paintWindow);
  ipcMain.handle('x:themes:set', (_e, s) => {
    now = clean(s && s.theme, s);
    paintWindow();
  });
}

module.exports = { register };
