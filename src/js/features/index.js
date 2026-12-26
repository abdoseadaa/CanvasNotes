// Feature modules. Each one exports `setup()`, which runs once at startup
// after the app API is ready and before the first board opens.
// Add one import and one entry per feature; keep the list in this order.

const features = [
  import('./sidebar.js'),
  import('./boardlook.js'),
  import('./trash.js'),
  import('./quicknote.js'),
  import('./updater.js'),
  import('./search.js'),
  import('./export.js'),
  import('./templates.js'),
  import('./media.js'),
  import('./ai.js'),
  import('./ai-write.js'),
  import('./ai-generate.js'),
  import('./study.js'),
  import('./table-tools.js'),
  import('./ai-space.js'),
  import('./ask.js'),
  import('./meeting.js'),
  import('./backlinks.js'),
  import('./daily.js'),
  import('./views.js'),
  import('./drawings.js'),
  import('./reminders.js'),
  import('./code.js'),
  import('./math.js'),
  import('./versions.js'),
  import('./lock.js'),
  import('./ai-think.js'),
  import('./recap.js'),
  import('./chart.js'),
  import('./databases.js'),
  import('./clipper.js'),
  import('./embed.js'),
  import('./voice.js'),
  import('./sound-pins.js'),
  import('./themes.js'),
  import('./backgrounds.js'),
  import('./stickers.js'),
  import('./ai-pictures.js'),
  import('./page-width.js'),
  import('./site.js'),
  import('./request.js'),
  import('./request-data.js'),
  import('./send-claude.js'),
  import('./sync.js'),
  import('./share.js'),
  import('./reactions.js'),
  import('./about.js'),
  import('./settings.js'),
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
