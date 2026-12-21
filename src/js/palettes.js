// The color themes, in the order the picker shows them. Their colors are in
// src/css/themes.css under [data-palette="<id>"].

export const PALETTES = [
  { id: 'paper', label: 'Paper', theme: 'light' },
  { id: 'sepia', label: 'Sepia', theme: 'light' },
  { id: 'mint', label: 'Mint', theme: 'light' },
  { id: 'rose', label: 'Rose', theme: 'light' },
  { id: 'sky', label: 'Sky', theme: 'light' },
  { id: 'midnight', label: 'Midnight', theme: 'dark' },
  { id: 'forest', label: 'Forest', theme: 'dark' },
  { id: 'plum', label: 'Plum', theme: 'dark' },
  { id: 'slate', label: 'Slate', theme: 'dark' },
  { id: 'blackout', label: 'Blackout', theme: 'dark' },
];

/** The palette's id if it belongs to this theme (light or dark), otherwise ''. */
export const validPalette = (id, theme) => (PALETTES.some((p) => p.id === id && p.theme === theme) ? id : '');
