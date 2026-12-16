import { mkdtempSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * macOS keeps temporary folders in /private/var/folders, and the app refuses anything in /private
 * as a system folder, so notebooks made there in a test could not be added. On a Mac the tests'
 * temporary folders go in a folder of their own in the home folder instead, removed at the end.
 * The test processes are started after this, and take TMPDIR (and so os.tmpdir()) from it.
 */
export default function setup(): (() => void) | undefined {
  if (process.platform !== 'darwin') return undefined;
  const dir = mkdtempSync(join(homedir(), 'markdown-notebook-tests-'));
  process.env.TMPDIR = dir;
  return () => rmSync(dir, { recursive: true, force: true });
}
