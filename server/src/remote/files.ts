import { createHash } from 'node:crypto';
import { createWriteStream, readdirSync, rmdirSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { checkSyncPath, parentOf } from '../notes/paths.js';
import { SYNC_TMP_MARKER } from './manifest.js';

let counter = 0;

/** A file was larger than the receiver takes. */
export class TooLarge extends Error {}

/**
 * Where a checked notebook-relative path is under `root` on this computer. Every path from the
 * other side goes through notes/paths.ts first, so it can't lead outside `root`.
 */
export function absPath(root: string, relPath: string): string {
  return resolve(root, ...checkSyncPath(relPath));
}

/**
 * A temporary name beside the target, on the same disk so the final rename is atomic, carrying
 * the mark every watcher and scan skips.
 */
export function tempPathFor(abs: string): string {
  return join(dirname(abs), `.${basename(abs)}${SYNC_TMP_MARKER}${process.pid}.${counter++}`);
}

/**
 * Stream bytes into `tmp`, hashing them on the way, and stopping at `maxBytes`. The caller compares
 * the hash with what the sender said it sent before the file goes anywhere: a connection that
 * drops halfway leaves a short temporary file, never a short note.
 */
export async function receiveToTemp(
  source: Readable | AsyncIterable<Uint8Array>,
  tmp: string,
  maxBytes = Number.POSITIVE_INFINITY,
): Promise<{ hash: string; size: number }> {
  const hash = createHash('sha256');
  let size = 0;
  const tap = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      size += chunk.length;
      if (size > maxBytes) {
        cb(new TooLarge(`more than ${maxBytes} bytes`));
        return;
      }
      hash.update(chunk);
      cb(null, chunk);
    },
  });
  try {
    await pipeline(source, tap, createWriteStream(tmp, { flags: 'wx', flush: true }));
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  return { hash: hash.digest('hex'), size };
}

/**
 * Remove folders a sync deletion left empty, up to (never including) the root. A folder deleted on
 * one computer arrives as each of its files being deleted; without this the folder itself would
 * linger, empty, on every other one.
 */
export function pruneEmptyParents(root: string, relPath: string): void {
  let dir = parentOf(relPath);
  while (dir) {
    try {
      const abs = absPath(root, dir);
      if (readdirSync(abs).length > 0) return;
      rmdirSync(abs);
    } catch {
      return;
    }
    dir = parentOf(dir);
  }
}

/** The folder listing's own spelling of a name, or null: for disks that ignore case. */
export function exactName(abs: string): string | null {
  try {
    const want = basename(abs);
    const names = readdirSync(dirname(abs));
    if (names.includes(want)) return want;
    const folded = want.toLowerCase();
    return names.find((n) => n.toLowerCase() === folded) ?? null;
  } catch {
    return null;
  }
}
