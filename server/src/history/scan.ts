import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * What the history must leave out of the notebook, found before each version is saved:
 *
 *   - folders that are git repositories of their own (a `.git` inside). git would store such a
 *     folder as a pointer to that other repository (or refuse to save anything at all, if it has
 *     no commits yet), so the notes in it would silently not be in the history;
 *   - files bigger than the limit (`historyMaxFileMB`), which would make the history, and its
 *     backup, huge.
 *
 * Folders and files whose names start with a dot are skipped, as the history leaves them out.
 */

export interface Scan {
  /** Notebook-relative folders that are git repositories. */
  repos: string[];
  /** Notebook-relative files over the size limit. */
  big: string[];
}

export function scanNotebook(root: string, maxBytes: number): Scan {
  const repos: string[] = [];
  const big: string[] = [];
  const walk = (dir: string, rel: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (rel && entries.some((e) => e.name === '.git')) {
      repos.push(rel);
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(dir, e.name), path);
      else if (e.isFile()) {
        const size = statSync(join(dir, e.name), { throwIfNoEntry: false })?.size ?? 0;
        if (size > maxBytes) big.push(path);
      }
    }
  };
  walk(root, '');
  return { repos: repos.sort(), big: big.sort() };
}

/**
 * A notebook-relative path as a line of a gitignore file that matches exactly that path: each
 * character with a meaning there (`\ * ? [ ] !` and a leading `#`) is escaped, and so are
 * trailing spaces.
 */
export function ignoreLine(path: string, folder = false): string {
  let out = '';
  for (const ch of path) out += '\\*?[]!#'.includes(ch) ? `\\${ch}` : ch;
  // Trailing spaces would otherwise be dropped.
  let end = out.length;
  while (end > 0 && out[end - 1] === ' ') end--;
  out = out.slice(0, end) + '\\ '.repeat(out.length - end);
  return `/${out}${folder ? '/' : ''}`;
}
