import { closeSync, constants, cpSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { Config } from '../config.js';
import { TokenStore } from '../drive/auth.js';
import { validFolderId } from '../drive/chooser.js';
import { FULL_DRIVE_SCOPE } from '../drive/google.js';
import { HISTORY_CHOICE_FILE } from '../history/switch.js';
import { writeFileAtomic } from '../notes/atomicWrite.js';
import { locateSync, nameProblem, syncPathProblem } from '../notes/paths.js';
import { isPrivate } from '../notes/private.js';
import { DEFAULT_ID, entriesFrom, NOTEBOOK_STATE_DIR, NOTEBOOKS_FILE, validId, writeEntries, type NotebookEntry } from '../notebooks/registry.js';
import { OLDER_DAILY_FOLDER } from './settings.js';

/**
 * What an older install remembered, brought in once, the first time the app starts with it.
 *
 * The app this one replaces kept the same kinds of records under other names, beside its
 * config.json: the Google Drive sign-in (`drive-token.json`), what the last Drive sync agreed on
 * (`drive-sync-state.json`), the Drive folder chosen (`drive-folder.json`), the list of notebooks
 * (`notebooks.json`), each computer's history switch (`history-enabled.json`), and peer sync's
 * records (`sync-hub-hashes.json`, and a notebook copy's `replica/` folder). Without them the
 * first sync would compare everything afresh and the other notebooks would be gone from the list.
 *
 * Each is looked for, by its old name, beside the settings file in use and in the state folder,
 * and brought in only when today's file is not there yet: nothing the app already has is
 * replaced. Every file is checked (a plain file, not a link, not too big, the shape expected) and
 * written in today's shape; one that doesn't pass is left where it is and said in the log. Files
 * are never read from inside a notebook folder (a synced folder could carry anything), and the
 * old files are left in place.
 */

const MAX_BYTES = 64 * 1024 * 1024;
/** An older install's titles file at the top of a notebook (a sign the notebook came from one). */
const MIGRATION_META_FILE = 'migration-meta.json';

export interface OlderStateOptions {
  /** The folder of the settings file in use. */
  settingsDir: string;
  /** The app's state folder. */
  stateDir: string;
  log: (message: string) => void;
}

const within = (dir: string, path: string): boolean => {
  const rel = relative(resolve(dir), resolve(path));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

/**
 * Bring in what an older install remembered. Changes `config` where the old records decide
 * something (the Drive folder, the daily notes folder). Says what it brought in, by name.
 */
export function importOlderState(config: Config, { settingsDir, stateDir, log }: OlderStateOptions): string[] {
  const brought: string[] = [];
  const places = [...new Set([resolve(settingsDir), resolve(stateDir)])];
  const roots: string[] = config.notesRoot ? [config.notesRoot] : [];

  /** An old file's JSON: a plain file, outside every notebook, not too big; else null (said why). */
  const readOld = (path: string): unknown => {
    if (roots.some((root) => within(root, path))) {
      log(`not reading ${path}: it is inside a notebook folder`);
      return null;
    }
    let fd: number | null = null;
    try {
      // Opened first (not following a link where the system can say so), then checked.
      try {
        fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      } catch {
        log(`not reading ${path}: it can't be opened, or is a link`);
        return null;
      }
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > MAX_BYTES || lstatSync(path).isSymbolicLink()) {
        log(`not reading ${path}: it is not a plain file of a usable size`);
        return null;
      }
      const buf = Buffer.alloc(stat.size);
      const n = readSync(fd, buf, 0, buf.length, 0);
      const text = buf.subarray(0, n).toString('utf8');
      return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as unknown;
    } catch (err) {
      log(`not reading ${path}: ${(err as Error).message}`);
      return null;
    } finally {
      if (fd !== null) closeSync(fd);
    }
  };
  const firstOld = (names: string[], extra: (string | null)[] = [], dirs = places): { path: string; raw: unknown } | null => {
    for (const path of [...extra.filter((p): p is string => !!p), ...dirs.flatMap((dir) => names.map((n) => join(dir, n)))]) {
      if (!existsSync(path)) continue;
      const raw = readOld(path);
      if (raw !== null) return { path, raw };
    }
    return null;
  };
  const write = (path: string, data: unknown, mode = 0o600): void => {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileAtomic(path, `${JSON.stringify(data, null, 2)}\n`, { mode });
  };
  const obj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

  // The list of notebooks first: its roots are folders never to read from.
  const newList = join(stateDir, NOTEBOOKS_FILE);
  let entries: NotebookEntry[] = [];
  if (!existsSync(newList)) {
    const old = places.filter((dir) => dir !== resolve(stateDir)).map((dir) => join(dir, NOTEBOOKS_FILE)).find((p) => existsSync(p));
    const raw = old ? obj(readOld(old)) : null;
    if (old && raw && Array.isArray(raw['notebooks'])) {
      const list = (raw['notebooks'] as unknown[]).map((item) => {
        const e = obj(item);
        if (!e) return item;
        const root = typeof e['root'] === 'string' && e['root'].trim() ? resolve(dirname(old), e['root'].trim()) : undefined;
        // That app put daily notes in Calendar unless told otherwise, and read templates from its one
        // folder for them: kept for a notebook that has that folder.
        const found = e['templatesFolder'] === undefined && root ? olderTemplatesIn(root, (m) => log(`notebook "${String(e['id'])}": ${m}`)) : null;
        const templates = found ? { templatesFolder: found } : {};
        return { ...e, ...(root ? { root } : {}), dailyFolder: e['dailyFolder'] ?? OLDER_DAILY_FOLDER, ...templates };
      });
      entries = entriesFrom({ notebooks: list }, (m) => log(`older ${m}`));
      if (entries.length > 0) {
        writeEntries(stateDir, entries);
        brought.push('the list of notebooks');
      }
    }
  }
  for (const e of entries) if (e.root) roots.push(e.root);

  // Google Drive: the sign-in, the folder, and what the last sync agreed on (config.json's notebook).
  if (config.drive.enabled && config.notesRoot) {
    if (!existsSync(config.drive.tokenPath)) {
      const old = firstOld(['drive-token.json']);
      const t = obj(old?.raw);
      if (old && resolve(old.path) !== resolve(config.drive.tokenPath)) {
        const refreshToken = t?.['refreshToken'];
        if (typeof refreshToken === 'string' && refreshToken.length > 0 && refreshToken.length < 4096) {
          // That app asked for the whole Drive; a token it saved without saying is for that.
          const scope = typeof t?.['scope'] === 'string' ? (t['scope'] as string) : FULL_DRIVE_SCOPE;
          new TokenStore(config.drive.tokenPath).save({ refreshToken, scope, account: null, connectedAt: typeof t?.['obtainedAt'] === 'string' ? (t['obtainedAt'] as string) : '' });
          brought.push('the Google Drive sign-in');
        } else log(`not using ${old.path}: it holds no sign-in`);
      }
    }
    const dir = join(stateDir, NOTEBOOK_STATE_DIR, DEFAULT_ID, 'drive');
    const folderFile = join(dir, 'folder.json');
    const syncFile = join(dir, 'sync.json');
    const name = config.drive.folderName;
    let chosenId: string | null = null;
    if (!existsSync(folderFile)) {
      const old = obj(firstOld(['drive-folder.json'])?.raw);
      if (old && validFolderId(old['id'])) chosenId = old['id'];
    }
    if (!existsSync(syncFile) && !existsSync(join(dirname(config.drive.tokenPath), 'drive-sync.json'))) {
      // Only the record named in, or kept beside, this config.json: it is the one for this notebook
      // (that app kept one per config.json), never one left in the state folder by something else.
      const old = firstOld(['drive-sync-state.json'], [config.older?.driveStatePath ?? null], [resolve(settingsDir)]);
      const root = config.notesRoot;
      const here = (path: string): boolean => {
        try {
          return statSync(locateSync(root, path), { throwIfNoEntry: false })?.isFile() === true;
        } catch {
          return false;
        }
      };
      const state = old ? convertDriveState(old.raw, root, name, here) : null;
      if (state) {
        write(syncFile, state);
        brought.push('the last Google Drive sync');
        chosenId ??= state.folderId;
      } else if (old) log(`not using ${old.path}: it is not a sync record this app can read`);
    }
    if (chosenId && !existsSync(folderFile)) {
      // The folder that app synced with, by its id: found again wherever it is in the Drive.
      write(folderFile, { chosen: { id: chosenId, name, location: '' } });
      brought.push('the Google Drive folder');
    }
    if (config.older?.driveFolderNested && !existsSync(folderFile)) {
      config.drive.enabled = false;
      log('WARNING: "driveFolder" names a folder inside another, and no record of which folder it is was found, so Google Drive sync is off: turn on "drive.enabled", connect, and choose the folder with Change folder in the Google Drive panel.');
    }
  }

  // Each computer's history switch, and peer sync's records, per notebook.
  const notebooks = [{ id: DEFAULT_ID, newDir: stateDir, oldDirs: places }, ...entries.filter((e) => e.id !== DEFAULT_ID && validId(e.id)).map((e) => ({ id: e.id, newDir: join(stateDir, NOTEBOOK_STATE_DIR, e.id), oldDirs: places.map((p) => join(p, NOTEBOOK_STATE_DIR, e.id)) }))];
  for (const nb of notebooks) {
    const choice = join(nb.newDir, HISTORY_CHOICE_FILE);
    const oldChoice = nb.oldDirs.map((d) => join(d, HISTORY_CHOICE_FILE)).find((p) => p !== choice && existsSync(p));
    if (!existsSync(choice) && oldChoice) {
      const enabled = obj(readOld(oldChoice))?.['enabled'];
      if (typeof enabled === 'boolean') {
        write(choice, { enabled }, 0o666);
        brought.push(`the version history switch${nb.id === DEFAULT_ID ? '' : ` of "${nb.id}"`}`);
      }
    }
    const hashes = join(nb.newDir, 'sync', 'hub-hashes.json');
    const oldHashes = nb.oldDirs.map((d) => join(d, 'sync-hub-hashes.json')).find((p) => existsSync(p));
    if (!existsSync(hashes) && oldHashes) {
      const raw = obj(readOld(oldHashes));
      const kept = raw ? Object.fromEntries(Object.entries(raw).filter(([, v]) => validHash(v))) : null;
      if (kept && Object.keys(kept).length > 0) {
        write(hashes, kept, 0o666);
        brought.push(`peer sync's records${nb.id === DEFAULT_ID ? '' : ` of "${nb.id}"`}`);
      }
    }
    const replica = join(nb.newDir, 'replica');
    const oldReplica = nb.id === DEFAULT_ID ? undefined : nb.oldDirs.map((d) => join(d, 'replica')).find((p) => p !== replica && existsSync(join(p, 'replica-state.json')));
    if (oldReplica && !existsSync(replica) && !roots.some((root) => within(root, oldReplica)) && statSync(oldReplica).isDirectory() && obj(readOld(join(oldReplica, 'replica-state.json')))) {
      cpSync(oldReplica, replica, { recursive: true, dereference: false, verbatimSymlinks: true, filter: (src) => !lstatSync(src).isSymbolicLink() });
      brought.push(`the copy of "${nb.id}" on another server`);
    }
  }

  // That app's daily notes folder, for a notebook that still has it.
  const root = config.notesRoot;
  const olderInstall = root !== null && (brought.length > 0 || (config.older?.used.length ?? 0) > 0 || existsSync(join(root, MIGRATION_META_FILE)));
  if (root && olderInstall && config.older && !config.older.dailyFolderSet && config.dailyFolder !== OLDER_DAILY_FOLDER) {
    if (isDir(join(root, OLDER_DAILY_FOLDER)) && !isDir(join(root, config.dailyFolder))) {
      config.dailyFolder = OLDER_DAILY_FOLDER;
      brought.push(`daily notes in "${OLDER_DAILY_FOLDER}"`);
    }
  }
  // And its templates folder: that app read templates from there only.
  if (root && olderInstall && config.older && !config.older.templatesFolderSet && !isDir(join(root, ...config.templatesFolder.split('/')))) {
    const found = olderTemplatesIn(root, log);
    if (found) {
      config.templatesFolder = found;
      brought.push(`templates in "${found}"`);
    }
  }
  return brought;
}

const isDir = (p: string): boolean => statSync(p, { throwIfNoEntry: false })?.isDirectory() === true;

/** Folders in `dir` (real ones, not links), by name. */
function foldersIn(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.isSymbolicLink())
      .map((e) => e.name);
  } catch {
    return [];
  }
}

