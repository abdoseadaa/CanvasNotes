// Feature modules. Each one exports `setup()`, which runs once at startup
// after the app API is ready and before the first board opens.
// Add one import and one entry per feature; keep the list in this order.

const features = [
  // e.g. import('./search.js'),
  import('./sidebar.js'),
  import('./boardlook.js'),
  import('./trash.js'),
  import('./quicknote.js'),
];

export async function loadFeatures() {
  for (const p of features) {
    try {
      const mod = await p;
      if (mod && typeof mod.setup === 'function') await mod.setup();
    } catch (err) {
      console.error('Feature failed to load', err);
    }
  }
}
