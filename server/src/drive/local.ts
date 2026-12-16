import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, type Stats } from 'node:fs';
import { isAbsolute, posix, relative, resolve, sep } from 'node:path';
import { TEMP_MARK, writeFileAtomic } from '../notes/atomicWrite.js';
import { LAYOUT_DIR, LAYOUT_FILE_MAX_BYTES, locate, locateLayout, nameProblem, recheck } from '../notes/paths.js';
import { registerArrival, registerGone } from '../live/writeRegistry.js';
import { globMatch } from './glob.js';

/**
 * The notebook folder as the sync sees it: which files take part, their sizes and times, their
 * MD5s (read in a stream, so a large file never sits in memory to be hashed), and the writes the
 * sync makes there. Every path goes through the notebook's path rules (`paths.ts`), so a name from
 * Drive can't lead outside the notebook or be one Windows would treat differently.
 */

export interface LocalFile {
  size: number;
  mtimeMs: number;
}

/**
 * The one dot-folder that syncs: `.layout`, at the top of the notebook, where each note's freeform
 * board keeps its cards (notes/layouts.ts), so a board looks the same on every computer.
 */
export const isLayoutPath = (path: string): boolean => path === LAYOUT_DIR || path.startsWith(`${LAYOUT_DIR}/`);

/** The most a layout file may hold, as the app reads it (notes/layouts.ts). */
export const LAYOUT_MAX_BYTES = LAYOUT_FILE_MAX_BYTES;

/** A file in `.layout` that isn't a layout (only `.json` files are): it doesn't sync. */
export const notALayout = (path: string): boolean => isLayoutPath(path) && !path.toLowerCase().endsWith('.json');

/** The biggest file that syncs at `path`: layouts are small, whatever the limit for other files. */
export const sizeLimit = (path: string, maxBytes: number): number => (isLayoutPath(path) ? Math.min(maxBytes, LAYOUT_MAX_BYTES) : maxBytes);

/** A notebook path the sync uses, located through the path rules: `.layout` ones by its own. */
export function syncLocate(root: string, path: string, kind: 'file' | 'folder'): string {
  if (!isLayoutPath(path)) return locate(root, path, kind);
  return locateLayout(root, path.slice(LAYOUT_DIR.length + 1), kind, { allowRoot: kind === 'folder' });
}

/** Check a located path again just before it is renamed or deleted (see `recheck` in paths.ts). */
function syncRecheck(root: string, path: string, full: string, kind: 'file' | 'folder'): void {
  if (!isLayoutPath(path)) recheck(root, path, full, kind);
  else if (syncLocate(root, path, kind) !== full) throw new Error(`"${path}" moved while it was being synced.`);
}

/**
 * What never syncs: dot-folders and dot-files (`.git`, `.obsidian`) apart from `.layout`, temporary
 * files, the app's own files if they are in the notebook (the history backup, say), and the
 * person's own list.
 */
export class Exclusions {
  private readonly patterns: string[];
  private readonly inside: string[];

