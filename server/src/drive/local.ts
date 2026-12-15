import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, type Stats } from 'node:fs';
import { isAbsolute, posix, relative, resolve, sep } from 'node:path';
import { TEMP_MARK, writeFileAtomic } from '../notes/atomicWrite.js';
import { checkPath, locate, nameProblem, recheck } from '../notes/paths.js';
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

/** What never syncs: dot-folders and dot-files (`.git`, `.obsidian`), temporary files, and the person's own list. */
export class Exclusions {
  private readonly patterns: string[];
  private readonly inside: string | null;

  constructor(patterns: string[], root: string, historyDir: string | null = null) {
    this.patterns = patterns.map((p) => p.replace(/\\/g, '/').replace(/^\.?\//, '').replace(/\/$/, ''));
    // The history folder is meant to be outside the notebook, but if someone puts it inside, it still stays out.
    const rel = historyDir ? relative(root, historyDir) : '';
    this.inside = rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep).join('/') : null;
  }

  excluded(path: string): boolean {
    const names = path.split('/');
    for (const name of names) {
      if (name.startsWith('.') || name.includes(TEMP_MARK) || name.startsWith('~$')) return true;
    }
    if (this.inside && (path === this.inside || path.startsWith(`${this.inside}/`))) return true;
    // A pattern may name a file, or a folder and so everything in it.
    return this.patterns.some((p) => globMatch(path, p) || globMatch(path, `${p}/**`));
  }
}

/** Why a path from either side can't be a file in the notebook, or null when it can. */
export function unsyncableName(path: string): string | null {
  const names = path.split('/');
  if (names.length > 32) return 'it is too deep';
  for (const name of names) {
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
      } else if (entry.isFile()) {
        const st = statOf(abs);
        if (st) files.set(path, { size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  };
  walk(root, '');
  return { files, folders };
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
export const fileAt = (root: string, path: string): string => locate(root, path, 'file');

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

/** Hooks the sync calls around its own writes, so the folder watcher can tell them from others. */
export interface WriteHooks {
  /** About to write these bytes to this file. */
  writing?(abs: string, bytes: Buffer): void;
  /** About to delete or move this file or folder. */
  touching?(abs: string): void;
}

/** Write a file from Drive, whole, making its folders. */
export function writeLocal(root: string, path: string, bytes: Buffer, hooks: WriteHooks = {}): LocalFile {
  const parent = posix.dirname(path);
  if (parent !== '.') mkdirSync(locate(root, parent, 'folder'), { recursive: true });
  const abs = fileAt(root, path);
  hooks.writing?.(abs, bytes);
  writeFileAtomic(abs, bytes);
  const st = statOf(abs)!;
  return { size: st.size, mtimeMs: st.mtimeMs };
}

export function deleteLocal(root: string, path: string, hooks: WriteHooks = {}): void {
  const abs = fileAt(root, path);
  recheck(root, path, abs, 'file');
  hooks.touching?.(abs);
  rmSync(abs, { force: true });
}

export function moveLocal(root: string, from: string, to: string, hooks: WriteHooks = {}): LocalFile | null {
  const source = fileAt(root, from);
  const parent = posix.dirname(to);
  if (parent !== '.') mkdirSync(locate(root, parent, 'folder'), { recursive: true });
  const target = fileAt(root, to);
  recheck(root, from, source, 'file');
  hooks.touching?.(source);
  hooks.touching?.(target);
  renameSync(source, target);
  return statOf(target);
}

export function makeFolder(root: string, path: string): void {
  mkdirSync(locate(root, path, 'folder'), { recursive: true });
}

/** Remove a folder only when it is empty. */
export function removeEmptyFolder(root: string, path: string, hooks: WriteHooks = {}): boolean {
  checkPath(path, 'folder');
  const abs = locate(root, path, 'folder');
  try {
    if (readdirSync(abs).length > 0) return false;
    hooks.touching?.(abs);
    rmdirSync(abs);
    return true;
  } catch {
    return false;
  }
}
