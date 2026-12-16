import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AiRules } from '../notebooks/layout.js';
import { DEFAULT_ID, entriesFrom, NOTEBOOK_STATE_DIR, NOTEBOOKS_FILE, type NotebookEntry } from '../notebooks/registry.js';

/**
 * Which notebook the MCP server serves, among the app's, to apply that notebook's AI access rules
 * (its `ai` setting in notebooks.json, see notebooks/layout.ts). The app's settings are the one
 * place a person sets them; this server only reads them, and never writes them.
 *
 *   - Local mode: the notebook whose folder is the one served (config.json's is `default`).
 *   - Drive mode: the notebook the app on this computer syncs with the Drive folder served (its
 *     records in `<state>/notebook-state/<id>/drive/`). On a computer without the app, there is
 *     none: `MCP_READ_PATHS` and `MCP_WRITE_PATHS` set the same limits.
 *
 * No notebook, or one without `ai`: null, and the server's own rules apply as before. A list of
 * notebooks that is there but can't be read throws: the host then lets AI apps reach nothing, as
 * the rules it may hold can't be known.
 */

/** The app's notebooks, as the app reads them; none when there is no list yet. */
function entries(stateDir: string): NotebookEntry[] {
  const file = join(stateDir, NOTEBOOKS_FILE);
  if (!existsSync(file)) return [];
  const text = readFileSync(file, 'utf8');
  return entriesFrom(JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text));
}

/** One folder as the disk compares it: in one case where the disk ignores case. */
function sameFolder(a: string, b: string): boolean {
  const norm = (p: string) => {
    const full = resolve(p).normalize('NFC');
    return process.platform === 'win32' || process.platform === 'darwin' ? full.toLowerCase() : full;
  };
  return norm(a) === norm(b);
}

const copy = (ai: AiRules | undefined): AiRules | null => (ai ? { read: [...ai.read], write: [...ai.write] } : null);

/** The rules of the app's notebook in `root`, or null. */
export function accessForRoot(stateDir: string, configRoot: string | null, root: string): AiRules | null {
  const list = entries(stateDir);
  const entry: NotebookEntry | undefined =
    configRoot && sameFolder(configRoot, root) ? list.find((e) => e.id === DEFAULT_ID) : list.find((e) => e.id !== DEFAULT_ID && e.root && sameFolder(e.root, root));
  return copy(entry?.ai);
}

/** The Drive folder ids a notebook's sync uses, from its records. */
function driveFolderIds(stateDir: string, id: string): string[] {
  const dir = join(stateDir, NOTEBOOK_STATE_DIR, id, 'drive');
  const read = (name: string): Record<string, unknown> | null => {
    try {
      const o = JSON.parse(readFileSync(join(dir, name), 'utf8')) as unknown;
      return typeof o === 'object' && o !== null ? (o as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  const ids: string[] = [];
  const synced = read('sync.json')?.['folderId'];
  if (typeof synced === 'string') ids.push(synced);
  const chosen = (read('folder.json')?.['chosen'] as { id?: unknown } | undefined)?.id;
  if (typeof chosen === 'string') ids.push(chosen);
  return ids;
}

/** The rules of the app's notebook that syncs with this Drive folder, or null. */
export function accessForDriveFolder(stateDir: string, folderId: string): AiRules | null {
  const entry = entries(stateDir).find((e) => e.ai && driveFolderIds(stateDir, e.id).includes(folderId));
  return copy(entry?.ai);
}
