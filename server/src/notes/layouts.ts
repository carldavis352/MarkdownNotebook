import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { writeFileAtomic } from './atomicWrite.js';
import { blockCount } from './blocks.js';
import { checkPath, isSameEntry, NotebookError, LAYOUT_FILE_MAX_BYTES, layoutFileOf, locateLayout } from './paths.js';

/**
 * Where a note's blocks sit on its freeform board, kept beside the note rather than in it:
 * `.layout/<the note's path, .json for .md>`, at the top of the notebook. The note itself has an
 * order and nothing else, so other editors never see any of this, and deleting the whole `.layout`
 * folder only puts every board back to a column. See docs/note-format.md.
 *
 *     { "view": "freeform", "blocks": { "0": { "x": 24, "y": 24, "w": 400, "h": 200, "fontSize": 16 } } }
 *
 * Boxes are known by the block's place in the note ("0" is the first block). Other editors change
 * notes without knowing about this file, so the two can disagree; that only ever moves a card:
 * a block without a box is put below the others, a box without a block is ignored, and it is
 * dropped the next time the layout is saved. A file that can't be read is the plain column, never
 * a reason a note won't open. Nothing here ever writes a note.
 */

export type LayoutView = 'column' | 'freeform';

export interface BlockBox {
  x: number;
  y: number;
  w: number;
  h: number;
  fontSize: number;
}

export interface NoteLayout {
  view: LayoutView;
  blocks: Record<string, BlockBox>;
}

export const DEFAULT_FONT_SIZE = 16;
export const MIN_BLOCK_SIZE = 80;
const MAX_COORD = 100_000;
const MAX_BLOCK_SIZE = 10_000;
const MIN_FONT_SIZE = 8;
const MAX_FONT_SIZE = 96;
/** More boxes than any note has blocks; a bigger file is not a layout. */
const MAX_BOXES = 10_000;

export const emptyLayout = (): NoteLayout => ({ view: 'column', blocks: {} });

function num(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.round(Math.min(max, Math.max(min, n)));
}

/** A box key: a whole number written plainly ("0", "12"), or null. */
function indexOf(key: string): number | null {
  if (key.length === 0 || key.length > 6 || (key.length > 1 && key[0] === '0')) return null;
  for (const ch of key) if (ch < '0' || ch > '9') return null;
  return Number(key);
}

/**
 * Anything, as a layout: unknown keys dropped, numbers rounded and kept in range, boxes in block
 * order. With `blocks`, boxes for blocks past the end of the note are dropped too.
 */
export function normalizeLayout(raw: unknown, blocks?: number): NoteLayout {
  const obj = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const layout = emptyLayout();
  if (obj['view'] === 'freeform') layout.view = 'freeform';
  const boxes = typeof obj['blocks'] === 'object' && obj['blocks'] !== null && !Array.isArray(obj['blocks']) ? (obj['blocks'] as Record<string, unknown>) : {};
  const keys = Object.keys(boxes)
    .slice(0, MAX_BOXES)
    .map((key) => ({ key, i: indexOf(key) }))
    .filter((e): e is { key: string; i: number } => e.i !== null && (blocks === undefined || e.i < blocks))
    .sort((a, b) => a.i - b.i);
  for (const { key, i } of keys) {
    const box = boxes[key];
    if (typeof box !== 'object' || box === null) continue;
    const b = box as Record<string, unknown>;
    layout.blocks[String(i)] = {
      x: num(b['x'], 0, MAX_COORD, 0),
      y: num(b['y'], 0, MAX_COORD, 0),
      w: num(b['w'], MIN_BLOCK_SIZE, MAX_BLOCK_SIZE, 400),
      h: num(b['h'], MIN_BLOCK_SIZE, MAX_BLOCK_SIZE, 200),
      fontSize: num(b['fontSize'], MIN_FONT_SIZE, MAX_FONT_SIZE, DEFAULT_FONT_SIZE),
    };
  }
  return layout;
}

const fileOf = (root: string, notePath: string): string => locateLayout(root, layoutFileOf(notePath), 'file');

