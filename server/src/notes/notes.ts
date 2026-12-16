import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { registerArrival, registerGone } from '../live/writeRegistry.js';
import { writeFileAtomic } from './atomicWrite.js';
import { noteShape, parseBlocks, spliceBlock } from './blocks.js';
import { isSameEntry, locate, NotebookError, parentOf, recheck } from './paths.js';

/**
 * Notes: `.md` files in the notebook, read and written as they are. The server never rewrites a
 * note's text beyond what was sent (a whole note, or one block put back in place), so frontmatter,
 * line endings and anything else in the file survive every save byte for byte.
 *
 * Saving is conditional. A note is read with a `hash` of its text, and a save must send that hash
 * back: if the file changed in the meantime (another editor, another browser tab, a sync client),
 * the save is refused with CONFLICT instead of overwriting the newer text.
 */

export interface Note {
  /** Notebook-relative, with forward slashes and the `.md` extension. */
  path: string;
  content: string;
  /** Fingerprint of `content`; a save sends it back as `baseHash`. */
  hash: string;
  modifiedMs: number;
}

export const hashOf = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 20);

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

function noteAt(path: string, full: string): Note {
  const content = readFileSync(full, 'utf8');
  return { path, content, hash: hashOf(content), modifiedMs: statSync(full).mtimeMs };
}

function existingNote(root: string, path: string): string {
  const full = locate(root, path, 'note');
  if (!isFile(full)) throw new NotebookError('NOT_FOUND', `There is no note "${path}".`);
  return full;
}

/** A folder that must already be there, for a note to go in. */
function existingFolder(root: string, folder: string): string {
  const full = locate(root, folder, 'folder', { allowRoot: true });
  if (!statSync(full, { throwIfNoEntry: false })?.isDirectory()) throw new NotebookError('NOT_FOUND', `There is no folder "${folder}".`);
  return full;
}

export function readNote(root: string, path: string): Note {
  return noteAt(path, existingNote(root, path));
}

/**
 * Make a new note. Its folder must exist, unless `makeFolders` says to make whatever is missing;
 * an existing note is never replaced.
 */
export function createNote(root: string, path: string, content = '', { makeFolders = false } = {}): Note {
  const full = locate(root, path, 'note');
  if (makeFolders) {
    // `locate` has confirmed the whole path stays in the notebook, links included.
    const parent = parentOf(path);
    if (parent) {
      const dir = locate(root, parent, 'folder');
      if (!existsSync(dir)) registerArrival(dir);
      mkdirSync(dir, { recursive: true });
    }
  }
  existingFolder(root, parentOf(path));
  if (existsSync(full)) throw new NotebookError('EXISTS', `"${path}" already exists.`);
  writeFileAtomic(full, content);
  return noteAt(path, full);
}

/**
 * Replace a note's text, if it is still the text the caller read (`baseHash`). A save that changes
 * nothing succeeds whatever its hash: it cannot lose anyone's work.
 */
export function saveNote(root: string, path: string, content: string, baseHash: string): Note {
  const full = existingNote(root, path);
  const current = readFileSync(full, 'utf8');
  if (current === content) return noteAt(path, full);
  if (hashOf(current) !== baseHash) {
    throw new NotebookError('CONFLICT', `"${path}" changed since it was opened.`, { hash: hashOf(current) });
  }
  writeFileAtomic(full, content);
  return noteAt(path, full);
}

/**
 * Replace one block of a note (see blocks.ts), if that block is still the text the caller started
 * from (`base`). Only that block is compared: a change made elsewhere meanwhile to another block, or
 * to the frontmatter (another editor, an AI assistant adding to the note, a sync), is kept, and the
 * answer is the whole note as now saved, with it. A block that is gone or reads otherwise is a
 * CONFLICT, with the file's hash for "keep mine".
 *
 * The file is read, the block spliced in and the result written in one synchronous step, so no
 * other synchronous save in this server (a note or block save, an AI app's write) can come between
 * the read and the write and be lost: each splices into what the one before it wrote. A save that
 * changes nothing succeeds whatever `base`.
 *
 * The result is read back before it is written: the new text must stay that one block, so text
 * with a marker of its own, or `---` lines that would turn block 1 into frontmatter, is refused
 * (BAD_REQUEST) rather than changing the rest of the note.
 */
export function saveBlock(root: string, path: string, index: number, content: string, base: string): Note {
  const full = existingNote(root, path);
  const current = readFileSync(full, 'utf8');
  const block = Number.isSafeInteger(index) && index >= 0 ? parseBlocks(current)[index] : undefined;
  if (block?.content === content) return noteAt(path, full);
  if (!block || block.content !== base) {
    throw new NotebookError('CONFLICT', `This part of "${path}" changed since it was opened.`, { hash: hashOf(current) });
  }
  const next = spliceBlock(current, block, content);
  // The text must stay one block, in place: no markers of its own (that is a split, saved as a
  // whole note), no frontmatter made from block 1, nothing else of the note changed.
  const was = noteShape(current);
  const now = noteShape(next);
  if (now.frontmatter !== was.frontmatter || now.blocks.length !== was.blocks.length || now.blocks.some((text, i) => text !== (i === index ? content : was.blocks[i]))) {
    throw new NotebookError('BAD_REQUEST', 'That text would change more of the note than its own block. Save the whole note instead.');
  }
  writeFileAtomic(full, next);
  return noteAt(path, full);
}

export function deleteNote(root: string, path: string): void {
  const full = existingNote(root, path);
  registerGone(full);
  rmSync(full);
}

/**
 * Rename a note, move it to another folder, or both. The text is not touched. The destination
 * folder must exist, and nothing may be there already; changing only the case of a name is fine.
 */
export function moveNote(root: string, from: string, to: string): Note {
  const source = existingNote(root, from);
  const target = locate(root, to, 'note');
  existingFolder(root, parentOf(to));
  if (from === to) return noteAt(to, source);
  if (existsSync(target) && !isSameEntry(source, target)) throw new NotebookError('EXISTS', `"${to}" already exists.`);
  mkdirSync(dirname(target), { recursive: true });
  recheck(root, from, source, 'note');
  recheck(root, to, target, 'note');
  registerGone(source);
  registerArrival(target);
  renameSync(source, target);
  return noteAt(to, target);
}

/** A note name that is free in `folder`: `Untitled.md`, `Untitled 2.md`, … */
export function freeNoteName(root: string, folder: string, base = 'Untitled'): string {
  const dir = existingFolder(root, folder);
  for (let i = 1; ; i++) {
    const name = i === 1 ? `${base}.md` : `${base} ${i}.md`;
    if (!existsSync(`${dir}/${name}`)) return folder ? `${folder}/${name}` : name;
  }
}
