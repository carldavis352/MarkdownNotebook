# Note format

What Markdown Notebook keeps in a notebook folder, exactly. Anything else that reads or writes the folder (Obsidian, a text editor, a script, a sync program) can rely on this. The format doesn't change without a way to read the old one.

## Notes

A note is a UTF-8 text file ending in `.md`, at its real path in the notebook folder: the note `Garden Journal/Spring planting.md` is that file. The app never keeps a note anywhere else, and never rewrites parts of a file it wasn't asked to change: line endings, spacing and anything it doesn't understand stay as they are.

A note may start with YAML frontmatter, its properties, between two `---` lines:

```markdown
---
title: Spring planting
tags: [garden, plans]
---

# Spring planting
```

Attachments (pictures, recordings, PDFs) are ordinary files, by default in `attachments/`. Folders and files whose names start with a dot belong to programs, not to the notes: the app doesn't show them as notes. Its own, `.layout`, is described under [Layouts](#layouts).

### Titles kept by an older install

A notebook made by the app Markdown Notebook replaces may have a `migration-meta.json` at its top. It maps each note's path to what that app showed for it, often for notes with no frontmatter at all:

```json
{
  "Garden Journal/seed-swap.md": { "subname": "Seed swap", "date": "", "theme": "", "tags": [], "starred": false }
}
```

The app reads it as a fallback, one property at a time: `subname` is the note's `title`, and `theme`, `tags`, `starred` and `date` are the properties of the same names. A property the note's own frontmatter has always wins, even when it is empty or `false`, so starring a note doesn't lose the title the file gives it. Notes are never rewritten to add frontmatter. When a note or folder is renamed or moved, its keys in the file follow it; when it is made private, they are removed, as the file itself isn't private (it is never shown to AI tools either); when a folder is deleted, the keys under it are removed; deleting a single note leaves its key, so the title comes back if the note is restored from history. A file over 4 MB, a file that isn't valid JSON, a link in its place, or a key that isn't a note path the app would accept is ignored, and the app never rewrites a file it couldn't read. The app never makes the file, and doesn't list it among the notebook's files.

## Blocks

A note can be split into **blocks**, which the **Blocks** view shows as separate cards. The split is written in the note itself, as Markdown comments, so the file stays one ordinary Markdown file that reads top to bottom anywhere.

```markdown
---
title: Bed board
---
# Bed board

<!-- block 2 -->

## North bed

<!-- block 3 -->

## South bed
```

That is three blocks: `# Bed board`, `## North bed` and `## South bed`.

- **The first block has no marker.** It is everything after the frontmatter (if any) up to the first marker. A note with one block, which is most notes, has no markers at all.
- **Each later block starts with a marker line,** `<!-- block N -->`, numbered from 2. The app writes one blank line before each marker and one after it. Those two blank lines belong to the format, not to the blocks; any more blank lines are part of the block next to them, and are kept.
- **A marker is the whole line,** starting at its first character. Spaces or tabs after it are allowed. A marker that is indented, or that is part of a longer line, is ordinary text.
- **Markers inside fenced code blocks** (between ` ``` ` or `~~~` lines) are code, not splits, so a note can show the format, as this one does. A fence that is never closed runs to the end of the note, as Markdown draws it.
- **Blocks are in file order, and the numbers don't matter.** A block is known by its place in the note. A note whose markers read 2, 2, 9 (edited by hand, say) is four blocks in that order. The app numbers the markers 2, 3, 4… again whenever it adds or removes a block, and changes nothing else when it does.
- **Frontmatter is outside every block.** Changing a block never changes the frontmatter, and the other way round.
- **Line endings:** lines may end in `\n` or, as Windows editors write them, `\r\n`. Markers are found either way, and a note keeps its own line endings: a block edited in the app and the markers it adds are written with the same kind as the rest of the file.

What the app does to the file:

| Action | Change to the file |
| --- | --- |
| Edit a block | Only that block's text is replaced; every other character stays as it was. The save is checked against that block's text alone, so a change made elsewhere to another block is kept. Text put into an empty block that sits right against a marker gets the blank lines the format needs, so it never runs into the marker. A block's text can't add a marker or frontmatter of its own; that is saved as a change to the whole note. |
| Add a block | `\n\n<!-- block N -->\n\n` and the new text are added at the end. An empty note is filled instead, with no marker. |
| Delete a block | The block and its marker go, and the markers left are renumbered. Deleting the first block takes the second block's marker with it, so the second block becomes the first. |

Version history keeps every version, as for any other change.

## Layouts

A note shown as a **freeform board** (Blocks view, ⠿ Freeform) keeps where its cards are in a file beside it, never in the note: `.layout/` at the top of the notebook, then the note's path with `.json` in place of `.md`.

```text
.layout/
├── Garden Journal/Bed board.json      for Garden Journal/Bed board.md
└── Tasks.json                         for Tasks.md
```

```json
{
  "view": "freeform",
  "blocks": {
    "0": { "x": 24, "y": 24, "w": 400, "h": 200, "fontSize": 16 },
    "1": { "x": 484, "y": 24, "w": 520, "h": 320, "fontSize": 18 }
  }
}
```

- `view` is `column` (the note's own order, top to bottom) or `freeform`.
- `blocks` gives each card's box, in pixels, by the block's place in the note: `"0"` is the first block. `fontSize` is the card's text size, 8 to 96. Boxes are at least 80 pixels each way.
- **No file means a column with no boxes,** which is where every note starts. A layout that says nothing else (a column with no boxes) removes its file.
- The app writes the file as JSON with two-space indents and a line break at the end, boxes in block order. Any other program may write it; the app tidies what it reads (numbers rounded and kept in range, anything else left out). A file bigger than 2 MB is not read.
- Only `.json` files belong in `.layout`. Version history and Google Drive sync take only those, up to 2 MB each, and nothing in it whose name starts with a dot; the Google Drive panel lists anything else there as skipped.
- A note `A.md` and a folder named `A.json` beside it would both use `.layout/A.json`. The app never lets one remove the other: the note's layout is then not saved, and a layout that can't move to its new place stays where it was.

Other editors change notes without knowing about layouts, so a note and its layout can disagree. That only ever moves a card:

| The note and its layout disagree | What happens |
| --- | --- |
| A block has no box (it was added in another editor) | It gets a 400 × 200 box below every arranged card, so it is never hidden under one. |
| A box is for a block that isn't there | It is ignored, and left out the next time the layout is saved. |
| A block is deleted in the app | Its box goes, and the boxes below move up a place with their blocks. |
| The file can't be read | The note is a column. A broken layout is never a reason a note won't open. |

The first time any card is moved or sized, every card on the board gets a box where it is drawn, so moving one card never moves another.

The layout follows its note: renaming, moving or deleting a note or a folder in the app does the same to its layouts. Version history keeps `.layout` with the notes, and Google Drive sync copies it (it is the one dot-folder that syncs), both within the limits above.
