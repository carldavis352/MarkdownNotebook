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

function renameRetrying(from: string, to: string): void {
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

export function writeFileAtomic(path: string, text: string): void {
  // A dot first, so the tree and other editors treat it as hidden while it exists.
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  const temp = `${path.slice(0, slash + 1)}.${path.slice(slash + 1)}${TEMP_MARK}${process.pid}-${counter++}`;
  const bytes = Buffer.from(text, 'utf8');
  // So the folder watcher knows this change is the app's own, not someone else's.
  registerWrite(path, bytes);
  let fd: number | undefined = openSync(temp, 'wx');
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