  constructor(
    patterns: string[],
    root: string,
    appFiles: (string | null)[] = [],
    /** More patterns, asked each time: the notebook's own "not synced" list, which its settings change. */
    private readonly more: () => readonly string[] = () => [],
  ) {
    this.patterns = patterns.map((p) => p.replace(/\\/g, '/').replace(/^\.?\//, '').replace(/\/$/, ''));
    this.inside = appFiles.flatMap((file) => {
      const rel = file ? relative(root, file) : '';
      return rel && !rel.startsWith('..') && !isAbsolute(rel) ? [rel.split(sep).join('/')] : [];
    });
  }

  excluded(path: string): boolean {
    const names = path.split('/');
    for (const [i, name] of names.entries()) {
      if ((name.startsWith('.') && !(i === 0 && name === LAYOUT_DIR)) || name.includes(TEMP_MARK) || name.startsWith('~$')) return true;
    }
    if (this.inside.some((p) => path === p || path.startsWith(`${p}/`))) return true;
    // A pattern may name a file, or a folder and so everything in it.
    const matches = (p: string) => globMatch(path, p) || globMatch(path, `${p}/**`);
    return this.patterns.some(matches) || this.more().some((p) => matches(p.replace(/\/$/, '')));
  }
}

/** Why a path from either side can't be a file in the notebook, or null when it can. */
export function unsyncableName(path: string): string | null {
  const names = path.split('/');
  if (names.length > 32) return 'it is too deep';
  for (const [i, name] of names.entries()) {
    if (i === 0 && name === LAYOUT_DIR) continue;
    const problem = nameProblem(name);
    if (problem) return problem;
  }
  return null;
}

/**
 * Every file in the notebook that takes part, with its size and time (no reading). Folders too,
 * for creating them on the other side. Links are not followed.
 */
export function walkLocal(root: string, exclusions: Exclusions): { files: Map<string, LocalFile>; folders: Set<string> } {
  const files = new Map<string, LocalFile>();
  const folders = new Set<string>();
  const walk = (dir: string, prefix: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // gone since it was listed: the next sync sees it
    }
    for (const entry of entries) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (exclusions.excluded(path) || unsyncableName(path)) continue;
      const abs = resolve(dir, entry.name);
      if (entry.isDirectory()) {
        folders.add(path);
        walk(abs, path);
      } else if (entry.isFile() && !notALayout(path)) {
        const st = statOf(abs);
        if (st) files.set(path, { size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  };
  walk(root, '');
  return { files, folders };
}

/**
 * Just these files, as the folder watcher reported them: what is there of them now. Null when one
 * of them is a folder (a whole folder came or went): then the notebook is walked instead.
 */
export function lookLocal(root: string, exclusions: Exclusions, paths: Iterable<string>): { files: Map<string, LocalFile>; folders: Set<string> } | null {
  const files = new Map<string, LocalFile>();
  for (const path of paths) {
    if (!path || exclusions.excluded(path) || unsyncableName(path)) continue;
    let st: Stats;
    try {
      st = lstatSync(syncLocate(root, path, 'file'));
    } catch {
      continue; // not there (deleted), or not a path the notebook can hold
    }
    if (st.isDirectory()) return null;
    if (st.isFile() && !notALayout(path)) files.set(path, { size: st.size, mtimeMs: st.mtimeMs });
  }
  return { files, folders: new Set() };
}

function statOf(abs: string): Stats | null {
  try {
    const st = lstatSync(abs);
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

export const md5Of = (bytes: Buffer): string => createHash('md5').update(bytes).digest('hex');

/** A located file in the notebook, through the path rules. */
export const fileAt = (root: string, path: string): string => syncLocate(root, path, 'file');

export function localStat(root: string, path: string): LocalFile | null {
  const st = statOf(fileAt(root, path));
  return st ? { size: st.size, mtimeMs: st.mtimeMs } : null;
}

/** The MD5 of a file, read in a stream. */
export function hashFile(root: string, path: string): Promise<string> {
  return new Promise((done, fail) => {
    const hash = createHash('md5');
    createReadStream(fileAt(root, path))
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => done(hash.digest('hex')))
      .on('error', fail);
  });
}

export const readLocal = (root: string, path: string): Buffer => readFileSync(fileAt(root, path));

/*
 * The sync's writes register with the folder watcher's registry (see live/writeRegistry.ts), so
 * the watcher doesn't report them as someone else's: writeFileAtomic registers the bytes, and
 * deletes and moves are registered here. The sync tells the open pages and history itself.
 */

/** Write a file from Drive, whole, making its folders. */
export function writeLocal(root: string, path: string, bytes: Buffer): LocalFile {
  const parent = posix.dirname(path);
  if (parent !== '.') mkdirSync(syncLocate(root, parent, 'folder'), { recursive: true });
  const abs = fileAt(root, path);
  writeFileAtomic(abs, bytes);
  const st = statOf(abs)!;
  return { size: st.size, mtimeMs: st.mtimeMs };
}

export function deleteLocal(root: string, path: string): void {
  const abs = fileAt(root, path);
  syncRecheck(root, path, abs, 'file');
  registerGone(abs);
  rmSync(abs, { force: true });
}

export function moveLocal(root: string, from: string, to: string): LocalFile | null {
  const source = fileAt(root, from);
  const parent = posix.dirname(to);
  if (parent !== '.') mkdirSync(syncLocate(root, parent, 'folder'), { recursive: true });
  const target = fileAt(root, to);
  syncRecheck(root, from, source, 'file');
  registerGone(source);
  registerArrival(target);
  renameSync(source, target);
  return statOf(target);
}

/** Whether a folder in `path` is a file here (so the path can't be made). */
export function fileOnTheWay(root: string, path: string): boolean {
  const names = path.split('/');
  for (let i = 1; i < names.length; i++) {
    try {
      if (lstatSync(resolve(root, ...names.slice(0, i))).isFile()) return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function makeFolder(root: string, path: string): void {
  mkdirSync(syncLocate(root, path, 'folder'), { recursive: true });
}

/** Remove a folder only when it is empty. */
export function removeEmptyFolder(root: string, path: string): boolean {
  const abs = syncLocate(root, path, 'folder');
  try {
    if (readdirSync(abs).length > 0) return false;
    registerGone(abs);
    rmdirSync(abs);
    return true;
  } catch {
    return false;
  }
}
