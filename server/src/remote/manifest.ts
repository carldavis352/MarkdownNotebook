import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { TEMP_MARK, writeFileAtomic } from '../notes/atomicWrite.js';
import { globMatch } from '../drive/glob.js';
import { LAYOUT_DIR, LAYOUT_FILE_MAX_BYTES, syncPathProblem } from '../notes/paths.js';

/**
 * What a notebook holds, file by file: the shared language of the hub (the app that other copies
 * sync with) and every replica (a sync client, or another app holding a copy).
 *
 * **Content hashes, not times.** Two computers' clocks disagree, OneDrive rewrites file times when
 * it downloads a placeholder, and an editor can save the very same bytes again. None of those is a
 * change. A SHA-256 of the bytes is the one answer to "is this the same file" that every computer
 * works out alike.
 *
 * **A file is hashed once per edit, not once per look.** It is hashed again only when its size or
 * time moved since, so looking over an unchanged notebook is a walk and a stat per file.
 */

/** A file in a notebook, by its notebook-relative path with forward slashes. */
export interface FileEntry {
  path: string;
  size: number;
  mtimeMs: number;
  /** SHA-256 of the bytes, lowercase hex. */
  hash: string;
}

/** Part of the name of a file peer sync is still receiving. Skipped like the app's own temp files. */
export const SYNC_TMP_MARKER = '.sync~';

/**
 * The protocol version a device sends (`X-Sync-Protocol`).
 *
 * 2: the hub stores only what remote/storage.ts says and lists the rest. A version-1 device would
 * read "not in the manifest" as "deleted on the hub" and delete its own copies, so the hub refuses
 * it outright rather than serve it.
 */
export const SYNC_PROTOCOL = 2;

export const HASH_RE = /^[0-9a-f]{64}$/;

/**
 * Files that are never notebook content, on any computer.
 *
 * - `.git`: a history's insides. A sync landing in the middle of a commit leaves a lock that blocks
 *   every later one (and is why the app keeps its own history outside the notebook).
 * - Temporary files, the app's and sync's: half a file is not a file.
 * - `desktop.ini`, `Thumbs.db`, `.DS_Store`: the system's notes about a folder, different on every
 *   computer and meaningless on the others.
 * - `~$name.docx`: an Office lock file, there only while the document is open.
 * - Obsidian's `workspace.json`: which panes are open on this device. It changes with every click,
 *   so every device would fight over it, and no device wants another's open tabs. The rest of
 *   `.obsidian` (themes, hotkeys, plugins) does sync, so a second Obsidian gets the same setup.
 */
const NEVER_DIRS = new Set(['.git']);
const NEVER_FILES = new Set(['desktop.ini', 'thumbs.db', '.ds_store']);

/**
 * Files other programs RUN when they open the folder: Obsidian's community plugins (and the list
 * that turns them on) and CSS snippets, and VS Code's workspace settings and tasks. Synced, a
 * device that can reach the server could make every other computer run its code. So they are left
 * out unless `sync.allowPluginFiles` says otherwise (on every computer that should take them).
 */
/**
 * At any depth (a vault inside a folder of the notebook has its own `.obsidian`), in any letter
 * case: the path, or any folder on the way, is one of these.
 */
export function isPluginFile(path: string): boolean {
  const names = path.toLowerCase().split('/');
  for (let i = 0; i < names.length; i++) {
    if (names[i] === '.vscode') return true;
    if (names[i] === '.obsidian' && i + 1 < names.length) {
      const next = names[i + 1];
      if (next === 'plugins' || next === 'snippets') return true;
      if (next === 'community-plugins.json' && i + 2 === names.length) return true;
    }
  }
  return false;
}

/**
 * The canvas's layout folder (notes/paths.ts): the same rule as Google Drive sync and the history
 * keep for it. Only `.json` files, in folders without dot names, each at most 2 MB.
 */
export { LAYOUT_FILE_MAX_BYTES };

/** Whether a path in the layout folder has a dot name inside it (a file or a folder). */
function layoutDotName(names: string[]): boolean {
  return names[0] === LAYOUT_DIR && names.slice(1).some((n) => n.startsWith('.'));
}

