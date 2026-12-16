import { existsSync } from 'node:fs';
import { posix } from 'node:path';
import { fileType } from '../notes/files.js';
import { FOLDER, isGoogleNative, type DriveClient, type DriveFile } from './client.js';
import { notALayout, unsyncableName, type Exclusions } from './local.js';

/** The notebook's folder in Drive, walked, and the helpers for naming things on both sides. */

export interface Skipped {
  /** Larger than `drive.maxFileMB`. */
  tooLarge: Set<string>;
  /** Names a notebook can't hold (`a:b.md`, `con.md`, `.hidden`). */
  badNames: Set<string>;
  /** Two Drive files that would be the same file here. */
  duplicates: Set<string>;
  /** Google Docs, Sheets and the like. */
  native: Set<string>;
  /** Google Drive refused them (no permission, no space). */
  failed: Set<string>;
  /** A file and a folder with the same name, one on each side. */
  clashes: Set<string>;
  /** Files the person may only view in Drive: they download, but edits made here stay here. */
  readOnly: Set<string>;
}

export const newSkipped = (): Skipped => ({ tooLarge: new Set(), badNames: new Set(), duplicates: new Set(), native: new Set(), failed: new Set(), clashes: new Set(), readOnly: new Set() });

/** Names compared as this computer's disk compares them. */
export const foldKey = (path: string, caseInsensitive: boolean): string => (caseInsensitive ? path.normalize('NFC').toLowerCase() : path);

export const join = (parent: string, name: string): string => (parent ? `${parent}/${name}` : name);

export const parentOf = (path: string): string => {
  const dir = posix.dirname(path);
  return dir === '.' ? '' : dir;
};

export function mimeOf(path: string): string {
  if (/\.md$/i.test(path)) return 'text/markdown';
  return fileType(path)?.mime ?? 'application/octet-stream';
}

/**
 * Where the version that loses the name goes when a file changed on both sides, beside it, with a
 * number if that is taken (here or in Drive): this computer's as `Name (conflict 2026-01-31 14-05).md`,
 * as in the original app, or Drive's (`whose: 'drive'`, a read-only file) as
 * `Name (conflict from Drive 2026-01-31 14-05).md`.
 */
export async function conflictPathFree(path: string, when: Date, taken: (path: string) => Promise<boolean>, whose: 'here' | 'drive' = 'here'): Promise<string> {
  for (let n = 1; ; n++) {
    const candidate = conflictName(path, when, n, whose);
    if (!(await taken(candidate))) return candidate;
  }
}

export function conflictPath(path: string, when: Date, taken: (path: string) => boolean, whose: 'here' | 'drive' = 'here'): string {
  for (let n = 1; ; n++) {
    const candidate = conflictName(path, when, n, whose);
    if (!taken(candidate)) return candidate;
  }
}

function conflictName(path: string, when: Date, n: number, whose: 'here' | 'drive'): string {
  const dir = parentOf(path);
  const name = posix.basename(path);
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot) : '';
  const base = (dot > 0 ? name.slice(0, dot) : name).slice(0, 120);
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}-${pad(when.getMinutes())}`;
  return join(dir, `${base} (conflict ${whose === 'drive' ? 'from Drive ' : ''}${stamp}${n > 1 ? ` ${n}` : ''})${ext}`);
}

export const existsIn = (abs: (path: string) => string) => (path: string) => existsSync(abs(path));

export interface RemoteTree {
  files: Map<string, DriveFile>;
  /** Folder path to id; `''` is the notebook folder. */
  folders: Map<string, string>;
}

/**
 * Everything in the notebook's Drive folder, by path. One listing per folder, page by page. Names
 * the notebook can't hold, Google-native files and duplicates are left out and reported.
 */
export async function walkRemote(client: DriveClient, rootId: string, exclusions: Exclusions, skipped: Skipped, caseInsensitive: boolean): Promise<RemoteTree> {
  const files = new Map<string, DriveFile>();
  const folders = new Map<string, string>([['', rootId]]);
  const seen = new Map<string, DriveFile>(); // folded path -> the file kept there
  const queue: { id: string; path: string }[] = [{ id: rootId, path: '' }];
  while (queue.length) {
    const { id, path: dir } = queue.shift()!;
    // A folder dropped as a duplicate after it was queued (a file of the same name won): nothing in it syncs.
    if (folders.get(dir) !== id) continue;
    for await (const child of client.children(id)) {
      if (child.trashed) continue;
      const path = join(dir, child.name);
      if (exclusions.excluded(path)) continue;
      if (unsyncableName(path) || (child.mimeType !== FOLDER && notALayout(path))) {
        skipped.badNames.add(path);
        continue;
      }
      if (child.mimeType !== FOLDER && isGoogleNative(child.mimeType)) {
        skipped.native.add(path);
        continue;
      }
      const key = foldKey(path, caseInsensitive);
      const before = seen.get(key);
      if (before) {
        // Drive allows two of a name in one folder; a disk does not. Keep the same one each time.
        skipped.duplicates.add(path);
        if (before.id < child.id) continue;
        files.delete(join(dir, before.name));
        folders.delete(join(dir, before.name));
      }
      seen.set(key, child);
      if (child.mimeType === FOLDER) {
        folders.set(path, child.id);
        queue.push({ id: child.id, path });
      } else {
        files.set(path, child);
      }
    }
  }
  return { files, folders };
}
