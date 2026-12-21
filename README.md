# CanvasNotes

A Windows desktop app for notes that don't fit in a list. Every board has two views of the same content: **Tidy** keeps everything in rows like a page, and **Space** puts it on a free canvas where anything can go anywhere.

![A product roadmap in Space: frames, sticky notes, shapes and arrows](docs/space-dark.png)

![Switching a board from Tidy to Space, drawing on it and searching across boards](docs/demo.gif)

## Download

Get the latest installer from [Releases](https://github.com/abdoseadaa/CanvasNotes/releases/latest). Windows may show a SmartScreen warning because the app isn't code-signed: choose **More info**, then **Run anyway**.

The app updates itself. When a new version is ready, an **Update** button appears in the top bar.

## What's in it

| | |
|---|---|
| ![A trip plan in Tidy with a cover, a table and a checklist](docs/tidy-light.png) | ![The same trip plan in Space](docs/space-light.png) |
| **Tidy**: rows like a page, with `/` to insert anything and Markdown shortcuts. | **Space**: the same board on a canvas, with pan, zoom and a minimap. |

**Write**
- Rich text: bold, italic, underline, strikethrough, code, highlight, colors and links. Select text for the toolbar, or use `Ctrl+B`, `Ctrl+I`, `Ctrl+U` and `Ctrl+K`.
- Headings, bullets, quotes, checklists, sticky notes and dividers.
- Tables with text, number and checkbox columns, sorting and resizable columns. Paste cells straight from Excel or Google Sheets.
- `@` links to other boards and `#tags`.
- Select several blocks in Tidy by dragging across them, `Shift`+clicking, or pressing `Ctrl+A` twice for the whole page. Then copy, cut, delete or run an AI action on them together. Copied blocks paste back in as blocks.

**Collect**
- Paste or drop images, voice notes, videos and PDFs. Record voice notes in the app, and pick the microphone from the recording bar (it remembers your choice).
- YouTube and Vimeo links play inline. Other links become cards with the page's title, description and picture.
- Image viewer with zoom, plus crop, rotate and captions that never change the original file.
- `Ctrl+Alt+S` snips part of the screen from any app and adds it to the open board.

**Arrange (Space)**
- Sticky notes, shapes, frames and arrows that follow the cards they connect.
- Select several cards with `Shift`+drag or `Ctrl+A`, and move, color, lock, duplicate or delete them together. Cards snap to each other with guide lines.
- Pen, highlighter and eraser, with pressure on pen tablets.

**AI (optional, your own API key)**
- Turn notes into a checklist, bullet points or a table, or clean up their formatting. Each result is one change that `Ctrl+Z` undoes.
- Works on exactly what you pick: select part of a block's text and only that part changes, while the text around it stays as it was. With nothing selected, the action takes the whole block (in Tidy, a whole bullet list).
- Three ways in: the **AI** button at the start of the toolbar that appears over selected text, the AI section of a block's menu in Tidy, and the sparkles button on selected cards in Space, which also works on several cards at once.
- Read image copies the text out of a photo, screenshot or whiteboard, or describes the picture.
- Transcribe voice notes into text.
- Works with Anthropic (Claude) or OpenAI. Set it up on the AI page (Settings → AI): paste your API key, then choose the model, effort and thinking, and turn each action on or off. Transcription always uses OpenAI, because Claude's API doesn't take audio, so it needs an OpenAI key even when Claude does the rest.
- Usage and estimated cost are tracked per month on the AI page, with a monthly limit you set. AI actions stop when the limit is reached.
- Keys are stored encrypted on your PC, and requests go straight from your PC to the provider. Nothing goes through a CanvasNotes server.

| | |
|---|---|
| ![Part of a note selected, with the AI menu open on the formatting bar](docs/ai-menu-dark.png) | ![The selected text turned into a checklist, with the line above it unchanged](docs/ai-checklist-dark.png) |
| Select the messy part of a note and pick **Turn into checklist**. | Only the selection becomes a checklist. The line above stays as it was. |

**Find and organize**
- `Ctrl+K` searches every board at once, including tables and tags, and runs commands.
- Folders, pinned boards, emoji or icon per board, and cover banners.
- Templates for planners, meeting notes, mood boards and more, or save your own.
- Trash keeps deleted boards for 30 days.
- Undo and redo for every change with `Ctrl+Z` and `Ctrl+Y`.
- Export a board as Markdown, PDF or PNG.
- Quick note from anywhere with `Ctrl+Alt+N`, and an optional tray icon.
- Light and dark themes.
- Settings shows which version you're running, with a **Check for updates** link.

![Searching every board for "tables"](docs/search-dark.png)

## Shortcuts

| Keys | Action |
|---|---|
| `Ctrl+K` | Search and commands |
| `Ctrl+N` | New board |
| `Ctrl+1` / `Ctrl+2` | Tidy / Space |
| `Ctrl+Z` / `Ctrl+Y` | Undo / redo |
| `Ctrl+\` | Show or hide the sidebar |
| `Ctrl+Alt+N` | Quick note, from any app |
| `Ctrl+Alt+S` | Screen snip, from any app |
| `/` | Insert menu (Tidy) |
| `Ctrl+A`, then `Ctrl+A` again | Select a block's text, then every block on the page (Tidy) |
| `Shift`+click, `Shift+↑` / `Shift+↓` | Select a range of blocks (Tidy) |
| `V` `T` `N` `C` `B` `S` `F` `A` `D` | Space tools: select, text, sticky, checklist, table, shape, frame, arrow, draw |

## Where your notes are saved

Everything saves on its own to `Documents\CanvasNotes Library`, as plain files you own:

- `boards\` has one `.json` file per board.
- `media\` has your images, voice notes, PDFs and video files.
- `trash\` holds deleted boards for 30 days.

The sidebar has a button that opens this folder.

AI settings, your encrypted API keys and the usage log are kept apart from your notes, in the app's data folder (`%APPDATA%\CanvasNotes\ai`).

## Development

```
npm install
npm start          # run from source
npm run dist       # build the installer into dist\
npm run release    # build and publish a GitHub release
```

`npm run release` builds the installer, pushes the version tag, uploads the installer, its blockmap and `latest.yml` to a draft release, and publishes it last. It needs write access to the repository: a token in `GH_TOKEN`, or the GitHub sign-in Git already saved on the PC.

The code is plain HTML, CSS and JavaScript modules in `src\`, with no build step. `main.js` is the Electron main process, and `main\features\` holds its feature modules. [AGENTS.md](AGENTS.md) explains how the code fits together.
