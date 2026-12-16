import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { registerArrival, registerGone } from '../live/writeRegistry.js';
import { checkPath, locate, NotebookError, recheck } from '../notes/paths.js';
import { deleteLocal, isLayoutPath } from './local.js';

/**
 * Where notes go when Google Drive sync removes them here (because they were deleted or trashed in
 * Drive): a folder in the app's state folder, outside the notebook, never deleted for good on the
 * spot. `drive-trash/<when>/<the note's path>`, kept 30 days, and listed in the Google Drive panel
 * with a button to put each one back. It is also kept from growing without end: past 1 GB or 10,000
 * files, the oldest go first.
 */

export interface TrashedFile {
  /** `<when>/<path>`: what to ask for to restore it. */
  id: string;
  path: string;
  removedAt: string;
}

export const KEEP_MS = 30 * 24 * 3600_000;
export const MAX_TRASH_BYTES = 1024 ** 3;
export const MAX_TRASH_FILES = 10_000;
/** `2026-03-14T09-30-00-000Z`: a time that is also a folder name. */
const STAMP = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/;

const stampOf = (when: Date): string => when.toISOString().replace(/[:.]/g, '-');
const timeOf = (stamp: string): number => Date.parse(stamp.replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/, 'T$1:$2:$3.$4Z'));

export class LocalTrash {
  constructor(
    readonly dir: string,
    private readonly now: () => Date = () => new Date(),
    private readonly limits = { bytes: MAX_TRASH_BYTES, files: MAX_TRASH_FILES },
  ) {}

  /** Move a notebook file here, instead of deleting it. `stamp` groups one sync's removals. */
  put(root: string, path: string, stamp = stampOf(this.now())): void {
    // A board's layout is not a file anyone would want back on its own.
    if (isLayoutPath(path)) return deleteLocal(root, path);
    const source = locate(root, path, 'file');
    recheck(root, path, source, 'file');
    const target = join(this.dir, stamp, ...checkPath(path, 'file'));
    mkdirSync(join(target, '..'), { recursive: true, mode: 0o700 });
    registerGone(source);
    move(source, target);
  }

  /** What is here, newest first (at most `limit`). */
  list(limit = 100): TrashedFile[] {
    const out: TrashedFile[] = [];
    for (const stamp of this.stamps().reverse()) {
      const walk = (dir: string, prefix: string): void => {
        for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
          if (out.length >= limit) return;
          const path = prefix ? `${prefix}/${entry.name}` : entry.name;
          if (entry.isDirectory()) walk(join(dir, entry.name), path);
          else if (entry.isFile()) out.push({ id: `${stamp}/${path}`, path, removedAt: new Date(timeOf(stamp)).toISOString() });
        }
      };
      walk(join(this.dir, stamp), '');
      if (out.length >= limit) break;
    }
    return out;
  }

  /**
   * Put a file back where it was in the notebook; if something is there now, beside it as
   * `Name (restored).md`. Returns the path it was restored to.
   */
  restore(root: string, id: unknown): string {
    if (typeof id !== 'string') throw new NotebookError('BAD_REQUEST', 'Say which file to restore.');
    const slash = id.indexOf('/');
    const stamp = id.slice(0, slash);
    const path = id.slice(slash + 1);
    if (slash < 0 || !STAMP.test(stamp)) throw new NotebookError('BAD_REQUEST', 'That is not a file Drive sync removed.');
    const source = join(this.dir, stamp, ...checkPath(path, 'file'));
    if (!resolve(source).startsWith(resolve(this.dir) + sep) || !existsSync(source) || !lstatSync(source).isFile()) {
      throw new NotebookError('NOT_FOUND', 'That file is no longer in the list of removed files.');
    }
    let target = path;
    for (let n = 1; existsSync(locate(root, target, 'file')); n++) {
      const dot = path.lastIndexOf('.');
      const [base, ext] = dot > path.lastIndexOf('/') ? [path.slice(0, dot), path.slice(dot)] : [path, ''];
      target = `${base} (restored${n > 1 ? ` ${n}` : ''})${ext}`;
    }
    const abs = locate(root, target, 'file');
    mkdirSync(join(abs, '..'), { recursive: true });
    registerArrival(abs);
    move(source, abs);
    return target;
  }

  /**
   * Forget what has been here longer than 30 days, and the oldest beyond the size limits. Returns
   * how many files went because of the limits (before their 30 days were up).
   */
  prune(): number {
    const cutoff = this.now().getTime() - KEEP_MS;
    const kept: { stamp: string; bytes: number; files: number }[] = [];
    for (const stamp of this.stamps()) {
      if (timeOf(stamp) < cutoff) rmSync(join(this.dir, stamp), { recursive: true, force: true });
      else kept.push({ stamp, ...sizeOf(join(this.dir, stamp)) });
    }
    let bytes = kept.reduce((n, k) => n + k.bytes, 0);
    let files = kept.reduce((n, k) => n + k.files, 0);
    let dropped = 0;
    // Oldest first, but never the newest group: what was just removed stays restorable.
    while (kept.length > 1 && (bytes > this.limits.bytes || files > this.limits.files)) {
      const oldest = kept.shift()!;
      rmSync(join(this.dir, oldest.stamp), { recursive: true, force: true });
      bytes -= oldest.bytes;
      files -= oldest.files;
      dropped += oldest.files;
    }
    return dropped;
  }

  private stamps(): string[] {
    try {
      return readdirSync(this.dir).filter((s) => STAMP.test(s) && statSync(join(this.dir, s)).isDirectory()).sort();
    } catch {
      return [];
    }
  }
}

export { stampOf };

function sizeOf(dir: string): { bytes: number; files: number } {
  let bytes = 0;
  let files = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    files++;
    bytes += statSync(join(entry.parentPath, entry.name)).size;
  }
  return { bytes, files };
}

/** Rename, or copy and delete when the two folders are on different drives. */
function move(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    copyFileSync(from, to);
    rmSync(from);
  }
}
