import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { writeFileAtomic } from '../notes/atomicWrite.js';
import { nameProblem } from '../notes/paths.js';
import { checkServerUrl } from '../remote/hub-client.js';

/**
 * The list of notebooks: `notebooks.json` in the app's state folder.
 *
 * The notebook in config.json (`notesRoot`) is always there, with the id `default`, and `/api/*`
 * still means it. Every other notebook is an entry here. The list is the app's own file, not part
 * of config.json: on Linux the settings folder may be read-only to the service, and on Windows the
 * installer owns the settings. The notebooks' folders are never in it, and nor is it in them.
 *
 *   { "notebooks": [
 *       { "id": "default", "name": "Notes" },                       a new name for config.json's
 *       { "id": "acme-co", "name": "Acme Co", "root": "C:\\Users\\you\\Acme Co",
 *         "history": true, "dailyFolder": "Daily", "templatesFolder": "Templates",
 *         "attachmentsDir": "attachments" } ] }
 *
 * `root` is absent only for `default`. The other settings are optional: config.json's apply.
 */

export const NOTEBOOKS_FILE = 'notebooks.json';
/** Each notebook's own state (its version history), by id, in the state folder. */
export const NOTEBOOK_STATE_DIR = 'notebook-state';
/** The id of config.json's notebook. */
export const DEFAULT_ID = 'default';
/** Notebooks one app serves, config.json's included. Each has a watcher and a history. */
export const MAX_NOTEBOOKS = 20;
export const MAX_NAME = 80;

const ID = /^[a-z0-9-]{1,40}$/;
/** Words in the notebooks API's own routes (`/api/notebooks/check`): never a notebook's id. */
const RESERVED = new Set(['check']);
export const validId = (id: unknown): id is string => typeof id === 'string' && ID.test(id) && !RESERVED.has(id);

export interface NotebookEntry {
  /** In URLs (`/api/notebooks/<id>/…`) and the browser's keys; it never changes. */
  id: string;
  /** What the app shows. Renaming changes only this. */
  name: string;
  /** The folder, absolute. Absent for `default`, whose folder is config.json's `notesRoot`. */
  root?: string;
  history?: boolean;
  dailyFolder?: string;
  templatesFolder?: string;
  attachmentsDir?: string;
  /**
   * A copy of a notebook on another Markdown Notebook (peer sync, see remote/replica.ts): that
   * app's address, `http(s)://host:port`, and the notebook's id there.
   */
  remote?: RemoteSpec;
}

export interface RemoteSpec {
  url: string;
  notebook: string;
}

/** `{ url, notebook }` checked: an http(s) address with nothing after the port, and a notebook id. */
export function remoteIssue(value: unknown): string | null {
  const o = value as Record<string, unknown> | null;
  if (typeof o !== 'object' || o === null || Array.isArray(o)) return 'The other server needs an address and a notebook.';
  if (typeof o['url'] !== 'string') return "The other server's address is missing.";
  try {
    checkServerUrl(o['url']);
  } catch (err) {
    return `The other server's address can't be used: ${(err as Error).message}.`;
  }
  if (!validId(o['notebook'])) return "The notebook's id on the other server must be its letters, digits and dashes (in its address, /api/notebooks/<id>), or \"default\".";
  return null;
}

/** Why a notebook's name can't be used, or null. */
export function nameIssue(name: unknown): string | null {
  if (typeof name !== 'string') return 'A notebook needs a name.';
  const trimmed = name.trim();
  if (!trimmed) return 'A notebook needs a name.';
  if (trimmed.length > MAX_NAME) return `A notebook's name can be at most ${MAX_NAME} characters.`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return "A notebook's name cannot contain control characters.";
  return null;
}

/** `Garden Journal` → `garden-journal`: an id made from a name. */
export function slugify(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/, '');
  return slug && slug !== DEFAULT_ID && validId(slug) ? slug : 'notebook';
}

/** A folder name for a new notebook from its name, safe on Windows, macOS and Linux. */
export function folderNameFor(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[. ]+|[. ]+$/g, '')
    .slice(0, 60)
    .trim();
  return cleaned && !nameProblem(cleaned) ? cleaned : 'Notebook';
}

/** A folder inside a notebook (`Daily`, `Journal/Daily`), checked as config.json's are. */
function folderSetting(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 200 || value.includes('\\')) return null;
  return value.split('/').every((n) => nameProblem(n) === null) ? value : null;
}

/** One entry, checked; null (with the reason logged) when it can't be used. */
function parseEntry(item: unknown, log: (m: string) => void): NotebookEntry | null {
  const o = (item ?? {}) as Record<string, unknown>;
  const skip = (why: string): null => {
    log(`${NOTEBOOKS_FILE}: skipping a notebook: ${why}`);
    return null;
  };
  if (!validId(o['id'])) return skip('its "id" must be 1 to 40 lowercase letters, digits and dashes');
  const id = o['id'];
  if (nameIssue(o['name'])) return skip(`"${id}" has no usable name`);
  const entry: NotebookEntry = { id, name: (o['name'] as string).trim() };
  if (id !== DEFAULT_ID) {
    const root = o['root'];
    if (typeof root !== 'string' || !isAbsolute(root)) return skip(`"${id}" needs "root", the full path of its folder`);
    entry.root = resolve(root);
  }
  if (o['history'] !== undefined) {
    if (typeof o['history'] !== 'boolean') return skip(`"${id}": "history" must be true or false`);
    entry.history = o['history'];
  }
  if (o['remote'] !== undefined && id !== DEFAULT_ID) {
    const issue = remoteIssue(o['remote']);
    if (issue) return skip(`"${id}": ${issue}`);
    const r = o['remote'] as RemoteSpec;
    entry.remote = { url: checkServerUrl(r.url), notebook: r.notebook };
  }
  for (const key of ['dailyFolder', 'templatesFolder', 'attachmentsDir'] as const) {
    if (o[key] === undefined) continue;
    const folder = folderSetting(o[key]);
    if (folder === null) return skip(`"${id}": "${key}" must be a folder inside the notebook`);
    entry[key] = folder;
  }
  return entry;
}

/** The entries in `notebooks.json` (none when there is no file). A broken file is reported, not fatal. */
export function readEntries(stateDir: string, log: (m: string) => void = () => undefined): NotebookEntry[] {
  const file = join(stateDir, NOTEBOOKS_FILE);
  if (!existsSync(file)) return [];
  let raw: unknown;
  try {
    const text = readFileSync(file, 'utf8');
    raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (err) {
    log(`${NOTEBOOKS_FILE} could not be read (${(err as Error).message}); only config.json's notebook is served`);
    return [];
  }
  const list = (raw as { notebooks?: unknown } | null)?.notebooks;
  if (!Array.isArray(list)) {
    log(`${NOTEBOOKS_FILE} has no "notebooks" list; only config.json's notebook is served`);
    return [];
  }
  const entries: NotebookEntry[] = [];
  for (const item of list) {
    const entry = parseEntry(item, log);
    if (!entry) continue;
    if (entries.some((e) => e.id === entry.id)) {
      log(`${NOTEBOOKS_FILE}: skipping a second notebook with the id "${entry.id}"`);
      continue;
    }
    entries.push(entry);
  }
  return entries;
}

export function writeEntries(stateDir: string, entries: NotebookEntry[]): void {
  const file = join(stateDir, NOTEBOOKS_FILE);
  mkdirSync(dirname(file), { recursive: true });
  writeFileAtomic(file, `${JSON.stringify({ notebooks: entries }, null, 2)}\n`);
}
