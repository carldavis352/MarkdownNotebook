import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';
import { registerWrite } from '../live/writeRegistry.js';

/**
 * Write a file so that anyone reading it (another editor, a sync client, this app after a crash)
 * sees either all of the old text or all of the new, never half of it: the bytes go to a temporary
 * file beside the target, are flushed to disk, and then the temporary file is renamed over it.
 */

/** Part of every temporary file's name, so the tree can skip one a crash left behind. */
export const TEMP_MARK = '.mn-tmp-';

let counter = 0;

/** Windows refuses a rename while another program (a virus scanner, OneDrive) holds the file. */
const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES']);

/** Rename, trying again for a moment while another program holds the target (Windows). */
export function renameRetrying(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      if (attempt >= 5 || !BUSY.has((err as NodeJS.ErrnoException).code ?? '')) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1));
    }
  }
}

/**
 * `data` is text (written as UTF-8) or bytes. `mode` is the new file's permissions where the system
 * has them (0o600: only its owner may read it), set from the start, never loosened afterwards.
 */
export function writeFileAtomic(path: string, data: string | Buffer, { mode = 0o666 }: { mode?: number } = {}): void {
  // A dot first, so the tree and other editors treat it as hidden while it exists.
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  const temp = `${path.slice(0, slash + 1)}.${path.slice(slash + 1)}${TEMP_MARK}${process.pid}-${counter++}`;
  const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  // So the folder watcher knows this change is the app's own, not someone else's.
  registerWrite(path, bytes);
  let fd: number | undefined = openSync(temp, 'wx', mode);
  try {
    writeSync(fd, bytes);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameRetrying(temp, path);
  } catch (err) {
    if (fd !== undefined) closeSync(fd);
    rmSync(temp, { force: true });
    throw err;
  }
}
