'use strict';

// The first AI actions: format, bullet points, checklist, table, read image.
//
// Every file in this folder adds tasks; main/features/ai.js loads them all.
// See AGENTS.md ("AI tasks") for the shape of a task.

const { COMMON, INLINE, BLOCKS, TODO, TABLE, cleanBlocks, cleanTodo, cleanTable } = require('./_shared');

exports.tasks = {
  format: {
    feature: { key: 'format', label: 'Format', hint: 'Cleans up spacing, typos, headings and lists.', order: 10 },
    system: `${COMMON}\nReformat the note so it is clean and easy to read: fix spacing, capitalization, punctuation and `
      + 'obvious typos, and use headings, bullets and short paragraphs where they help. Keep the author\'s wording and every '
      + `piece of information; do not summarize or add commentary.\n${INLINE}`,
    schema: BLOCKS,
    clean: cleanBlocks,
  },
  todo: {
    feature: { key: 'todo', label: 'Turn into checklist', order: 11 },
    system: `${COMMON}\nTurn the note into a to-do checklist: one actionable task per item, short, starting with a verb `
      + 'where natural. Mark an item done only if the note says it is done. title is a short name for the list, or an '
      + 'empty string when there is no clear one.',
    schema: TODO,
    clean: cleanTodo,
  },
  points: {
    feature: { key: 'points', label: 'Turn into bullet points', order: 12 },
    system: `${COMMON}\nTurn the note into concise bullet points, one idea per bullet, keeping all the key information. `
      + `Start with one short h2 heading only when the note has an obvious topic. Every other block is a bullet.\n${INLINE}`,
    schema: BLOCKS,
    clean: cleanBlocks,
  },
  table: {
    feature: { key: 'table', label: 'Turn into table', order: 13 },
    system: `${COMMON}\nTurn the note into a table. Choose sensible columns from the content and put their names in `
      + 'columns. rows holds the data rows only; each row has exactly one cell per column, in the same order. Keep cells '
      + 'short and use an empty string for a missing value.',
    schema: TABLE,
    clean: cleanTable,
  },
  image: {
    feature: { key: 'image', label: 'Read image', hint: 'Copies the text in an image, or describes it.', order: 90 },
    image: true,
    system: `${COMMON}\nRead the image. If it contains text (a document, screenshot, slide, whiteboard or handwriting), `
      + 'transcribe that text faithfully and keep its structure with headings and bullets. Otherwise describe what the '
      + `image shows in two or three short sentences.\n${INLINE}`,
    schema: BLOCKS,
    clean: cleanBlocks,
  },
};
