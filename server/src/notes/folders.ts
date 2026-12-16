import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { registerArrival, registerTree } from '../live/writeRegistry.js';
import { MIGRATION_META_FILE } from './migration-meta.js';
import { isSameEntry, locate, nameProblem, NotebookError, parentOf, recheck } from './paths.js';

/**
 * Folders, and the tree of folders and notes the sidebar shows. The tree is read from the disk
 * each time, so a folder made in Explorer or another editor simply appears.
 */

export interface TreeNote {
  type: 'note';
  /** Notebook-relative path, with `.md`. */
  path: string;
  /** The file name without `.md`. */
  name: string;
  modifiedMs: number;
  createdMs: number;
  /** The `title` property, when the tree is read with each note's properties (see note-meta.ts). */
  title?: string;
  /** `starred: true` in the note's properties. */
  starred?: boolean;
  /** The `theme` property (a line about what the note is about), as for `title`. */
  theme?: string;
}

export interface TreeFolder {
  type: 'folder';
  /** Notebook-relative path; `''` for the notebook itself. */
  path: string;
  name: string;
  children: TreeNode[];
  /** Files in this folder that are not notes (pictures, PDFs), which the tree does not list. */
  otherFiles: number;
}

export type TreeNode = TreeFolder | TreeNote;

const byName = (a: TreeNode, b: TreeNode): number =>
  a.type !== b.type ? (a.type === 'folder' ? -1 : 1) : a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

/** Told about each note as the tree is read, with its size and where it is on disk. */
export type NoteVisitor = (note: TreeNote, size: number, full: string) => void;

function walk(dir: string, path: string, name: string, hidden: Set<string>, visit?: NoteVisitor): TreeFolder {
  const folder: TreeFolder = { type: 'folder', path, name, children: [], otherFiles: 0 };
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    // Tool folders (.git, .obsidian), hidden files and half-written temporary files.
    if (entry.name.startsWith('.')) continue;
    const child = path ? `${path}/${entry.name}` : entry.name;
    // Links are not followed: one could lead out of the notebook, or round in a circle.
    if (entry.isDirectory()) {
      if (nameProblem(entry.name) || hidden.has(child)) continue;
      folder.children.push(walk(join(dir, entry.name), child, entry.name, hidden, visit));
    } else if (entry.isFile()) {
      if (!/\.md$/i.test(entry.name) || nameProblem(entry.name)) {
        // An older install's titles (notes/migration-meta.ts) are not one of the files it lists.
        if (child !== MIGRATION_META_FILE) folder.otherFiles++;
        continue;
      }
      const full = join(dir, entry.name);
      const stat = statSync(full, { throwIfNoEntry: false });
      if (!stat) continue;
      const note: TreeNote = {
        type: 'note',
        path: child,
        name: entry.name.slice(0, -3),
        modifiedMs: Math.round(stat.mtimeMs),
        // Some disks don't record when a file was made; then the older time is the honest one.
        createdMs: Math.round(Math.min(stat.birthtimeMs || stat.mtimeMs, stat.mtimeMs)),
      };
      folder.children.push(note);
      visit?.(note, stat.size, full);
    }
  }
  folder.children.sort(byName);
  return folder;
}

/**
 * The whole notebook as a tree, folders first and then notes, by name. `hidden` lists folders the
 * app keeps for itself (attachments), which are not shown. `visit` hears about each note.
 */
export function readTree(root: string, name: string, hidden: string[] = [], visit?: NoteVisitor): TreeFolder {
  return walk(root, '', name, new Set(hidden), visit);
}

function existingFolder(root: string, path: string): string {
  const full = locate(root, path, 'folder');
  if (!statSync(full, { throwIfNoEntry: false })?.isDirectory()) throw new NotebookError('NOT_FOUND', `There is no folder "${path}".`);
  return full;
}

export function createFolder(root: string, path: string): void {
  const full = locate(root, path, 'folder');
  existingParent(root, path);
  if (existsSync(full)) throw new NotebookError('EXISTS', `"${path}" already exists.`);
  registerArrival(full);
  mkdirSync(full);
}

function existingParent(root: string, path: string): void {
  const parent = parentOf(path);
  const full = locate(root, parent, 'folder', { allowRoot: true });
  if (!statSync(full, { throwIfNoEntry: false })?.isDirectory()) throw new NotebookError('NOT_FOUND', `There is no folder "${parent}".`);
}

/** Rename a folder, or move it into another one, with everything in it. */
export function moveFolder(root: string, from: string, to: string): void {
  const source = existingFolder(root, from);
  const target = locate(root, to, 'folder');
  existingParent(root, to);
  if (from === to) return;
  if (to.toLowerCase().startsWith(`${from.toLowerCase()}/`)) {
    throw new NotebookError('BAD_PATH', `Can't move "${from}" into itself.`);
  }
  if (existsSync(target) && !isSameEntry(source, target)) throw new NotebookError('EXISTS', `"${to}" already exists.`);
  recheck(root, from, source, 'folder');
  recheck(root, to, target, 'folder');
  registerTree(source, target);
  renameSync(source, target);
}

/** Count what is in a folder, as a delete would remove it. */
function contents(dir: string): { notes: number; files: number } {
  let notes = 0;
  let files = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const inner = contents(join(dir, entry.name));
      notes += inner.notes;
      files += inner.files;
    } else if (/\.md$/i.test(entry.name)) notes++;
    else files++;
  }
  return { notes, files };
}

/** Delete a folder and everything in it. Says how many notes and other files went with it. */
export function deleteFolder(root: string, path: string): { notes: number; files: number } {
  const full = existingFolder(root, path);
  const removed = contents(full);
  recheck(root, path, full, 'folder');
  registerTree(full);
  rmSync(full, { recursive: true });
  return removed;
}
