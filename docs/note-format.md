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

Attachments (pictures, recordings, PDFs) are ordinary files, by default in `attachments/`. Folders and files whose names start with a dot belong to programs, not to the notes: the app doesn't show them as notes, and its own are listed below.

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
- **Line endings:** markers are recognised in notes with `\n` line endings. A note with Windows (`\r\n`) line endings is read as one block.

What the app does to the file:

| Action | Change to the file |
| --- | --- |
| Edit a block | Only that block's text is replaced; every other character stays as it was. |
| Add a block | `\n\n<!-- block N -->\n\n` and the new text are added at the end. An empty note is filled instead, with no marker. |
| Delete a block | The block and its marker go, and the markers left are renumbered. Deleting the first block takes the second block's marker with it, so the second block becomes the first. |

Version history keeps every version, as for any other change.
