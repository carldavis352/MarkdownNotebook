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
 *
 * The API, for any code that writes to the notebook (all of it must register, before writing):
 *
 *   registerWrite(path, bytes)   about to write these bytes to this file (writeFileAtomic does it)
 *   registerGone(path)           about to delete this file, or move it away from here
 *   registerArrival(path)        about to move a file here (its bytes are not known)
 *   registerTree(dir, to?)       about to delete a folder, or move it to `to`: every file in it
 *   isOwnChange(path, file)      for the watcher: is this event the app's own?
 *
 * A `gone` registration covers only the file disappearing: a file appearing there afterwards (a
 * sync program bringing it back) is reported. An `arrival` covers a file there that was last
 * written before the registration, not one written after it.
 */

/** How long a registration can match an event. */
export const WRITE_TTL_MS = 5_000;

type Kind = 'write' | 'gone' | 'arrival';

interface Registration {
  kind: Kind;
  /** Hash of the bytes written (`write` only). */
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

function add(path: string, kind: Kind, hash: string | null, ttlMs: number): void {
  const now = Date.now();
  const k = key(path);
  const entries = (live.get(k) ?? []).filter((e) => e.expiresAt > now);
  entries.push({ kind, hash, at: now, expiresAt: now + ttlMs });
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
  add(path, 'write', contentHash(bytes), ttlMs);
}

/** The same, for bytes known by their SHA-256 (a file streamed in by peer sync). */
export function registerWriteHash(path: string, hash: string, ttlMs = WRITE_TTL_MS): void {
  add(path, 'write', hash, ttlMs);
}

/** The server is about to delete the file or folder at `path`, or move it away from there. */
export function registerGone(path: string, ttlMs = WRITE_TTL_MS): void {
  add(path, 'gone', null, ttlMs);
}

/** The server is about to move a file or folder to `path` (or make a folder there). */
export function registerArrival(path: string, ttlMs = WRITE_TTL_MS): void {
  add(path, 'arrival', null, ttlMs);
}

/**
 * The server is about to delete the folder `dir`, or move it to `to`: every file in it is
 * registered by its exact path (and its new one), so nothing else arriving there is hidden.
 */
export function registerTree(dir: string, to?: string, ttlMs = WRITE_TTL_MS): void {
  registerGone(dir, ttlMs);
  if (to) registerArrival(to, ttlMs);
  let entries;
  try {
    entries = readdirSync(dir, { recursive: true, withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const abs = join(entry.parentPath, entry.name);
    registerGone(abs, ttlMs);
    if (to) registerArrival(join(to, relative(dir, abs)), ttlMs);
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
  if (file === null) return mine.some((e) => e.kind === 'gone');
  // Moved here by the app, and not written since.
  if (mine.some((e) => e.kind === 'arrival' && file.mtimeMs <= e.at + CLOCK_SLACK_MS)) return true;
  if (!mine.some((e) => e.kind === 'write')) return false;
  const bytes = file.read();
  if (bytes === null) return false;
  const hash = contentHash(bytes);
  return mine.some((e) => e.kind === 'write' && e.hash === hash);
}

/** Forget everything (tests). */
export function clearWriteRegistry(): void {
  live.clear();
}