const isTemplates = (name: string): boolean => name.toLowerCase() === 'templates';

/**
 * The older app's templates folder in a notebook: a `templates` folder (any case) inside a
 * top-level folder, as older installs used, given from the top (`Planning/templates`); never in the
 * private folder (notes/private.ts), which stays out of the way of everything automatic. Null when
 * the notebook has a templates folder at its top, has none of them, or has several (then it is said
 * in the log: `templatesFolder` must choose).
 */
function olderTemplatesIn(root: string, log: (message: string) => void): string | null {
  const top = foldersIn(root).filter((name) => !name.startsWith('.') && !nameProblem(name) && !isPrivate(name));
  if (top.some(isTemplates)) return null;
  const found = top.flatMap((name) =>
    foldersIn(join(root, name))
      .filter((inner) => isTemplates(inner) && !nameProblem(inner))
      .map((inner) => `${name}/${inner}`),
  );
  if (found.length > 1) {
    log(`templates: ${found.length} folders named "templates" inside top-level folders, so none is used; set "templatesFolder" to the one to use`);
    return null;
  }
  return found[0] ?? null;
}

const validHash = (v: unknown): boolean => {
  const h = v as { size?: unknown; mtimeMs?: unknown; hash?: unknown } | null;
  return !!h && typeof h.size === 'number' && typeof h.mtimeMs === 'number' && typeof h.hash === 'string' && h.hash.length <= 128;
};

