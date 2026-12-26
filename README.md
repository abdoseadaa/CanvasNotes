<img src="build/icon.png" width="88" alt="CanvasNotes icon">

# CanvasNotes

A Windows desktop app for notes that don't fit in a list. Every board has five views of the same content: **Tidy** keeps everything in rows like a page, **Space** puts it on a free canvas where anything can go anywhere, **Kanban** and **Calendar** show its to-dos in columns and by date, and **Draw** opens its drawings in a full editor.

![A product roadmap in Space: frames, sticky notes, shapes and arrows](docs/space-dark.png)

![Switching a board from Tidy to Space, drawing on it and searching across boards](docs/demo.gif)

## Watch it

| | | |
|---|---|---|
| [![Tutorial video: picking a theme](docs/video-tutorial.jpg)](https://github.com/abdoseadaa/CanvasNotes/releases/download/v2.6.2/CanvasNotes-tutorial.mp4) | [![Databases and charts video: the chart builder](docs/video-databases-charts.jpg)](https://github.com/abdoseadaa/CanvasNotes/releases/download/v2.6.2/CanvasNotes-databases-charts.mp4) | [![AI video: a sticker of a happy coffee cup](docs/video-ai.jpg)](https://github.com/abdoseadaa/CanvasNotes/releases/download/v2.6.2/CanvasNotes-ai.mp4) |
| **[Learn it in one minute](https://github.com/abdoseadaa/CanvasNotes/releases/download/v2.6.2/CanvasNotes-tutorial.mp4)**<br>0:58, no sound | **[Databases, charts and web pages](https://github.com/abdoseadaa/CanvasNotes/releases/download/v2.6.2/CanvasNotes-databases-charts.mp4)**<br>1:24, with music | **[AI in your notes](https://github.com/abdoseadaa/CanvasNotes/releases/download/v2.6.2/CanvasNotes-ai.mp4)**<br>1:12, with music |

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
- Table formulas: start a cell with `=`, for example `=[Price]*[Qty]` or `=SUM(B2:B8)`. References follow their cells when you sort, move, add or delete rows and columns. Add a sum, average or count under a column, and filter without deleting anything.
- Drawings: rectangles, diamonds, ellipses, arrows that stay attached to shapes, lines, pens, text, notes and pictures, in a hand-drawn or clean style. Every kind has its own settings: colors, fill, line style, sloppiness, edges, arrowheads, fonts, opacity and layers. Draw on a card in the page, open it in the full window, or use the Draw view. Hold the right mouse button to move around.
- Show a drawing anywhere: type `@` to mention one, or `/show a drawing` to put a live copy on another board. To-dos that mention a drawing show it on their Kanban card.
- Databases: give notes fields such as status, price, date, tags, links and pictures, and see the same rows as a table, a Kanban or a gallery. Each view keeps its own filters, sorting, hidden fields and totals. Open a row to write notes inside it, and turn a table into a database or back.
- Live lists: one list of rows from the databases on all your boards, such as every unpaid invoice. Edit a row there and it changes on its own board. Boards with a password are left out.
- Charts: 57 types in six groups, from columns, lines and donuts to heatmaps, funnels, timelines, flows and gauges. Add one anywhere with `/chart`, type or paste its numbers, or point it at a table, database or live list and it follows the rows. Types that don't fit your numbers are dimmed. AI can suggest the best one.
- Code blocks with the colors of Visual Studio Code, for about 70 languages. Paste code from an editor and it becomes a block by itself (one click keeps it as text), or type three backticks. The language is detected, with line numbers and a copy button when you want them.
- API requests: type `/request`, or `GET https://…` on an empty line, and press Send. Set parameters, headers, a token and a JSON, form or text body, and read the answer in color with its status, time and size. Paste a cURL command to fill it in, or copy one out. It works with servers on your own PC, and tokens are kept encrypted outside your notes.
- Requests that fill databases and charts: press Use data on an answer to turn it into a database or a chart. Send the request again to update the rows and numbers. Your own fields and notes stay.
- Send to Claude: select text, blocks or cards, or click a block's handle, and open Claude or Claude Code with them already in the input. Nothing is sent until you press Enter.
- Math: type `$$` to write an equation in LaTeX, with a live preview and a symbol palette.
- Sample data: insert a table of made-up people, prices and dates, or placeholder paragraphs. No AI needed.
- `@` links to other boards and `#tags`. Every page shows which boards link to it.
- Arabic, Hebrew and other right-to-left text lines up by itself, even next to English.
- Select several blocks in Tidy by dragging across them, `Shift`+clicking, or pressing `Ctrl+A` twice for the whole page. Then copy, cut, delete or run an AI action on them together. Copied blocks paste back in as blocks.
- Set how wide the page is in Tidy: the ruler button at the top shows a ruler with a handle on each side. The width is kept for each board, and you can use it on all of them.
- Put things beside the text in Tidy: drag a sticker or a picture out of its row to anywhere on the page. For other cards, choose **Move freely** in their menu, and **Put back in a row** to undo it. They stay with the text next to them.

![A database of invoices with their status and due dates, and a chart that follows it](docs/database-light.png)

![A live list of unpaid invoices from two boards, with their total](docs/live-list-light.png)

![The chart builder: every type in its group, with the chart and its settings](docs/chart-builder-dark.png)

![A table that calculates its totals, and a chart that follows it](docs/chart-light.png)

![A page in Tidy with stickers and a note beside the text, and the width ruler](docs/tidy-free-dark.png)

![React, C# and CSS code in the colors of Visual Studio Code](docs/code-dark.png)

**Collect**
- Paste or drop images, voice notes, videos and PDFs. Record voice notes in the app, and pick the microphone from the recording bar (it remembers your choice).
- Drop an HTML page on a board and it runs there: slides, a Claude artifact, a small tool. Drop a whole project folder or a zip too, such as the `dist` folder of a React or Vite app (after `npm run build`). It works without a server, can go full screen, and search finds its text. The page is copied into your library and can't reach your notes.
- Clip a web page with `/clip`: its full text, or an AI summary or key points, with the source and date.
- Embed a live web page, including Figma, Google Docs, CodePen, Spotify and Loom links. Pages load only when you ask, and can't reach your notes. Many sites don't allow embedding, and the app says so when that happens.
- YouTube and Vimeo links play inline. Other links become cards with the page's title, description and picture.
- Stickers: still, animated, and video with sound. Moving ones play three times and stop, then play again when you hover. Video stickers start muted, with a button for the sound. Import them (save one from WhatsApp with right-click first) or make your own: cut something out of a photo, add an outline and text, or trim a video. They stay in your collection, in groups, for every board.
- Image viewer with zoom, plus crop, rotate and captions that never change the original file.
- `Ctrl+Alt+S` snips part of the screen from any app and adds it to the open board.

![An HTML slide deck running inside a page of notes](docs/html-page-light.png)

| | |
|---|---|
| ![A picnic board with stickers on it, and the sticker collection open](docs/stickers-light.png) | ![Making a sticker: a cat cut out of a picture, with an outline and text](docs/sticker-maker-dark.png) |
| **Stickers** go on any board. The one with the sound button is a video. | **Make your own** from a picture or a video. |

**Arrange (Space)**
- Sticky notes, shapes, frames and arrows that follow the cards they connect.
- Connect cards by hovering over one and dragging from a dot beside it to another, or select several and press Connect. **Plain** turns an arrow into a simple gray line, and new ones keep the last style you used.
- Select several cards with `Shift`+drag or `Ctrl+A`, and move, color, lock, duplicate or delete them together. Cards snap to each other with guide lines.
- Pen, highlighter and eraser, with pressure on pen tablets.
- Tidy up layout lines up cards in a grid, or in a tree when arrows join them.
- Sound pins: pin a recording to a spot on the canvas and it plays when you zoom in, hover or click, getting quieter as you move away. Pins only play by themselves on boards where you turn that on.

**Plan**
- Give any to-do, paragraph or sticky note a due date, a time and a repeat. Windows reminds you while CanvasNotes is running.
- Kanban shows a board's to-dos as cards in columns. Drag a card to Done and it's ticked on the page too.
- Calendar shows everything with a due date by month or week, for one board or all of them. Drag to reschedule.
- Upcoming lists what's overdue, due today and due this week.
- Daily notes: one page per day, with a calendar, an optional template, and a click to carry over unfinished tasks.

| | |
|---|---|
| ![Launch to-dos in three columns, in the Mint theme](docs/kanban-mint.png) | ![A mind map about saving water in a garden, in Space](docs/mindmap-dark.png) |
| **Kanban**: the to-dos on a page, as cards. | **Brainstorm**: a mind map from one idea. |

**AI (optional, your own API key)**
- Turn notes into a checklist, bullet points or a table, or clean up their formatting. Each result is one change that `Ctrl+Z` undoes.
- Works on exactly what you pick: select part of a block's text and only that part changes, while the text around it stays as it was. With nothing selected, the action takes the whole block (in Tidy, a whole bullet list).
- Three ways in: the **AI** button at the start of the toolbar that appears over selected text, the AI section of a block's menu in Tidy, and the sparkles button on selected cards in Space, which also works on several cards at once.
- Read image copies the text out of a photo, screenshot or whiteboard, or describes the picture.
- Transcribe voice notes into text.
- Summarize a note or a whole board, continue writing, extract tasks with their dates, or describe what you want with **Ask AI** and check the answer before it touches the board.
- Rewrite (grammar, length, tone) and translate. Checklists, tables and cards keep their structure, and code, equations and formulas are left alone.
- Type `/image` or `/sticker` to generate one from a description, or turn a note into an illustration or a board cover. Claude draws it as shapes that stay sharp at any size; with an OpenAI key you can also make real pictures. Pick a style, a shape and how many to choose from, then ask for changes such as "make it blue". The estimated cost shows before you start.
- Type `/ai` to generate a table, a list or a few paragraphs, and let AI fill a table column from the rest of each row.
- **Ask my notes** answers a question from all your boards, with numbered links to the notes it used. **Ask past you** answers in your own voice, using only what you wrote before a date you choose.
- **Explain this** and **Argue with me** open beside your note: one makes it simpler, the other challenges it.
- Flashcards and quizzes from your notes, with your progress saved on the board. You can also write your own cards without AI.
- In Space, brainstorm a mind map from a card, or have loose cards grouped into named frames.
- **Note collision** brings two forgotten notes from different boards together and suggests something new. **Duplicates and conflicts** finds notes you wrote twice (on your PC, without AI) and can check related notes for dates or decisions that disagree. **Weekly recap** shows what changed and what's still open.
- Meeting notes: record a meeting or paste a transcript to get a summary, decisions and a task list.
- Voice and typed commands: hold `Ctrl+Shift+Space` and say "new board called Trip" or "add a checklist with milk and eggs". Anything that deletes, or sends notes to AI, asks first. Speaking needs an OpenAI key; typing commands doesn't.
- Works with Anthropic (Claude) or OpenAI. Set it up on the AI page (Settings → AI): paste your API key, then choose the model, effort and thinking, and turn each action on or off. Transcription always uses OpenAI, because Claude's API doesn't take audio, so it needs an OpenAI key even when Claude does the rest.
- Usage and estimated cost are tracked per month on the AI page, with a monthly limit you set. AI actions stop when the limit is reached.
- Keys are stored encrypted on your PC, and requests go straight from your PC to the provider. Nothing goes through a CanvasNotes server.

| | |
|---|---|
| ![Part of a note selected, with the AI menu open on the formatting bar](docs/ai-menu-dark.png) | ![The selected text turned into a checklist, with the line above it unchanged](docs/ai-checklist-dark.png) |
| Select the messy part of a note and pick **Turn into checklist**. | Only the selection becomes a checklist. The line above stays as it was. |

| | |
|---|---|
| ![Generating an image: four drawings of a campsite by a lake to choose from](docs/ai-image-dark.png) | ![Generating a sticker: four avocado stickers with a white outline](docs/ai-sticker-light.png) |
| **Generate an image**: describe it, then pick one or ask for a change. | **Generate a sticker**: it comes with a clear background. |

![A camping page with a generated cover and a generated sticker beside the packing list](docs/ai-page-light.png)

![Ask my notes answering a question about a trip, with a link to the note it used](docs/ask-midnight.png)

**Find and organize**
- `Ctrl+K` searches every board at once, including tables and tags, and runs commands.
- Folders, pinned boards, emoji or icon per board, and cover banners.
- Templates for planners, meeting notes, mood boards and more, or save your own.
- Trash keeps deleted boards for 30 days.
- Version history keeps earlier versions of every board for up to 90 days. Look at one, restore it, or copy it to a new board.
- Lock a board with a password to encrypt its notes on your PC. Its title, icon, images and recordings stay readable, and **a forgotten password can't be recovered**.
- Undo and redo for every change with `Ctrl+Z` and `Ctrl+Y`.
- Export a board as Markdown, PDF or PNG.
- Quick note from anywhere with `Ctrl+Alt+N`, and an optional tray icon.
- Light, dark and ten color themes, from warm Paper to true-black Blackout. Follow Windows with one theme for light and one for dark.
- Backgrounds behind the whole page: 20 drawn patterns, five made for each view, or your own picture. Set one for every board or just for one, and adjust how strong it is. Exports leave it out.
- One Settings page with tabs and a search box, including AI and the weekly recap.
- Sync your boards between your PCs, also after working offline: sign in with your email under Settings > Account on each one. Pictures, recordings and other files up to 100 MB each come along, and so do folders, stickers, templates, the theme and most settings. When two PCs change the same text, the later one stays and the other is kept for you to look at. Accounts are by invitation for now: anyone you share a board with can make one. Boards with a password don't sync. You can save a copy of everything the server has, or delete your account, on the same page.
- Share a board with people: invite them by email to edit or only view, and see their changes a few seconds later. They need CanvasNotes too. Change what someone can do or take them off at any time.
- React to anything on a shared board, like a note or a picture: 👍 ❤️ 😂 😮 😢 😡 🎉. Point at a reaction to see who it's from. People who can only view a board can react too.
- Or turn on a web link, and anyone with it can read the board in a browser, without the app. It follows your changes until you turn it off.
- Settings shows which version you're running, with a **Check for updates** link.

![Searching every board for "tables"](docs/search-dark.png)

![The ten color themes](docs/themes.png)

| | |
|---|---|
| ![A garden journal with a drawn pattern behind it, and the background picker](docs/background-picker-light.png) | ![A stargazing board in Space with planets and stars behind the cards](docs/background-dark.png) |
| **Backgrounds**: pick a pattern or your own picture. | They work in every view, light and dark. |

![The Settings page, open at Appearance](docs/settings-light.png)

## Shortcuts

| Keys | Action |
|---|---|
| `Ctrl+K` | Search and commands |
| `Ctrl+N` | New board |
| `Ctrl+1` to `Ctrl+5` | Tidy, Space, Kanban, Calendar, Draw |
| `Ctrl+J` | Ask my notes |
| `Ctrl+Shift+T` | Today's note |
| `Ctrl+Shift+D` | Set a due date |
| `Ctrl+Shift+Space` | Voice command (hold, or tap to start and stop) |
| `Ctrl+Z` / `Ctrl+Y` | Undo / redo |
| `Ctrl+\` | Show or hide the sidebar |
| `Ctrl+Alt+N` | Quick note, from any app |
| `Ctrl+Alt+S` | Screen snip, from any app |
| `/` | Insert menu (Tidy) |
| `Ctrl+A`, then `Ctrl+A` again | Select a block's text, then every block on the page (Tidy) |
| `Shift`+click, `Shift+↑` / `Shift+↓` | Select a range of blocks (Tidy) |
| `V` `T` `N` `C` `B` `S` `F` `A` `D` | Space tools: select, text, sticky, checklist, table, shape, frame, arrow, draw |

## Where your notes are saved

Everything saves on its own to `Documents\CanvasNotes Library`, as plain files you own (boards you lock with a password are encrypted):

- `boards\` has one `.json` file per board.
- `media\` has your images, voice notes, PDFs and video files.
- `history\` has earlier versions of your boards.
- `trash\` holds deleted boards for 30 days.

The sidebar has a button that opens this folder. If it's in OneDrive when you turn on sync, CanvasNotes offers to move it to your user folder, so that only one of the two syncs it.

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
