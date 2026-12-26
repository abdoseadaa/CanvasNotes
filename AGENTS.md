# Working on CanvasNotes

CanvasNotes is a Windows Electron app for boards of notes. The README covers what it does for users. This file covers how the code fits together, and the rules for working on it in parallel with other agents.

## Architecture

- `main.js`: the Electron main process. It handles storage IPC (boards and the library as JSON in `Documents\CanvasNotes Library`, media files in `media\`), serves the page from the `app://canvasnotes/` protocol (`/media/<file>` for media, `/vendor/lucide.js` for icons), sets the YouTube referrer, and flushes saves on close.
- `main/features/*.js`: **main-process feature modules**, loaded automatically. Each one exports `register(ctx)`. `ctx` provides `paths`, `getWindow()`, `send(channel, ...)`, `showWindow()`, `readJson`, `writeAtomic`, `isInside`, `validId`, the hook arrays `onWindowCreated` and `onBeforeQuit`, and `ctx.keepAlive = true` to keep the app running with no window. Use IPC channels named `x:<feature>:<action>`.
- `preload.js`: exposes `window.cn`. For features, use `window.cn.invoke('x:...', ...)`, `window.cn.on('x:...', cb)` and `window.cn.pathForFile(file)`. Don't add new named methods. Use the `x:` channels instead.
- `src/index.html` and `src/styles.css`: the page and its styles. Themes are CSS variables on `:root[data-theme=light|dark]`. Always use the variables (`--text`, `--bg`, `--card`, `--border-2`, `--accent` and the rest) so both themes work.
- `src/js/app.js`: the shell (sidebar, top bar, boards, theme, paste/drop, global keys, undo/redo). It fills in `api`.
- `src/js/api.js`: **the shared API**. It provides `api.board()`, `api.change()`, `api.openBoard(id, { reveal })`, `api.createBoard(opts)`, `api.loadBoard(id)`, `api.rerender()`, `api.insertItems(items)` and more; `registerCommand({ id, label, icon, keys, run })` for the command palette; `settings()` for app settings saved in the library; and `on`/`emit` events.
- `src/js/features/index.js`: **renderer feature modules**. Each one exports `setup()`. Add your import to the list.
- `src/js/model.js`: the data model. It has `newItem`, `newBoard`, `placeBelow`, `estimateH`, `parseVideo`, `strokePath`, `itemText(it)` (plain text of any item) and `itemTags(it)`.
- `src/js/rich.js`: the rich-text editor used by text blocks, sticky notes and checklist rows. They store a sanitized HTML subset in `html` and **always** keep plain `text` in sync, so read `text` (or `itemText`) unless you need formatting. If you change `text` yourself, you can leave `html` alone: html that no longer matches the text is ignored. Use `sanitizeHTML(html)` before showing stored html anywhere else. Board links are `<a data-board="id">`; clicking a #tag emits `tag:clicked` (tag, lower-cased, no '#').
- `src/js/widgets.js`: the content of each item type, shared by both views. `renderWidget(it, c)` returns an element that may also have `cnFocus(where)`, `cnTA` and `cnDestroy()`. `c` is `{ mode: 'tidy'|'space', change, remove }`.
- `src/js/tidy.js`: the Tidy view (rows, `/` menu, Markdown shortcuts, reordering).
- `src/js/tidy-select.js`: block selection in Tidy. Each block is its own editor, so a drag that leaves its first block selects whole blocks instead; also Shift+click, Shift+arrows and Ctrl+A (a second press selects the page). Selected blocks get a bar with AI, copy and delete; copies carry the items as `application/x-canvasnotes-blocks+json` so they paste back as blocks.
- `src/js/space.js`: the Space view (canvas, pan and zoom, toolbar, drag and resize, drawing).
- `src/js/history.js`: undo/redo. It snapshots `{title, items, extra}` after each `ctx.change()` once edits settle. **Anything you store on a board must live in `board.items` or `board.extra`**, or undo won't cover it. Never keep DOM nodes in board data.
- `src/js/objects.js` and `src/js/space-objects.js`: shapes, frames and arrows. `objects.js` renders them (shapes and frames also show in Tidy; Tidy skips arrows). `space-objects.js` runs their tools and watches the world with a MutationObserver, so arrows follow any card that moves or grows and a dragged frame carries what's inside it. Arrows store `from`/`to` as `{ id }` or `{ x, y }`; shapes and frames keep their set height in `height`.
- `src/js/space-connect.js`: the connection dots beside a hovered card, an overlay in screen pixels on the canvas (not in the world). The arrow is drawn by `connectFrom` in `space-objects.js`; `connect(cards)` there joins cards in a row. The style of new arrows is `settings().arrowStyle`.
- Space interaction modules: `space-snap.js` (snapping and rect helpers), `space-minimap.js`, `tints.js` (card colors: `it.color` and `applyTint`, shared with Tidy) and `strokes.js` (stroke rendering for pen, highlighter and pressure widths, the eraser hit test and the pen tool picker). Space selection is a set of ids; cards can carry `it.locked`.
- Hooks for features:
  - `tidyTopHooks` in `tidy.js` (things above the first row, such as covers).
  - `f.cnSelTools` on a Space card frame: buttons shown in the selection toolbar when that card is selected alone.
  - `registerInsert()` in `api.js` adds entries to the `/` menu and the Space "More" menu.
  - `registerItemActions(fn)` in `api.js`: `fn(items, { mode, board })` returns menu entries for those items. Space shows them behind the sparkles button in the selection bar, Tidy in each block's menu. `top: true` puts an entry first.
  - `registerSettings({ tab, id, title, hint, order, kw, render, find })` in `api.js` adds a section (a card with a header) to a tab of the Settings page; `kw` and `find` feed its search. `registerSettingsTab(id, { mount, find })` takes over a whole tab, as AI and Weekly recap do.
  - `toast(text, ms, { label, onClick })` shows an action button.
  - `viewIcon(mode)` in `api.js`: a board without an icon of its own shows the icon of its view, which its library entry keeps as `mode`.
  - `api.deleteBoard(id)` moves a board to the trash and emits `board:trashed`.
  - `featureCtx.closeToTray` and `keepAlive` in `main.js` let the window close without quitting.
- Feature IPC channels in use: `x:search:*`, `x:export:*`, `x:templates:*`, `x:trash:*`, `x:quick:*`, `x:tray:*`, `x:link:*`, `x:snip:*`, `x:media:*`, `x:update:*`, `x:ai:*`, `x:ask:*`, `x:backlinks:*`, `x:daily:*`, `x:lock:*`, `x:versions:*`, `x:reminders:*`, `x:insights:*`, `x:themes:*`, `x:embed:*`, `x:site:*`, `x:db:*`, `x:clip:*`, `x:draw:*`, `x:request:*`, `x:claude:*` and `x:sync:*`.
- **AI tasks** (`main/ai-tasks/*.js`, loaded automatically; `_shared.js` has the schemas and cleaners). Each file exports `tasks`: `{ name: { feature: { key, label, hint, order }, system, schema, clean(data, options, text), image, maxTokens } }`. `feature` gives the task an on/off switch in AI settings; tasks may share one by naming its key (`feature: 'key'`). `system` and `schema` can be functions of `options`. Check `options` there: it comes from the page. Schemas must list every property in `required` with `additionalProperties: false` (use `obj`, `arr`, `str`). `clean` must bound and validate the model's answer, and throws `AiError` with a message for the user.
- **AI in the page** (`src/js/ai-core.js`): `registerAiAction()` adds an entry to the AI menus (blocks, selected text, Space selection); `runOnItems()` runs a task on items and puts the result on the board; `runAi(task, { text, options })` just returns the result. Also `holdItems`, `place`, `buildItems`, `undoToast`, `aiFeatureOn`, `ensureAi`. Use these instead of calling `x:ai:run` yourself, so settings, limits, errors and undo behave the same everywhere.
- **Generated images and stickers** (`features/ai-pictures.js`): one dialog, two engines. A drawing is the `draw` task (`main/ai-tasks/draw.js`): the model writes SVG, and `main/svg-safe.js` rebuilds it from an allowlist. Never show or save model SVG that didn't go through it, and show it only through `<img>`. A picture comes from OpenAI through `x:ai:picture` (`main/ai-pictures.js` has the request, prices and models). Run `node tools/test-pictures.mjs` after changing any of these.
- Main-process features can call `ctx.ai.run(task, { text, options })`.
- Menu entries (`openMenu`) can have `children: () => entries` for a submenu.
- AI (`main/features/ai.js`, `src/js/features/ai.js`): provider calls and API keys stay in the main process. Keys are encrypted with `safeStorage` in `userData\ai`. When running from source, a `.env` file in the project (`ANTHROPIC_API_KEY=...`, `OPENAI_API_KEY=...`) supplies keys for testing; the installed app never reads it, and `.env` is git-ignored. Every call is metered against the monthly limit.
- Other modules: `dom.js` (the `h()` element builder, `autosize`, `focusTA`, `iconBtn`), `icons.js` (`icon(name, size)` with Lucide names), `ui.js` (`toast`, `openMenu`, `promptLink`, `pickFiles`), `media.js`, `recorder.js` and `slash.js`.

All views show **the same `board.items` array**. Tidy uses array order. Space uses `x, y, w` (plus `z`, and `h` as measured). An item added in one view must make sense in the other: give new item types a reasonable look in both.

Every change must call `ctx.change()` (inside views and widgets) or `api.change()` (from features). That call saves the board and records undo.

## Features added in 2.2

Everything here follows the rules above. The main parts, and what to watch for:

- **Boards on disk** (`main/board-store.js`, `ctx.boards`): the only code that may read, write or delete board files: `load(id)`, `save(board)`, `isLocked(id)`, `removeMedia(names)`. It keeps versions and encrypts locked boards. Run `node tools/test-protect.mjs` after changing it or `main/protect/`.
- **Locked boards**: `board.locked` is set on any board with a password. Never store or index its text outside the board. While it's locked `api.board()` is null and `api.loadBoard(id)` has no items. When `board:locked` fires, close anything that shows notes. Wrap long recordings in `keepUnlockedWhile(fn)` (`features/lock.js`).
- **Version history** (`features/versions.js`): a new item type needs a case in its `drawItem`.
- **Views**: `kanban.js` and `calendar.js` show the same `board.items`. All views are in `VIEWS` in `app.js`, and `api.mode()` is `tidy`, `space`, `kanban`, `calendar` or `draw`, so don't assume "not space" means Tidy.
- **Tasks and due dates**: `due-core.js` has the rules and no imports, because the main process loads it too. Change tasks with `setDue`, `setDone` and `moveTask`. `due.js` has the chip, the picker and changes across boards. Emit `tasks:changed` after changing a task from outside the view. `main/features/reminders.js` skips a row whose id is another row's `from` (it was carried over).
- **Tables**: a cell holds what was typed. Read it with `tableReader(it)` or `calcTable(it)`, and wrap changes to rows or columns in `restructure(it, fn)` so formulas follow. `formula.js` is the engine: `node tools/test-formulas.mjs`. Add to column menus through `tableColumnMenus`.
- **Code and math**: `features/code.js` is a transparent field over a colored copy, so token colors may change color only, never weight or size. Always render math with `renderTex(el, tex)`. AI must not rewrite either: check `hasVerbatim(items)`. Mark a block that is still rendering with `data-pending`, and exports wait for it.
- **Cards** (`cards.js`, `cards-model.js`): decks and quizzes.
- **Sound pins** (`features/sound-pins.js`): call `stopAll()` before playing or recording anything else. Autoplay is allowed only when `board.extra.soundPins.auto` equals the board's id.
- **AI writing** (`features/ai-write*.js`, `main/ai-tasks/write.js`): `runUnits()` changes text in place, piece by piece. `addNear`, `addOnTop` and `commit` place results without moving the page.
- **AI in Space** (`features/ai-space.js`, `space-layout.js`): mind maps, grouping and Tidy up layout. After `api.setMode('space')`, wait a few frames before changing the board, or the change has no undo step.
- **Ask, backlinks, daily notes**: `main/features/search.js` exports `shared`. Call `refresh()` first and skip records with `locked`. A daily note is known by `extra.daily`, never by its title.
- **Insights** (`main/features/insights.js`, `main/insights/similar.js`): reads boards from disk, so `flush()` first. Its index holds hashes only.
- **Charts**: see "Databases and charts" below. Themes can override `--chart-1` to `--chart-8`. The app computes every number; AI only picks the type and columns.
- **Anything fetched from an address a user or a page supplies** goes through `fetchPublic` in `main/net-public.js`. It refuses local addresses on every redirect.
- **Web clipper** (`features/clipper.js`, `clip-extract.js`, `main/features/clipper.js`): treat page text as untrusted, in the page and in prompts.
- **Embeds** (`features/embed.js`, `embed-url.js`, `main/features/embed.js`): sandboxed frames that load only on request, or when `it.autoload` is set (`it.auto`, on any item, means Space may place the card). Framed pages get no permissions except full screen, and their popups ask first. Don't add another `onBeforeRequest` on the default session: it would replace the one that keeps frames away from `app://`.
- `arrange.js` finds free room for new cards in Space, `height-grip.js` is the height handle in Tidy, and `web-prompt.js` is the address popover.
- **Voice** (`features/voice.js`, `voice-parse.js`, `main/ai-tasks/voice.js`): `resolveAction()` is the only place a command becomes something that runs. To add an action, change all three files. Commands ask first unless registered with `safe: true`.
- **Themes** (`palettes.js`, `src/css/themes.css`, which stays the last stylesheet): `data-palette` sits on top of `data-theme`. Text on `--accent` or `--danger` uses `--on-accent` or `--on-danger`, never white. Run `node tools/check-themes.mjs` after any color change.
- **Right-to-left text**: put `dir="auto"` on the element around user text, never on `.rt`, and use logical CSS next to it.
- **CSS class names are shared by every file.** Prefix yours (`dcal-`, `kb-`, `ver-`). Two features that both used `.cal-day` broke each other.
- More hooks: `registerBoardMenu(fn)` (a board's sidebar menu), `addSideLink()` in `side-links.js` (rows above the boards), `registerLineShortcut(fn)` (text typed on an empty Tidy line), `atHooks` in `rich.js` (the `@` menu), `widgetExtras` in `widgets.js`, `el.cnSelTools` on a widget, `c.leave(dir)` in Tidy widgets, `editBoard(id, fn)` in `other-board.js` (change a board that may not be open).
- Insert keywords (`kw`): the first word matches exactly in the `/` menu. Only Generate may start with `ai`.
- Restart the app after editing a module. `location.reload()` can keep the old copy.

## Features added in 2.3

- **Settings** (`features/settings.js`): one page, with the tabs in place of the sidebar (`#app.in-settings`). `openSettings(tab, opts)` opens it from anywhere: `general`, `look`, `editing`, `planning`, `privacy`, `ai`, `recap` or `about` (`features/about.js`). Don't make a separate settings page or popup. Full pages emit `page:close` when they close.
- **Backgrounds** (`backgrounds.js`, `features/backgrounds.js`): `#backdrop` sits behind `#view`. The choice is in `settings().background` for all boards and in `board.extra.background` for one, per view or for all of them. Space emits `space:view` on every pan and zoom so the pattern follows. PNG and PDF exports leave the background out. The patterns in `src/patterns/` are generated: edit `tools/pattern-art.mjs` and run `node tools/make-patterns.mjs`.
- **Code colors**: `code-worker.js` uses VS Code's grammars (`@shikijs/langs`, served from `/vendor/shiki-langs/`) through `vendor/textmate.js`, with highlight.js for detection, very long blocks and languages without a grammar. `vendor/textmate.js` and `css/code-colors.css` are generated by `node tools/make-highlighter.mjs`. `code-signs.js` decides whether pasted text is code and in which language: `node tools/test-code-signs.mjs`.
- **Stickers** (`stickers.js` has the vault and the player, `features/stickers.js` the board item and the panel, `features/sticker-maker.js` importing and the maker): the vault is `library.stickers`, and a board item carries its own copy, so removing one from the vault never changes a board. Animated pictures are decoded onto a canvas with `ImageDecoder`, because an `<img>` can't be stopped. Use `stickerStill(it)` wherever nothing may move. Call `hushStickers()` before playing or recording anything, and add to `beforeSound` what must stop when a sticker plays its sound.

## Page width and free cards in Tidy

- **Page width** (`features/page-width.js`): `board.extra.pageWidth` or `settings().pageWidth`, in pixels or `'full'`. It sets `--page-w` on `.tidy-scroll`. Anything that lines up with the page uses `max-width: calc(var(--page-w, 636px) + 144px)`, never a fixed width. The ruler shows when `settings().ruler` is on.
- **Free cards** (`tidy-free.js`): `it.free = { x, y, z }` lifts a card out of its row in Tidy. `x` counts from the middle of the page, `y` from the top of the row it belongs to. Its own row (`.blk-free`) stays with no height, just before that row, so a card moves with its text and the array order still makes sense elsewhere. Text, dividers, frames, arrows and sound pins always stay in rows. When you look for the block before or after another, use `flowItem()` in `tidy.js`, which skips free cards. Space, Kanban, exports and version previews ignore `it.free` and use the order.
- `c.free` tells a widget it is free, so a shape draws itself as a shape and not as a row.

## Databases and charts

- **Databases** (`db-model.js`): `{ type: 'db', title, fields, rows, views, view }`. A row is `{ id, v: { fieldId: value }, note }`. The model has no page code, because tests load it too: `node tools/test-db.mjs`. Read values with `valueText`, write typed text through `parseValue`, and change a field's kind only with `setFieldKind`. `db.js` draws the views, `db-kit.js` the cells and pickers, `db-record.js` the open row.
- **Live lists**: `{ type: 'dblist', all, from, views }` holds no rows. `db-source.js` joins databases by name (`resolveList(it)` gives the rows once) and writes edits back with `editBoard`. Never save those rows on the board that shows them, and never read a board with a password (`main/features/db.js` skips them). Only an export's copy of a board carries them, in `it.snap`.
- `db-print.js` (`dbPrint`, `dbTable`) is a database as a plain table, for exports, versions and copying.
- **Chart types** (`chart-types.js`, no imports): one entry per type with its group, sample and the columns it needs. To add a type: an entry there, its numbers in `buildModel` if its family doesn't cover it, and a painter in `chart-paint-axes.js` or `chart-paint-shapes.js`. Every painter must give hover spots (`K.finish(spots)`) and work with `K.bare` (thumbnails). Run `node tools/test-charts.mjs`.
- **Chart data** (`chart-data.js`): a chart with `table: null` has its own numbers in `data`; otherwise `table` is the id of a table, database or live list (`view` for one view of it) and `data` is the copy of the columns it uses. `chart-source.js` finds and follows the source. Numbers from a live list stay in memory: read them with `dataOf(it)`, never `it.data`. `fitConfig` moves choices to another type, `validConfig` checks them.
- **Builder** (`features/chart-builder.js`): `openBuilder(it, { source, view, config })` works on a copy and resolves with what to apply (`applyParts`, `chartFrom`). `chart-fields.js` is the settings form it shares with the quick panel, `chart-grid.js` the number grid.

## Imported pages

- **Pages** (`features/site.js`, `main/features/site.js`, `main/site/`): `{ type: 'site', file, entry, title, text, poster, height, view, autoload }`. Where one came from on this PC is kept in `userData\site-sources.json` (`main/site/sources.js`), never on the board. `pick.js` decides which files make up the page (a built folder, a zip, or one HTML file and what it uses) and refuses source code that isn't built. `zip.js` keeps them in **one uncompressed zip in the media folder**, so trash, versions and clean-up need nothing extra. Run `node tools/test-site.mjs` after changing either.
- Each import is served from `site://<file name>/`, an origin of its own, with no web server. Keep it that way: never serve imports from `app://canvasnotes`, never give their frames a preload, and never let `http:` into their policy (it would open the local network to them).
- On import the page opens once out of sight, in a separate session, for its title, text and picture (`look()`). `siteStill(it)` shows that picture wherever nothing may run: exports and versions.
- `body.drag-over` makes frames ignore the pointer during a drag, so files can be dropped on top of them.

## Drawings

- **A drawing** is `{ type: 'drawing', els, height, title, cam }`. `draw-core.js` is the model (elements, geometry, hand-drawn lines, hit tests, arrows that stick to shapes) and has no page code: `node tools/test-draw.mjs`. An element has `id, t, x, y, w, h, seed` and its own settings; `USES` in `draw-editor.js` says which settings each kind has. Older cards and Space ink hold `strokes`; read either with `elsOf(it)`, and call `toScene(it)` only when someone starts to edit. `isInk(it)` is true for ink without a frame.
- **Drawing it**: `draw-dom.js` (`drawingSvgNode`, `drawingFile`, `drawingPng`) for anything that shows a drawing. Pass `live: false` for files and paper, so colors are fixed instead of following the theme.
- **Editor** (`draw-editor.js`, settings in `draw-panel.js`): one editor for the card, the full window and the Draw view. It takes keys and the clipboard at the window, so a new global handler must ignore them when `body.dw-open` is set or the focus is inside `.dw`. Holding the right button moves the view; a still right-click opens the menu. Every finished step calls `api.commit()`, so each is one undo.
- **Cards** (`draw-card.js`): `drawingWidget`, the full window (`openDrawing(id)`), and `goToDrawing(boardId, id)`. `cam` is the part a card shows; `cam.hand` means someone chose it.
- **Draw view** (`draw-view.js`): the fifth view. A new drawing joins the board with its first element.
- **Shown elsewhere**: a mention is `<a data-board data-item>` in rich text; `{ type: 'drawref', board, item }` shows a drawing kept somewhere else and holds no copy (only exports do, in `it.snap`). `main/features/draw.js` lists and reads drawings of other boards and skips boards with a password. Emit `drawing:changed` ({ id, from }) after changing one.

## API requests

- **A request** is `{ type: 'request', title, method, url, headers, auth, bodyKind, body, fields, follow }`. `request-core.js` is the model, with cURL reading and writing, and has no page code: `node tools/test-request.mjs`. Parameters aren't stored: they are read from `url` and written back to it (`getParams`, `setParams`).
- **Tokens never go in the board.** A hidden header and `auth` hold `secret`, the id of a value that `main/features/request.js` keeps encrypted in `userData\requests`. Ids are never reused or deleted, so undo works. Text for exports, search, AI and versions comes from `requestHttp(it)` or `requestAsCode(it)`, which hide them; only "Copy as cURL" fills them in.
- **Sending** (`main/request/send.js`) is the one place that may reach localhost and the local network, because the person typed the address and pressed Send. Never send without that press, and never let AI, an import or a page call `x:request:send`.
- **Answers** stay in memory, by item id, and are cleared when a board locks. Show them as text or through `<img>` on a blob, never as HTML.
- **Answers as data**: `request-live.js` holds the answers. `request-rows.js` turns one into rows and columns (`listsIn`, `tableOf`) and fills a database (`linkDb`, `fillDb`); it has no page code: `node tools/test-request-rows.mjs`. `features/request-data.js` has the "Use data" menu, the dialog and what happens after each send.
- **A linked database** has `link: { request, list, key, map, gone, at }`, and rows that came from the answer have `k`, the value they are matched by. Filling only touches mapped fields, so own fields and notes stay. Only a complete 2xx answer may change anything.
- **A chart of a request** has the request's id in `table` and the list's key in `view`; `data` keeps the last numbers, so it still shows after a restart. The refresh buttons on databases and charts send the request, and count as a press of Send. Don't add sending on a timer or on open.

## Send to Claude

- `features/send-claude.js` turns items into Markdown and files (`forClaude`), `main/features/claude.js` (`x:claude:send`) opens Claude or Claude Code with the text in the input. It only fills the input: never add anything that sends it.
- The links carry text only. Longer text goes as a file, chat gets files through the clipboard, and Claude Code gets their paths. Files made for it are in the temp folder and are deleted after two days.
- Test runs get the link back and open nothing, unless `real: true` is passed.

## Sync

- The server is a repository of its own (Express, Joi, MongoDB); its README has the API. `main/features/sync.js` signs in, decides when to sync and holds the live connection. `main/sync/engine.js` decides what goes up and comes down, and has no Electron code. `src/js/sync-core.js` has the rules for comparing and merging, and no imports. `src/js/features/sync.js` is the Account page, the cloud in the top bar and the only place that merges into boards.
- Run `node tools/test-sync.mjs` after changing the rules or `sync-library.js`, and the server's `tests/app.test.ts` after changing the engine (`APP_DIR` points at this checkout): it runs three PCs with random work against a real database.
- **`board.sync`** is the mark of the copy a board file was last merged with. Never change, copy or remove it: without it an old copy of a file would look as if someone had undone the other PC's work. A copy of a board is a new board with a new id.
- **Give rows ids.** Items merge field by field, and lists merge row by row when every entry is an object with an `id`. Any other list or object is one value, and the later change wins. Something that's measured or cached on each PC doesn't belong on an item; `h` is the only exception (`LOCAL` in `sync-core.js`).
- **Rendering must not change a board** in a way that differs between PCs, or the two would answer each other forever.
- Changes from another PC redraw the open board, but not while someone types, drags, records, plays something or has a menu open (`busy()`). Long work of a new feature belongs in `keepUnlockedWhile(fn)`, which counts here too.
- They are no undo step. `api.mergeContent` puts them under every older step, so undo only takes back this PC's work.
- Boards with a password are never sent, and are deleted from the server when they get one. Tokens and AI keys aren't in boards.
- **Media files** (`main/sync/files.js`, no Electron code): a file never changes after it's made, so it's only sent or fetched. Files go in parts of 16 MB and are never read whole. Two go at a time, and one of the two lanes takes only small files. The bytes are in memory once per lane, so keep it that way. What is needed is every media name that a synced board or the library mentions, so write names as plain values (`file: 'abc-12f.png'`), never inside a longer text. A download is `<name>.sync.tmp` until its hash is checked. The server keeps the files in Vault. Until a file is here, show `fileMissing('Image')`; the open board is drawn again when it arrives. Run `node tools/test-sync-files.mjs` after changing it.
- **The library** syncs as a board of its own, `library-<account id>` (`src/js/sync-library.js`, no imports): folders, stickers, templates and each board's place in the sidebar are its items, shared settings its `extra`, and its mark is `lib.sync`. A new setting stays on its PC until you add it to `SHARED`; do that only when the same value makes sense on every PC. `lib.elsewhere` holds the places of boards this PC doesn't have; never clear it, or the others lose them.
- **The whole account** (`x:sync:export`, `x:sync:delete-code`, `x:sync:delete-account`): the export goes straight to the disk, never through memory. Deleting needs a code by email that is not a sign-in code. It only touches the server: boards on every PC stay.
- The library's folder can be moved (`userData\library-folder.json`), so always take it from `ctx.paths`.
- Test runs can use another server with `CANVASNOTES_SYNC_URL`.

## Sharing

- The server decides who may do what. What it last said is `m.shared` in the library entry of a board: `{ role: 'owner' | 'edit' | 'view', people, link, ... }`. Ask `src/js/shared-boards.js` (`sharedOf`, `isForeign`, `isViewOnly`, `othersWrite`) or `main/lib/shared-boards.js`, never the board file: others can write that one. `sharing:changed` is emitted when it changes.
- `features/share.js` is the Share dialog, the invitations and "Leave board". The calls are `x:sync:people`, `invite`, `person-role`, `person-remove`, `accept`, `decline`, `link-on` and `link-off`.
- **View only** (`view-only.js`): `#app.view-only`. It stops typing, pasting, dropping and dragging, and `app.js` puts the board back if something changes it anyway. A new control that writes needs hiding in `share.css`; a new way to change boards needs a check with `isViewOnly(id)` (`editBoard`, `setDue` and the AI actions have it). The engine never sends a view-only board, whatever its file says.
- **Boards of someone else are untrusted.** Expect any value in any field: render without throwing (`brokenWidget` is the fallback) and never let one bad item stop other boards. On a board where `othersWrite(id)`, nothing loads, runs, plays or sends by itself. Someone else's board gives no notifications and never counts as a daily note.
- `ask-first.js` (`askFirst`) is the question before something others could have set up. Only a real press counts as yes.
- **Tokens of requests** belong to the origin they were typed for (`main/request/secrets.js`). Another origin asks first, and only `x:request:bind` after a yes ties them to it.
- **Read-only web links** (`main/sync/pages.js`, `features/export-page.js` `renderWeb`): the owner's app makes the page and sends it; the server never sees more than HTML and the files it names. A page has no script, and everything of other boards is left out (`copyForWeb` in `features/export.js`): live lists, charts of them, and drawings kept elsewhere. A new item type needs a look there.
- **Reactions** (`features/reactions.js`, `reactions-core.js`, `css/reactions.css`): on boards that more than one person has. They live on the server (`x:sync:reactions`, `x:sync:react`; `x:sync:reacted` says there are new ones), never in the board, so viewers can react and nobody can react for someone else. The pills are added to `.blk` and `.sitem` elements from outside (`.rx`, always the last child); the views don't know them. A new kind needs adding in `KINDS` here and on the server. Run `node tools/test-reactions.mjs`.
- A frame that opens by itself has `data-auto`, so it doesn't hold back changes from others (`busy()` in `features/sync.js`).
- Run `node tools/test-shared.mjs` after changing any of these.

## App icon

- Every icon file (`build/icon.*`, `src/icon.*`, `src/icon-small.svg`) is generated: edit `tools/make-icon.cjs` and run `npx electron tools/make-icon.cjs`. Use `src/icon.ico` for windows and the tray, because it has its own drawing for each size.

## Style rules

- Plain ES modules with no build step and no frameworks. Use the `h()` builder and keep the existing code style.
- UI copy in sentence case, short, and without "please" or exclamation marks.
- Clean and minimal: no heavy shadows or gradients. Match the existing look, and check light and dark.
- Check user input. Never put untrusted text in `innerHTML`. If you render rich HTML, sanitize it against an allowlist.
- Keep the Content-Security-Policy in `index.html` tight. Widen it only as far as your feature needs, and leave a comment explaining why.

## Testing (required before you finish)

1. Run `npm start` to run from source. To test while other agents are working, use a throwaway library and your own port:
   `powershell -File tools\run-test.ps1 -Port <your port> -Name <your name> -Fresh` (run it in the background).
2. Drive it with `node tools\cdp.mjs <port> eval "<js>"`, `shot <file.png>` (then look at the image), `click x y`, `drag x1 y1 x2 y2`, `type "text"` or `key Enter [ctrl|shift]`. Coordinates are CSS pixels. Screenshots are 1.25× larger.
3. Look for `[page:error]` lines in the launcher's output.
4. For AI, switch to the cheap model and a low limit first: `window.cn.invoke('x:ai:setConfig', { model: { anthropic: 'claude-haiku-5-5' }, limit: 1 })`. `run-test.ps1` finds the API key in the main checkout's `.env`. Never open, print, copy or commit that file.
5. When you're done, close **only your own** test window. Find it by its command line containing your port: `Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | ? CommandLine -match 'remote-debugging-port=<port>\b' | % { Stop-Process -Id $_.ProcessId }` (never the bare number: it also turns up inside other windows' command lines). Never stop the user's installed `CanvasNotes.exe`.

## Working in parallel

Each agent works in its own git worktree and branch. The lead agent merges all the branches at the end.

- Stay inside your feature area. **Put new code in new files** (`src/js/features/<yours>.js`, `main/features/<yours>.js`, `src/css/<yours>.css` linked from `index.html`) wherever you can. When you have to touch a shared file (`space.js`, `tidy.js`, `widgets.js`, `app.js`, `styles.css`, `index.html`, `main.js`), keep the change small and local so merges stay easy.
- Commit to your branch with clear messages. Don't push or merge.
- A worktree has no `node_modules`. Link the main one: `cmd /c mklink /J node_modules C:\Users\abdos\OneDrive\Documents\CanvasNotes\node_modules`. If you need a new npm package, run `npm install <pkg>` in your worktree and commit `package.json` and `package-lock.json`. Prefer packages with no native code, and vendor browser files through the `/vendor/` route in `main.js`.