/** A folder as a disk compares it: its real place, in one case where the disk ignores case. */
function sameFolder(a: string, b: string): boolean {
  const norm = (p: string) => {
    let full = resolve(p);
    try {
      full = realpathSync.native(full);
    } catch {
      // not there: as written
    }
    return process.platform === 'win32' || process.platform === 'darwin' ? full.toLowerCase() : full;
  };
  return norm(a) === norm(b);
}

/**
 * The older app's record of the last Drive sync, in today's shape (see drive/syncState.ts). Null
 * when it isn't such a record, or it says it is another folder's.
 *
 * What is kept is only what can't do harm: a file both sides agreed on (the same MD5 on each), at a
 * path peer sync's own checks accept, that is in the notebook now (`exists`). A record entry for a
 * file that isn't here would read as "deleted here" and trash it in Drive; left out, the sync looks
 * at that file afresh and brings it down instead. Everything else is looked at afresh too.
 */
export function convertDriveState(raw: unknown, notesRoot: string, folderName: string, exists: (path: string) => boolean): { folderId: string | null } & Record<string, unknown> | null {
  const o = raw as { folderId?: unknown; entries?: unknown; folders?: unknown; notesRoot?: unknown; root?: unknown } | null;
  if (!o || typeof o !== 'object' || typeof o.entries !== 'object' || o.entries === null || Array.isArray(o.entries)) return null;
  for (const said of [o.notesRoot, o.root]) {
    if (said !== undefined && (typeof said !== 'string' || !sameFolder(said, notesRoot))) return null;
  }
  const files: Record<string, { id: string; md5: string; size: number; mtimeMs: number }> = {};
  for (const [path, v] of Object.entries(o.entries as Record<string, unknown>)) {
    const e = v as { fileId?: unknown; remoteMd5?: unknown; localMd5?: unknown; size?: unknown; mtimeMs?: unknown } | null;
    if (!e || !validFolderId(e.fileId) || typeof e.remoteMd5 !== 'string' || e.remoteMd5 !== e.localMd5 || !/^[a-f0-9]{32}$/.test(e.remoteMd5)) continue;
    if (syncPathProblem(path) !== null || !exists(path)) continue;
    files[path] = { id: e.fileId, md5: e.remoteMd5, size: Number(e.size) || 0, mtimeMs: Number(e.mtimeMs) || 0 };
  }
  const folders: Record<string, string> = {};
  if (o.folders && typeof o.folders === 'object' && !Array.isArray(o.folders)) {
    for (const [path, id] of Object.entries(o.folders as Record<string, unknown>)) {
      if (validFolderId(id) && (path === '' || syncPathProblem(path) === null)) folders[path] = id;
    }
  }
  const folderId = validFolderId(o.folderId) ? o.folderId : null;
  if (!folderId) return null;
  return {
    version: 1,
    notesRoot,
    folderName,
    folderId,
    // Drive's list of changes starts afresh: the first sync lists both sides in full, with these records.
    pageToken: null,
    folders,
    files,
    conflicts: [],
    lastSync: null,
    lastFull: 0,
    pending: {},
    approved: {},
  };
}