/** A note's layout; the plain column when it has none, or its file can't be read or reached. */
export function readLayout(root: string, notePath: string): NoteLayout {
  try {
    // Opened once, so the size checked is the size of the file read.
    const fd = openSync(fileOf(root, notePath), 'r');
    try {
      if (fstatSync(fd).size > LAYOUT_FILE_MAX_BYTES) return emptyLayout();
      return normalizeLayout(JSON.parse(readFileSync(fd, 'utf8')));
    } finally {
      closeSync(fd);
    }
  } catch {
    return emptyLayout();
  }
}

/**
 * Save a note's layout, keeping boxes only for the blocks the note has now (`noteText`, read from
 * the file just before, not taken from the browser). A column with no boxes removes the file
 * instead, so `.layout` holds only notes that have an arrangement. Returns what was saved.
 */
export function writeLayout(root: string, notePath: string, noteText: string, raw: unknown): NoteLayout {
  const layout = normalizeLayout(raw, blockCount(noteText));
  const file = fileOf(root, notePath);
  if (layout.view === 'column' && Object.keys(layout.blocks).length === 0) {
    removeFile(file);
    return layout;
  }
  // A note `A.md` and a folder `A.json` would share `.layout/A.json`: the folder's layouts stay.
  if (kindOf(file) === 'folder') throw new NotebookError('CONFLICT', `The layout of "${notePath}" can't be saved: a folder of layouts is where it would go.`);
  try {
    // `fileOf` has checked the whole path, and that what exists of it is really in `.layout`.
    mkdirSync(dirname(file), { recursive: true });
    writeFileAtomic(file, `${JSON.stringify(layout, null, 2)}\n`);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOTDIR' || code === 'EEXIST' || code === 'EISDIR') {
      throw new NotebookError('CONFLICT', `The layout of "${notePath}" can't be saved: another note's layout is where its folder would go.`);
    }
    throw err;
  }
  return layout;
}

function kindOf(path: string): 'file' | 'folder' | null {
  const st = lstatSync(path, { throwIfNoEntry: false });
  return !st ? null : st.isDirectory() ? 'folder' : 'file';
}

// The folder watcher doesn't watch `.layout`, so nothing here registers with it. Never recursive:
// a note's layout file and a folder of layouts can have the same name (`A.json` for the note
// `A.md`, and for the folder `A.json`), and removing one must never take the other.
function removeFile(file: string): void {
  if (kindOf(file) === 'file') rmSync(file);
}

/*
 * The layout follows its note. These run after the note itself was moved or deleted, and never
 * fail that: a layout left behind costs an arrangement, never a note.
 */

export function deleteLayout(root: string, notePath: string): void {
  try {
    removeFile(fileOf(root, notePath));
  } catch {
    /* only an arrangement */
  }
}

/**
 * Move a layout file, or a folder of them. Something of the same kind already at the new place is
 * from a note or folder no longer there, and is replaced; something of the other kind belongs to
 * another note or folder, and stays (the moved arrangement is then left behind).
 */
function move(source: string, target: string, kind: 'file' | 'folder'): void {
  if (!isSameEntry(source, target)) {
    const there = kindOf(target);
    if (there && there !== kind) return;
    if (there === 'file') rmSync(target);
    // A folder of layouts at a folder's new place: the folder was not there, so neither are its notes.
    else if (there === 'folder') rmSync(target, { recursive: true });
  }
  if (kindOf(source) !== kind) return;
  mkdirSync(dirname(target), { recursive: true });
  renameSync(source, target);
}

export function moveLayout(root: string, from: string, to: string): void {
  try {
    move(fileOf(root, from), fileOf(root, to), 'file');
  } catch {
    /* only an arrangement */
  }
}

/** A folder renamed or moved: the layouts of every note in it go with it. */
export function moveLayoutFolder(root: string, from: string, to: string): void {
  try {
    checkPath(from, 'folder');
    checkPath(to, 'folder');
    move(locateLayout(root, from, 'folder'), locateLayout(root, to, 'folder'), 'folder');
  } catch {
    /* only an arrangement */
  }
}

export function deleteLayoutFolder(root: string, folder: string): void {
  try {
    const dir = locateLayout(root, folder, 'folder');
    if (kindOf(dir) === 'folder') rmSync(dir, { recursive: true });
  } catch {
    /* only an arrangement */
  }
}
