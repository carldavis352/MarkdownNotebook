import { existsSync, readdirSync, realpathSync } from 'node:fs';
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
 * so they are never part of the notes. The one the app reads and writes itself, `.layout` (where the
 * cards of a note's freeform board are), is reached only through `locateLayout`.
 *
 * A name can reach a file under another name, and those other names are refused too:
 *   - Windows short (8.3) names such as `GIT-LI~1` for `.git-like`. Any name with `~` and digits
 *     at its end or before a dot (`Draft~1.md`) is refused, as such a name may be a short name.
 *   - Once resolved, every part of the path that exists must have the name asked for, apart from
 *     its case (Windows and macOS ignore case). That catches short names the pattern misses, and
 *     links inside the notebook (which the tree does not follow either).
 */

export type ErrorCode = 'BAD_PATH' | 'NOT_FOUND' | 'EXISTS' | 'CONFLICT' | 'NO_NOTEBOOK' | 'BAD_REQUEST' | 'TOO_LARGE' | 'BAD_TYPE' | 'NO_HISTORY' | 'FORBIDDEN' | 'NO_SPACE';

const STATUS: Record<ErrorCode, number> = {
  BAD_PATH: 400,
  BAD_REQUEST: 400,
  NOT_FOUND: 404,
  EXISTS: 409,
  CONFLICT: 409,
  NO_NOTEBOOK: 503,
  TOO_LARGE: 413,
  BAD_TYPE: 415,
  NO_HISTORY: 503,
  FORBIDDEN: 403,
  NO_SPACE: 507,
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
const DEVICE = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$|clock\$)(\..*)?$/i;
/** What a Windows short (8.3) name ends with: `~1`, or `~1.` before its extension. */
const SHORT_NAME = /~\d+(\.|$)/;

/** Why a single file or folder name can't be used, or null when it can. */
export function nameProblem(name: string): string | null {
  if (name === '') return 'a name is empty';
  if (name === '.' || name === '..') return 'relative names like ".." are not allowed';
  if (name.length > MAX_NAME) return `a name is longer than ${MAX_NAME} characters`;
  if (CONTROL.test(name)) return 'a name contains a control character';
  if (FORBIDDEN.test(name)) return 'names cannot contain \\ / : * ? " < > |';
  if (name.startsWith('.')) return 'names starting with a dot are for tools, not notes';
  if (name !== name.trim() || name.endsWith('.')) return 'names cannot start or end with a space, or end with a dot';
  // Windows ignores spaces before the extension too: `CON .md` is the device CON.
  if (DEVICE.test(name) || DEVICE.test(name.replace(/ +(?=\.|$)/g, ''))) return `"${name}" is a name Windows reserves`;
  if (SHORT_NAME.test(name)) return 'names cannot have ~ and a number at the end, as Windows uses those for short names';
  return null;
}

export const isNotePath = (path: string): boolean => /\.md$/i.test(path);

/** Check a notebook-relative path and split it into its names. `''` is the notebook itself. */
export function checkPath(path: unknown, kind: 'note' | 'folder' | 'file', { allowRoot = false } = {}): string[] {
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

/** Names compared as a disk that ignores case would (Unicode forms too: macOS stores NFD). */
const sameName = (a: string, b: string): boolean => a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

/**
 * The absolute location of a checked path, confirmed to be in the notebook. Checked twice: once
 * by name, once where it really is on disk (a folder in the notebook may be a link to elsewhere).
 */
export function locate(root: string, path: string, kind: 'note' | 'folder' | 'file', options: { allowRoot?: boolean } = {}): string {
  const names = checkPath(path, kind, options);
  const full = resolve(root, ...names);
  if (!inside(resolve(root), full)) outside(path);
  confirmOnDisk(root, path, names, full);
  return full;
}

const outside = (path: string): never => {
  throw new NotebookError('BAD_PATH', `Can't use the path "${path}": it leads outside the notebook.`);
};

/** Notebook folders stored by their real location, which must stay their real location. */
const exactRoots = new Set<string>();

/**
 * Require `root` to be its own real location from now on (a notebook added from the app: never a
 * folder that became a link or junction afterwards). `false` forgets it.
 */
export function requireExactRoot(root: string, on = true): void {
  if (on) exactRoots.add(resolve(root));
  else exactRoots.delete(resolve(root));
}

/**
 * Where a located path really is on disk right now: inside the notebook, and each existing part
 * named as asked (case aside), never a dot name reached by another name.
 */
export function confirmOnDisk(root: string, path: string, names: string[], full: string, { dotNames = false }: { dotNames?: boolean } = {}): void {
  const realRoot = realpathSync.native(root);
  // A notebook added from the app must still be the very folder that was checked, every time.
  if (exactRoots.has(resolve(root)) && !sameName(realRoot, resolve(root))) {
    throw new NotebookError('NO_NOTEBOOK', "This notebook's folder is not available. It may have been moved, or replaced by a link.");
  }
  const real = realExisting(full);
  if (!inside(realRoot, real)) outside(path);
  const rel = relative(realRoot, real);
  const parts = rel === '' ? [] : rel.split(sep);
  parts.forEach((part, i) => {
    if ((!dotNames && part.startsWith('.')) || i >= names.length || !sameName(part, names[i]!)) {
      throw new NotebookError('BAD_PATH', `Can't use the path "${path}": it reaches a file or folder by another name.`);
    }
  });
}

/**
 * A checked path spelled as the notebook's folders spell it, on a disk that finds a name in another
 * case (Windows, macOS): `recipes/tomato soup.md` → `Recipes/Tomato soup.md`. So a move asked for
 * by another spelling still finds the links to what moves, which name it as it is on disk. As
 * given where the disk tells case apart, or a part of it does not exist (yet).
 */
export function spelledOnDisk(root: string, path: string): string {
  const names = checkPath(path, 'file');
  const out: string[] = [];
  for (const name of names) {
    let spelled = name;
    try {
      // Each folder found through `locate`, as everything else here: inside the notebook, by its name.
      const listing = readdirSync(locate(root, out.join('/'), 'folder', { allowRoot: true }));
      if (!listing.includes(name)) {
        const matches = listing.filter((n) => sameName(n, name));
        // Two names that differ in case only (possible on a case-sensitive folder): keep the one asked for.
        if (matches.length !== 1 || !existsSync(locate(root, [...out, name].join('/'), 'file'))) return path;
        spelled = matches[0]!;
      }
    } catch {
      return path;
    }
    out.push(spelled);
  }
  return out.join('/');
}

/**
 * Check a located path again just before it is renamed or deleted, in case a folder on the way
 * was swapped for a link since it was first checked.
 *
 * A small window remains between this check and the rename or delete itself: Node has no way to
 * remove or rename a file relative to an open folder. It would need someone who can already
 * change the notebook folder on this computer, who could change the files directly anyway.
 */
export function recheck(root: string, path: string, full: string, kind: 'note' | 'folder' | 'file'): void {
  confirmOnDisk(root, path, checkPath(path, kind), full);
}

/**
 * Whether `target` is the very file or folder at `source`: the same name in another case, on a
 * disk that ignores case. On a disk that doesn't (Linux), `Soup.md` and `soup.md` are two files.
 */
export function isSameEntry(source: string, target: string): boolean {
  try {
    return realpathSync.native(source) === realpathSync.native(target);
  } catch {
    return false;
  }
}

/** The folder part of a notebook-relative path: `''` for the notebook itself. */
export const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** The last name in a path. */
export const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** The folder, at the top of the notebook, that holds where the blocks of each note sit on its board. */
export const LAYOUT_DIR = '.layout';
/** The most a layout file may hold; a bigger one is not read, versioned or synced. */
export const LAYOUT_FILE_MAX_BYTES = 2 * 1024 * 1024;

/**
 * Where something in the `.layout` folder is: `rel` is a path inside it, checked by the same rules
 * as a note's path (so it has no dot names and stays inside), and the `.layout` folder must be a
 * real folder in the notebook, not a link to somewhere else.
 */
export function locateLayout(root: string, rel: string, kind: 'folder' | 'file', options: { allowRoot?: boolean } = {}): string {
  const names = checkPath(rel, kind, options);
  const shown = rel ? `${LAYOUT_DIR}/${rel}` : LAYOUT_DIR;
  const full = resolve(root, LAYOUT_DIR, ...names);
  if (!inside(resolve(root, LAYOUT_DIR), full)) outside(shown);
  const realRoot = realpathSync.native(root);
  const real = realExisting(full);
  if (!inside(realRoot, real)) outside(shown);
  const rel2 = relative(realRoot, real);
  const parts = rel2 === '' ? [] : rel2.split(sep);
  const wanted = [LAYOUT_DIR, ...names];
  parts.forEach((part, i) => {
    if (i >= wanted.length || (part !== wanted[i] && (i === 0 || part.startsWith('.') || !sameName(part, wanted[i]!)))) {
      throw new NotebookError('BAD_PATH', `Can't use the path "${shown}": it reaches a file or folder by another name.`);
    }
  });
  return full;
}

/**
 * The layout file of a note, inside `.layout`: the note's path with `.json` for `.md`
 * (`Garden Journal/Bed board.md` has `Garden Journal/Bed board.json`).
 */
export function layoutFileOf(notePath: string): string {
  checkPath(notePath, 'note');
  return `${notePath.slice(0, -3)}.json`;
}

/**
 * Peer sync (remote/) copies a notebook folder as it is, tool folders such as `.obsidian` included,
 * so its names may start with a dot. Every other rule above still holds: no `..`, no full paths,
 * nothing Windows would read as another name. Which dot folders never sync (`.git`) is decided in
 * remote/manifest.ts.
 */
export function syncNameProblem(name: string): string | null {
  if (name === '.' || name === '..' || !name.startsWith('.')) return nameProblem(name);
  // A dot name is checked as the same name without its first dot.
  return name.length === 1 ? nameProblem(name) : nameProblem(`x${name.slice(1)}`);
}

/** Check a notebook-relative path for peer sync and split it into its names. */
export function checkSyncPath(path: unknown): string[] {
  const bad = (why: string): never => {
    throw new NotebookError('BAD_PATH', `Can't use the path "${String(path)}": ${why}.`);
  };
  if (typeof path !== 'string' || path === '') return bad('it is empty');
  if (path.length > 1024) bad('it is too long');
  if (path.includes('\0')) bad('it contains a NUL character');
  if (path.includes('\\')) bad('use / between folders');
  if (path.startsWith('/') || isAbsolute(path)) bad('it must be inside the notebook, not a full path');
  if (/^[a-z]:/i.test(path)) bad('it must be inside the notebook, not a drive');
  const names = path.split('/');
  if (names.length > MAX_DEPTH) bad('it is too deep');
  for (const name of names) {
    const problem = syncNameProblem(name);
    if (problem) bad(problem);
  }
  return names;
}

/** Why a path can't take part in peer sync, or null when it can. */
export function syncPathProblem(path: string): string | null {
  try {
    checkSyncPath(path);
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

/** The absolute location of a peer-sync path, confirmed to be in the notebook (see locate). */
export function locateSync(root: string, path: string): string {
  const names = checkSyncPath(path);
  const full = resolve(root, ...names);
  if (!inside(resolve(root), full)) outside(path);
  confirmOnDisk(root, path, names, full, { dotNames: true });
  return full;
}

/** locateSync's check again, just before a rename or delete (see recheck). */
export function recheckSync(root: string, path: string, full: string): void {
  confirmOnDisk(root, path, checkSyncPath(path), full, { dotNames: true });
}