/** Whether a FILE breaks the layout folder's rule: in it, and not `.json` (or with a dot name inside). */
export function layoutFileRefused(path: string): boolean {
  const names = path.split('/');
  return names[0] === LAYOUT_DIR && (layoutDotName(names) || !path.toLowerCase().endsWith('.json'));
}

/** Whether a file is in the layout folder and too large for it. */
export function layoutTooLarge(path: string, size: number): boolean {
  return path.startsWith(`${LAYOUT_DIR}/`) && size > LAYOUT_FILE_MAX_BYTES;
}

/** What a computer leaves out of peer sync besides the built-in rules. */
export interface SyncRules {
  /** The person's own folders or files. */
  exclude?: readonly string[];
  /** Sync plugin files too (see isPluginFile). */
  allowPluginFiles?: boolean;
  /** Paths or patterns (as for `drive.exclude`, see drive/glob.ts): the notebook's `syncExclude`. */
  patterns?: readonly string[];
}

/** Whether a notebook-relative path is left out of peer sync; a list is the person's own folders or files. */
export function isSyncExcluded(path: string, rules: SyncRules | readonly string[] = {}): boolean {
  const { exclude: extra = [], allowPluginFiles = false, patterns = [] } = Array.isArray(rules) ? { exclude: rules as readonly string[] } : (rules as SyncRules);
  const names = path.split('/');
  if (names.some((n) => NEVER_DIRS.has(n.toLowerCase()))) return true;
  if (!allowPluginFiles && isPluginFile(path)) return true;
  if (layoutDotName(names)) return true;
  const name = names[names.length - 1] ?? '';
  if (name.includes(TEMP_MARK) || name.includes(SYNC_TMP_MARKER)) return true;
  if (NEVER_FILES.has(name.toLowerCase())) return true;
  if (name.startsWith('~$')) return true;
  if (names.length === 2 && names[0] === '.obsidian' && name.startsWith('workspace') && name.endsWith('.json')) return true;
  for (const p of patterns) {
    const clean = p.replace(/^\.?\//, '').replace(/\/$/, '');
    if (globMatch(path, clean) || globMatch(path, `${clean}/**`)) return true;
  }
  for (const e of extra) {
    const prefix = trimSlashes(e);
    if (prefix && (path === prefix || path.startsWith(`${prefix}/`))) return true;
  }
  return false;
}

/** `/a/b/` → `a/b`, without a regex (the input is the person's own, but it costs nothing). */
function trimSlashes(s: string): string {
  let start = 0;
  let end = s.length;
  while (start < end && s[start] === '/') start++;
  while (end > start && s[end - 1] === '/') end--;
  return s.slice(start, end);
}

/** Windows' device names: a file called `con.md` cannot exist there. */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
// eslint-disable-next-line no-control-regex
const WINDOWS_FORBIDDEN = /[<>:"|?*\u0000-\u001f]/;

/**
 * Why `path` can't be written on this computer, or null when it can. The hub refuses such names
 * already (notes/paths.ts); this is for a hub that is older or less strict than this computer.
 */
export function unwritableHere(path: string, platform: NodeJS.Platform = process.platform): string | null {
  if (platform !== 'win32') return null;
  for (const name of path.split('/')) {
    if (WINDOWS_FORBIDDEN.test(name)) return 'has a character Windows does not allow in a file name';
    if (name.endsWith('.') || name.endsWith(' ')) return 'ends with a dot or a space, which Windows drops';
    if (WINDOWS_RESERVED.test(name)) return 'is a name Windows keeps for a device';
  }
  return null;
}

/** SHA-256 of a file, read in a stream so a large PDF never sits in memory whole. */
export function hashFile(absPath: string): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(absPath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolvePromise(hash.digest('hex')));
  });
}

