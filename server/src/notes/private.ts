import { existsSync, readdirSync } from 'node:fs';
import { createFolder } from './folders.js';
import { checkPath, locate, NotebookError } from './paths.js';

/**
 * The private area: a folder named `private` at the top of the notebook.
 *
 * Private means private from AI tools, not from you. The app shows and edits these notes like any
 * other, and sync (Google Drive, your other computers) carries them as usual; what leaves them out
 * is everything that hands notes to an AI: the export for AI tools, and the MCP server. Each of
 * those asks `isPrivate` before it reads a note, so one rule covers them all.
 *
 * Private is a place, never a mark in the file: a frontmatter flag would have to be read (and
 * parsed, and not stripped by another editor) before anything could know to leave the note out.
 * A path is known before anything is opened.
 */

export const PRIVATE_DIR = 'private';

/**
 * Whether a notebook path is in the private area: its first folder is `private`, in any letter
 * case (Windows and macOS treat `Private` and `private` as one folder), with any trailing dots or
 * spaces (which Windows drops), and with either slash.
 */
export function isPrivate(path: string): boolean {
  if (typeof path !== 'string') return false;
  let start = 0;
  while (path[start] === '/' || path[start] === '\\' || (path[start] === '.' && (path[start + 1] === '/' || path[start + 1] === '\\'))) {
    start += path[start] === '.' ? 2 : 1;
  }
  let end = start;
  while (end < path.length && path[end] !== '/' && path[end] !== '\\') end++;
  // Trailing dots and spaces, without a regex: a name is short, but this stays linear anyway.
  let last = end;
  while (last > start && (path[last - 1] === '.' || path[last - 1] === ' ')) last--;
  return path.slice(start, last).toLowerCase() === PRIVATE_DIR;
}

/** The private folder's name as it is on disk (`Private`, say), or `private` when there is none yet. */
function privateFolderName(root: string): string {
  try {
    const found = readdirSync(root, { withFileTypes: true }).find((e) => e.isDirectory() && e.name.toLowerCase() === PRIVATE_DIR);
    return found?.name ?? PRIVATE_DIR;
  } catch {
    return PRIVATE_DIR;
  }
}

/**
 * Where a note or folder goes when it is made private: `private/` and its path, so it keeps its
 * place and can be moved back. The folders on the way are made. The destination is worked out
 * here, never taken from a request.
 */
export function privateDestination(root: string, path: string, kind: 'note' | 'folder'): string {
  checkPath(path, kind);
  if (isPrivate(path)) throw new NotebookError('BAD_REQUEST', `"${path}" is already private.`);
  if (!existsSync(locate(root, path, kind))) throw new NotebookError('NOT_FOUND', `There is no ${kind} "${path}".`);
  const to = `${privateFolderName(root)}/${path}`;
  const target = locate(root, to, kind);
  if (existsSync(target)) throw new NotebookError('EXISTS', `"${to}" already exists.`);
  const parts = to.split('/');
  for (let i = 1; i < parts.length; i++) {
    const folder = parts.slice(0, i).join('/');
    if (!existsSync(locate(root, folder, 'folder'))) createFolder(root, folder);
  }
  return to;
}
