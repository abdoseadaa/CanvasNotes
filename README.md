# CanvasNotes

A Windows desktop app for notes. A board can hold text, headings, lists, checklists, sticky notes, images, video links, voice notes and drawings. Every board has two views of the same content:

- **Tidy** shows everything in rows, top to bottom, like a page.
- **Space** shows everything on a free canvas where you can put things anywhere.

## Install

Run `dist\CanvasNotes Setup 1.0.0.exe`. Windows may show a SmartScreen warning because the app isn't code-signed. Choose **More info**, then **Run anyway**.

## Where your notes are saved

`Documents\CanvasNotes Library`

- `boards\` has one `.json` file per board.
- `media\` has your images, voice notes and video files.

Everything saves on its own. The sidebar has a button that opens this folder.

## Using it

**Tidy**
- Type `/` on an empty line to insert anything.
- Shortcuts at the start of a line: `# ` heading, `## ` smaller heading, `- ` bullet, `> ` quote, `[] ` checklist.
- Drag the ⋮⋮ handle to reorder rows. Click it to change the style, duplicate the row or delete it.
- Paste a YouTube or Vimeo link on an empty line to turn it into a video.

**Space**
- Click anywhere to type. Drag the background to move around. Use Ctrl + scroll to zoom.
- Tools: `V` select, `T` text, `N` sticky note, `C` checklist, `I` image, `L` video link, `R` voice note, `D` draw.
- Drag a card to move it, or use its handle. Drag the bottom-right corner to resize it. Press `Del` to delete the selected card and `Ctrl+D` to duplicate it.

**Everywhere**
- Paste images with `Ctrl+V`, or drag in images, audio or video files.
- `Ctrl+N` new board · `Ctrl+1` Tidy · `Ctrl+2` Space · `Ctrl+\` show or hide the sidebar.

## Development

```
npm install
npm start          # run from source
npm run dist       # build the installer into dist\
```

The code is plain HTML, CSS and JavaScript modules in `src\`, with no build step. `main.js` is the Electron main process. It handles storage and the `app://` protocol, and `preload.js` is the bridge between the two.
