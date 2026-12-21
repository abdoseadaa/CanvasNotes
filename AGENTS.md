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
- Space interaction modules: `space-snap.js` (snapping and rect helpers), `space-minimap.js`, `tints.js` (card colors: `it.color` and `applyTint`, shared with Tidy) and `strokes.js` (stroke rendering for pen, highlighter and pressure widths, the eraser hit test and the pen tool picker). Space selection is a set of ids; cards can carry `it.locked`.
- Hooks for features:
  - `tidyTopHooks` in `tidy.js` (things above the first row, such as covers).
  - `f.cnSelTools` on a Space card frame: buttons shown in the selection toolbar when that card is selected alone.
  - `registerInsert()` in `api.js` adds entries to the `/` menu and the Space "More" menu.
  - `registerItemActions(fn)` in `api.js`: `fn(items, { mode, board })` returns menu entries for those items. Space shows them behind the sparkles button in the selection bar, Tidy in each block's menu.
  - `registerSettingsRow(fn)` in `api.js`: `fn(close)` returns a row for the Settings panel.
  - `toast(text, ms, { label, onClick })` shows an action button.
  - `api.deleteBoard(id)` moves a board to the trash and emits `board:trashed`.
  - `featureCtx.closeToTray` and `keepAlive` in `main.js` let the window close without quitting.
- Feature IPC channels in use: `x:search:*`, `x:export:*`, `x:templates:*`, `x:trash:*`, `x:quick:*`, `x:tray:*`, `x:link:*`, `x:snip:*`, `x:media:*`, `x:update:*` and `x:ai:*`.
- **AI tasks** (`main/ai-tasks/*.js`, loaded automatically; `_shared.js` has the schemas and cleaners). Each file exports `tasks`: `{ name: { feature: { key, label, hint, order }, system, schema, clean(data, options, text), image, maxTokens } }`. `feature` gives the task an on/off switch in AI settings; tasks may share one by naming its key (`feature: 'key'`). `system` and `schema` can be functions of `options`. Check `options` there: it comes from the page. Schemas must list every property in `required` with `additionalProperties: false` (use `obj`, `arr`, `str`). `clean` must bound and validate the model's answer, and throws `AiError` with a message for the user.
- **AI in the page** (`src/js/ai-core.js`): `registerAiAction()` adds an entry to the AI menus (blocks, selected text, Space selection); `runOnItems()` runs a task on items and puts the result on the board; `runAi(task, { text, options })` just returns the result. Also `holdItems`, `place`, `buildItems`, `undoToast`, `aiFeatureOn`, `ensureAi`. Use these instead of calling `x:ai:run` yourself, so settings, limits, errors and undo behave the same everywhere.
- Main-process features can call `ctx.ai.run(task, { text, options })`.
- Menu entries (`openMenu`) can have `children: () => entries` for a submenu.
- AI (`main/features/ai.js`, `src/js/features/ai.js`): provider calls and API keys stay in the main process. Keys are encrypted with `safeStorage` in `userData\ai`. When running from source, a `.env` file in the project (`ANTHROPIC_API_KEY=...`, `OPENAI_API_KEY=...`) supplies keys for testing; the installed app never reads it, and `.env` is git-ignored. Every call is metered against the monthly limit.
- Other modules: `dom.js` (the `h()` element builder, `autosize`, `focusTA`, `iconBtn`), `icons.js` (`icon(name, size)` with Lucide names), `ui.js` (`toast`, `openMenu`, `promptLink`, `pickFiles`), `media.js`, `recorder.js` and `slash.js`.

Both views show **the same `board.items` array**. Tidy uses array order. Space uses `x, y, w` (plus `z`, and `h` as measured). An item added in one view must make sense in the other: give new item types a reasonable look in both.

Every change must call `ctx.change()` (inside views and widgets) or `api.change()` (from features). That call saves the board and records undo.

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
