import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

/**
 * The app's own recent writes, remembered for a few seconds so the folder watcher can tell the
 * echo of a save from someone else's change.
 *
 * Every write the server makes registers here: a note's new text by its content hash (registered
 * by the atomic-write helper, so any later code that uses the helper is covered), and moves,
 * deletes and new folders by path. The watcher drops an event that matches a live registration.
 *
 * A move or a delete can't be recognised by its bytes, so it is recognised by its exact path (a
 * folder's are registered file by file), and by time: a file at that path counts as the app's own
 * only if it was last written before the app moved it. A file written there afterwards, or any
 * other file arriving meanwhile (a sync program's, say), is reported.
 *
 * Registrations expire instead of being used up: a platform may report one write as several
 * events, or several writes as one. The cost of that choice is small and safe: an outside change
 * to a path the app wrote within the last few seconds, with exactly the same bytes, goes
 * unreported, and it changed nothing anyway. A different change (other bytes) is always reported.
 */

/** How long a registration can match an event. */
export const WRITE_TTL_MS = 5_000;

interface Registration {
  /** Hash of the bytes written, or null for "this exact path, moved or deleted". */
  hash: string | null;
  /** When it was registered (ms since 1970, as file times are). */
  at: number;
  expiresAt: number;
}

const live = new Map<string, Registration[]>();

const key = (path: string): string => {
  const full = resolve(path);
  return process.platform === 'win32' || process.platform === 'darwin' ? full.toLowerCase() : full;
};

export const contentHash = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');

function add(path: string, hash: string | null, ttlMs: number): void {
  const now = Date.now();
  const k = key(path);
  const entries = (live.get(k) ?? []).filter((e) => e.expiresAt > now);
  entries.push({ hash, at: now, expiresAt: now + ttlMs });
  live.set(k, entries);
  // A long-running server would otherwise keep one dead key per file it ever wrote.
  if (live.size > 256) {
    for (const [other, list] of live) {
      const rest = list.filter((e) => e.expiresAt > now);
      if (rest.length) live.set(other, rest);
      else live.delete(other);
    }
  }
}

/** The server is about to write `bytes` to `path`. */
export function registerWrite(path: string, bytes: Buffer | string, ttlMs = WRITE_TTL_MS): void {
  add(path, contentHash(bytes), ttlMs);
}

/** The server is about to move, delete or create `path` (that path only). */
export function registerPath(path: string, ttlMs = WRITE_TTL_MS): void {
  add(path, null, ttlMs);
}

/**
 * The server is about to delete the folder `dir`, or move it to `to`: every file in it is
 * registered by its exact path (and its new one), so nothing else arriving there is hidden.
 */
export function registerTree(dir: string, to?: string, ttlMs = WRITE_TTL_MS): void {
  registerPath(dir, ttlMs);
  if (to) registerPath(to, ttlMs);
  let entries;
  try {
    entries = readdirSync(dir, { recursive: true, withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const abs = join(entry.parentPath, entry.name);
    registerPath(abs, ttlMs);
    if (to) registerPath(join(to, relative(dir, abs)), ttlMs);
  }
}

function entries(k: string, now: number): Registration[] {
  const list = (live.get(k) ?? []).filter((e) => e.expiresAt > now);
  if (list.length) live.set(k, list);
  else live.delete(k);
  return list;
}

/** A file the watcher saw: when it was last written, and its bytes (read only if needed). */
export interface SeenFile {
  mtimeMs: number;
  read(): Buffer | null;
}

/** Leeway for file times, which some file systems round (FAT and exFAT to 2 seconds are not covered). */
const CLOCK_SLACK_MS = 50;

/**
 * Whether an event at `path` is the server's own. `file` is the file when it exists, or null when
 * it is gone.
 */
export function isOwnChange(path: string, file: SeenFile | null): boolean {
  const now = Date.now();
  const k = key(path);
  const mine = entries(k, now);
  if (mine.length === 0) return false;
  // Moved or deleted by the app, and not written since.
  if (mine.some((e) => e.hash === null && (file === null || file.mtimeMs <= e.at + CLOCK_SLACK_MS))) return true;
  if (file === null) return false; // gone, and no move or delete was registered
  const bytes = file.read();
  if (bytes === null) return false;
  const hash = contentHash(bytes);
  return mine.some((e) => e.hash === hash);
}

/** Forget everything (tests). */
export function clearWriteRegistry(): void {
  live.clear();
}
