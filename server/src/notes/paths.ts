import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

/**
 * Every path a request names goes through here before it touches the disk.
 *
 * Paths in the API are relative to the notebook, with forward slashes, and name a note with its
 * `.md` extension: `Garden Journal/Spring planting.md`. The rules are strict on purpose. They
 * refuse whatever could leave the notebook (`..`, absolute paths, drive letters, links that point
 * outside) and whatever Windows, macOS or a sync client would treat differently from what was
 * asked for (reserved device names, trailing dots and spaces, characters Windows forbids). Folders
 * whose names start with a dot belong to tools (`.git`, `.obsidian`, the app's own `.notebook`),
 * so they are never part of the notes.
 */

export type ErrorCode = 'BAD_PATH' | 'NOT_FOUND' | 'EXISTS' | 'CONFLICT' | 'NO_NOTEBOOK' | 'BAD_REQUEST';

const STATUS: Record<ErrorCode, number> = {
  BAD_PATH: 400,
  BAD_REQUEST: 400,
  NOT_FOUND: 404,
  EXISTS: 409,
  CONFLICT: 409,
  NO_NOTEBOOK: 503,
};

/** A refusal the browser can show as it is. Messages name notebook-relative paths only. */
export class NotebookError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'NotebookError';
    this.status = STATUS[code];
  }
}

const MAX_DEPTH = 32;
const MAX_NAME = 200;
/** Separators and the characters Windows does not allow in a name. */
const FORBIDDEN = /[\\/:*?"<>|]/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
/** Names Windows treats as devices, with or without an extension. */
const DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/** Why a single file or folder name can't be used, or null when it can. */
export function nameProblem(name: string): string | null {
  if (name === '') return 'a name is empty';
  if (name === '.' || name === '..') return 'relative names like ".." are not allowed';
  if (name.length > MAX_NAME) return `a name is longer than ${MAX_NAME} characters`;
  if (CONTROL.test(name)) return 'a name contains a control character';
  if (FORBIDDEN.test(name)) return 'names cannot contain \\ / : * ? " < > |';
  if (name.startsWith('.')) return 'names starting with a dot are for tools, not notes';
  if (name !== name.trim() || name.endsWith('.')) return 'names cannot start or end with a space, or end with a dot';
  if (DEVICE.test(name)) return `"${name}" is a name Windows reserves`;
  return null;
}

export const isNotePath = (path: string): boolean => /\.md$/i.test(path);

/** Check a notebook-relative path and split it into its names. `''` is the notebook itself. */
export function checkPath(path: unknown, kind: 'note' | 'folder', { allowRoot = false } = {}): string[] {
  const bad = (why: string): never => {
    throw new NotebookError('BAD_PATH', `Can't use the path "${String(path)}": ${why}.`);
  };
  if (typeof path !== 'string') return bad('it is not text');
  if (path === '') return allowRoot ? [] : bad('it is empty');
  if (path.includes('\0')) bad('it contains a NUL character');
  if (path.includes('\\')) bad('use / between folders');
  if (path.startsWith('/') || isAbsolute(path)) bad('it must be inside the notebook, not a full path');
  if (/^[a-z]:/i.test(path)) bad('it must be inside the notebook, not a drive');
  const names = path.split('/');
  if (names.length > MAX_DEPTH) bad('it is too deep');
  for (const name of names) {
    const problem = nameProblem(name);
    if (problem) bad(problem);
  }
  if (kind === 'note' && !isNotePath(path)) bad('a note is a .md file');
  return names;
}

/** The real location of the deepest part of `path` that exists, so a link can't lead outside. */
function realExisting(path: string): string {
  let at = path;
  while (!existsSync(at)) {
    const up = dirname(at);
    if (up === at) return at;
    at = up;
  }
  return realpathSync.native(at);
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

/**
 * The absolute location of a checked path, confirmed to be in the notebook. Checked twice: once
 * by name, once where it really is on disk (a folder in the notebook may be a link to elsewhere).
 */
export function locate(root: string, path: string, kind: 'note' | 'folder', options: { allowRoot?: boolean } = {}): string {
  const names = checkPath(path, kind, options);
  const full = resolve(root, ...names);
  const realRoot = realpathSync.native(root);
  if (!inside(resolve(root), full) || !inside(realRoot, realExisting(full))) {
    throw new NotebookError('BAD_PATH', `Can't use the path "${path}": it leads outside the notebook.`);
  }
  return full;
}

/** The folder part of a notebook-relative path: `''` for the notebook itself. */
export const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** The last name in a path. */
export const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