export function hashBuffer(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

interface CachedHash {
  size: number;
  mtimeMs: number;
  hash: string;
}

/** More entries than this are not kept in the hash file (a notebook that big is hashed as it goes). */
const CACHE_MAX_ENTRIES = 500_000;

/**
 * Hashes remembered by path, size and time. Kept in a file when one is given, so a restart does
 * not mean reading every PDF in the notebook again.
 */
export class HashCache {
  private entries = new Map<string, CachedHash>();
  private dirty = false;

  constructor(private readonly file?: string | null) {
    if (file && existsSync(file)) {
      try {
        const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, CachedHash>;
        for (const [path, entry] of Object.entries(raw)) {
          if (entry && typeof entry.hash === 'string' && HASH_RE.test(entry.hash) && typeof entry.size === 'number' && typeof entry.mtimeMs === 'number') {
            this.entries.set(path, { size: entry.size, mtimeMs: entry.mtimeMs, hash: entry.hash });
          }
        }
      } catch {
        // A damaged cache costs one round of hashing, never a wrong answer.
      }
    }
  }

  get(path: string, size: number, mtimeMs: number): string | null {
    const e = this.entries.get(path);
    return e && e.size === size && e.mtimeMs === mtimeMs ? e.hash : null;
  }

  set(path: string, size: number, mtimeMs: number, hash: string): void {
    if (this.entries.size >= CACHE_MAX_ENTRIES && !this.entries.has(path)) return;
    this.entries.set(path, { size, mtimeMs, hash });
    this.dirty = true;
  }

  delete(path: string): void {
    if (this.entries.delete(path)) this.dirty = true;
  }

  /** The size last seen for a path (0 when none). */
  sizeOf(path: string): number {
    return this.entries.get(path)?.size ?? 0;
  }

  /** Keep only paths still there, so a deleted file's hash doesn't linger. */
  retain(paths: Set<string>): void {
    for (const path of this.entries.keys()) {
      if (!paths.has(path)) {
        this.entries.delete(path);
        this.dirty = true;
      }
    }
  }

  save(): void {
    if (!this.file || !this.dirty) return;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileAtomic(this.file, JSON.stringify(Object.fromEntries(this.entries)));
    this.dirty = false;
  }
}

/** More files than this in one notebook are not synced (the rest are reported as skipped). */
export const MAX_FILES = 200_000;

/**
 * Every file under `root` that takes part in peer sync, hashed (from the cache where the stat
 * matches). Links are not followed. A file that goes away mid-walk is simply not there; the next
 * look settles it. `unsyncable` hears of each file whose name can't be synced.
 */
export async function scanTree(
  root: string,
  cache: HashCache,
  exclude: SyncRules | readonly string[] = {},
  unsyncable?: (path: string, reason: string) => void,
): Promise<Map<string, FileEntry>> {
  const out = new Map<string, FileEntry>();
  const walk = async (dir: string, rel: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (isSyncExcluded(relPath, exclude)) continue;
      if (!entry.isDirectory() && !entry.isFile()) continue;
      const problem = syncPathProblem(relPath);
      if (problem) {
        if (entry.isFile()) unsyncable?.(relPath, problem);
        continue;
      }
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(abs, relPath);
      } else if (out.size >= MAX_FILES) {
        unsyncable?.(relPath, `the notebook has more than ${MAX_FILES} files`);
      } else {
        if (layoutFileRefused(relPath)) continue;
        const found = await describe(abs, relPath, cache);
        if (found && layoutTooLarge(relPath, found.size)) unsyncable?.(relPath, 'a layout file larger than 2 MB');
        else if (found) out.set(relPath, found);
      }
    }
  };
  await walk(root, '');
  cache.retain(new Set(out.keys()));
  return out;
}

/** One file's entry, or null if it is gone or can't be read right now. */
export async function describe(abs: string, relPath: string, cache: HashCache): Promise<FileEntry | null> {
  try {
    const stats = await lstat(abs);
    if (!stats.isFile()) return null;
    let hash = cache.get(relPath, stats.size, stats.mtimeMs);
    if (!hash) {
      hash = await hashFile(abs);
      cache.set(relPath, stats.size, stats.mtimeMs, hash);
    }
    return { path: relPath, size: stats.size, mtimeMs: stats.mtimeMs, hash };
  } catch {
    return null;
  }
}
