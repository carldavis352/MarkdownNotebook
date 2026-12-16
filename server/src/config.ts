import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { checkExcludes } from './notebooks/registry.js';
import { nameProblem } from './notes/paths.js';
import { readOlderSettings, type OlderSettings } from './older/settings.js';

/**
 * The settings, from `config.json`. Which file is used:
 *
 *   1. the path in the `MARKDOWN_NOTEBOOK_CONFIG` environment variable;
 *   2. the user's own settings file (`userConfigPath`), where the Windows installer writes it;
 *   3. `config.json` beside the app (a copy unpacked from the archive, or a checkout).
 *
 * No file at all is fine: the app starts with the defaults and says that no notes folder is set.
 * `config.example.json` lists every setting.
 */
export interface Config {
  /** The notebook: the folder the notes are in, an absolute path. Null until one is chosen. */
  notesRoot: string | null;
  /** TCP port. `MARKDOWN_NOTEBOOK_PORT` overrides it. */
  port: number;
  /** Addresses to listen on. Only this computer by default: there is no sign-in. */
  bind: string[];
  /** Host names the app may also be opened under (a reverse proxy's, say). */
  allowedHosts: string[];
  /** Folder in the notebook for attachments. */
  attachmentsDir: string;
  /** The largest attachment that can be uploaded, in megabytes. */
  maxUploadMB: number;
  /** Folder in the notebook for daily notes. */
  dailyFolder: string;
  /** Folder in the notebook for templates. */
  templatesFolder: string;
  /** Keep version history with git. */
  history: boolean;
  /**
   * Where git keeps the history: outside the notebook, so a sync client never touches it. Null
   * means the default, `history.git` in the app's state folder (`stateDir`).
   */
  historyGitDir: string | null;
  /** A backup of the history (one file), somewhere that is synced. */
  historyBackupPath: string | null;
  /** The shortest time between two backups, in minutes (default 60). A quiet notebook writes none. */
  historyBackupMinutes: number;
  /**
   * Shared history: a file inside the notebook (absolute here; a path from the top of the notebook
   * in config.json, such as `.history/notebook.bundle`). The computer that keeps the history writes
   * it there as one git bundle, beside the notes, so whatever syncs the notes carries it; computers
   * that don't keep history read versions from it. See history/shared.ts. Null: not shared.
   */
  historyShare: string | null;
  /** Google Drive sync, through the Drive API with the user's own OAuth client. Off by default. */
  drive: DriveConfig;
  /**
   * Paths or patterns in the notebook never synced to other places (Google Drive sync, and sync
   * between your own computers), on top of `drive.exclude`. Each notebook can have its own list
   * (the notebook settings).
   */
  syncExclude: string[];
  /** Files bigger than this many megabytes are left out of the history. */
  historyMaxFileMB: number;
  /**
   * Folders that other notebooks may be added from (see notebooks/roots.ts). Adding a notebook
   * gives the browser read and write access to its folder, so only folders under one of these can
   * be added. Default: the user's home folder.
   */
  notebookRoots: string[];
  /**
   * Whether config.json sets `notebookRoots` itself. When the app listens beyond this computer
   * (`bind` has an address other than loopback), existing folders can be added as notebooks only
   * if it does.
   */
  notebookRootsSet: boolean;
  /** Where a new notebook's folder is made when none is chosen. Null: `notebooks` in the state folder. */
  notebooksDir: string | null;
  /** Peer sync with the app's other copies (remote/): see docs/peer-sync.md. */
  sync: SyncConfig;
  /** The built web app to serve. Found beside the server when not set. */
  clientDir?: string;
  /** What config.json had from an older install (see older/settings.ts), when it had anything. */
  older?: OlderSettings;
}

export interface SyncConfig {
  /** Folders or files (notebook-relative) that devices may never read or write through peer sync. */
  exclude: string[];
  /** The largest file a device may send, in megabytes. */
  maxFileMB: number;
  /** Also sync files other programs run (Obsidian plugins and snippets, .vscode). Off: see remote/manifest.ts. */
  allowPluginFiles: boolean;
  /** The most the notebook may hold, in megabytes, after a device's file is written. */
  maxNotebookMB: number;
  /** Space that must stay free on the disk, in megabytes, after a device's file is written. */
  minFreeMB: number;
  /** This computer's name, for a notebook here that is a copy of one on another server. Null: the computer's own. */
  device: string | null;
  /**
   * Hosts (or host:port) besides Tailscale's that a copy of a notebook on another server may
   * connect to (see remote/remote-guard.ts).
   */
  allowedRemotes: string[];
  /** For such a copy: more deletes than this in one pass wait to be allowed. */
  maxDeletesPerPass: number;
}

export interface DriveConfig {
  enabled: boolean;
  /** The OAuth client (a Desktop app) downloaded from Google Cloud. Outside the notebook. */
  secretsPath: string;
  /** Where the refresh token is kept: the app's state folder, outside the notebook. */
  tokenPath: string;
  /** The folder the app makes in My Drive for the notebook. */
  folderName: string;
  /** How often to sync, in seconds. */
  intervalSeconds: number;
  /** Paths (globs, from the top of the notebook) that are never synced. */
  exclude: string[];
  /** Files larger than this many megabytes are not synced. */
  maxFileMB: number;
  /** More deletes than this in one sync (either way) wait for the person to allow them. */
  maxDeletesPerPass: number;
  /**
   * What the app asks Google for, until the person chooses in the Google Drive panel: `file`, only
   * the files and folders it makes (`drive.file`), or `full`, the whole Drive (`drive`), so a
   * notebook can sync with any folder already there.
   */
  scope: DriveScope;
}

export type DriveScope = 'file' | 'full';

export const DEFAULT_PORT = 8870;
export const DEFAULT_DRIVE_FOLDER = 'Markdown Notebook';
export const DEFAULT_MAX_UPLOAD_MB = 50;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

const fail = (msg: string): never => {
  throw new ConfigError(`config.json: ${msg}`);
};

/** `~/Notes` and relative paths, made absolute. */
function absolute(path: string, baseDir: string): string {
  const full = /^~(?=$|[\\/])/.test(path) ? join(homedir(), path.slice(1)) : path;
  return isAbsolute(full) ? resolve(full) : resolve(baseDir, full);
}

function optionalPath(raw: Record<string, unknown>, key: string, baseDir: string): string | null {
  const v = raw[key];
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || v.trim() === '') fail(`"${key}" must be the path of a folder or file`);
  return absolute((v as string).trim(), baseDir);
}

/**
 * A folder inside the notebook (`Daily`, or `Journal/Daily`): every name in it must be one the app
 * accepts for a folder of notes. Not `.git` or `.obsidian` (tool folders), not `con` or `nul`
 * (Windows device names), and no name ending in a space or a dot.
 */
function folderName(raw: Record<string, unknown>, key: string, dflt: string): string {
  const v = raw[key] ?? dflt;
  if (typeof v !== 'string' || v.length > 200 || v.includes('\\')) return fail(`"${key}" must be a folder inside the notebook, such as "${dflt}"`);
  for (const name of v.split('/')) {
    const problem = nameProblem(name);
    if (problem) fail(`"${key}" can't be "${v}": ${problem}`);
  }
  return v;
}

/** Validate a raw settings object. Everything has a default; relative paths are from `baseDir`. */
export function normalizeConfig(raw: unknown, baseDir: string): Config {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new ConfigError('config.json must contain a JSON object');
  // Keys from an older install are read as the keys they became; the new ones win.
  const { raw: o, older } = readOlderSettings(raw as Record<string, unknown>, baseDir);

  const port = o.port ?? DEFAULT_PORT;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) fail('"port" must be a whole number from 1 to 65535');

  const rawBind = o.bind ?? ['127.0.0.1'];
  const bind = typeof rawBind === 'string' ? [rawBind] : rawBind;
  if (!Array.isArray(bind) || bind.length === 0 || bind.some((b) => typeof b !== 'string' || b.trim() === '')) {
    fail('"bind" must be an address, or a list of addresses');
  }

  const allowedHosts = o.allowedHosts ?? [];
  if (!Array.isArray(allowedHosts) || allowedHosts.some((h) => typeof h !== 'string' || !/^[\w.-]{1,253}$/.test(h))) {
    fail('"allowedHosts" must be a list of host names');
  }

  const maxUploadMB = o.maxUploadMB ?? DEFAULT_MAX_UPLOAD_MB;
  if (typeof maxUploadMB !== 'number' || !Number.isFinite(maxUploadMB) || maxUploadMB <= 0 || maxUploadMB > 4096) {
    fail('"maxUploadMB" must be a number of megabytes from 1 to 4096');
  }

  const history = o.history ?? true;
  if (typeof history !== 'boolean') fail('"history" must be true or false');

  const backupMinutes = o.historyBackupMinutes ?? 60;
  if (typeof backupMinutes !== 'number' || !Number.isInteger(backupMinutes) || backupMinutes < 1 || backupMinutes > 10_080) {
    fail('"historyBackupMinutes" must be a whole number of minutes from 1 to 10080 (a week)');
  }

  const notesRoot = optionalPath(o, 'notesRoot', baseDir);
  const maxMB = o.historyMaxFileMB ?? 50;
  if (typeof maxMB !== 'number' || !(maxMB > 0) || maxMB > 2000) fail('"historyMaxFileMB" must be a number of megabytes, from 1 to 2000');

  // Set only when it is a list: null or any other value is refused, never taken as the default.
  if (o.notebookRoots !== undefined && !Array.isArray(o.notebookRoots)) fail('"notebookRoots" must be a list of folders, such as ["~/Notes"]');
  const rawRoots = o.notebookRoots === undefined ? ['~'] : o.notebookRoots;
  if (!Array.isArray(rawRoots) || rawRoots.length > 50 || rawRoots.some((r) => typeof r !== 'string' || r.trim() === '')) {
    fail('"notebookRoots" must be a list of folders');
  }

  const config: Config = {
    notesRoot,
    port: port as number,
    bind: (bind as string[]).map((b) => b.trim()),
    allowedHosts: allowedHosts as string[],
    attachmentsDir: folderName(o, 'attachmentsDir', 'attachments'),
    maxUploadMB: maxUploadMB as number,
    dailyFolder: folderName(o, 'dailyFolder', 'Daily'),
    templatesFolder: folderName(o, 'templatesFolder', 'Templates'),
    history: history as boolean,
    historyGitDir: optionalPath(o, 'historyGitDir', baseDir),
    historyBackupPath: optionalPath(o, 'historyBackupPath', baseDir),
    historyBackupMinutes: backupMinutes as number,
    historyShare: shareFile(o['historyShare'], notesRoot),
    drive: driveConfig(o.drive, baseDir, notesRoot),
    syncExclude: excludeList(o.syncExclude),
    historyMaxFileMB: maxMB as number,
    notebookRoots: (rawRoots as string[]).map((r) => absolute(r.trim(), baseDir)),
    notebookRootsSet: Array.isArray(o.notebookRoots),
    notebooksDir: optionalPath(o, 'notebooksDir', baseDir),
    sync: syncConfig(o.sync),
  };
  const within = (inner: string | null, outer: string | null): boolean => {
    if (!inner || !outer) return false;
    const rel = relative(outer, inner);
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  };
  if (within(config.historyGitDir, config.notesRoot) || within(config.notesRoot, config.historyGitDir)) {
    fail('"historyGitDir" must be outside the notes folder: a sync program would corrupt a git repository inside it');
  }
  if (within(config.historyBackupPath, config.historyGitDir)) fail('"historyBackupPath" must be outside "historyGitDir"');
  const clientDir = optionalPath(o, 'clientDir', baseDir);
  if (clientDir) config.clientDir = clientDir;
  if (older.used.length > 0 || older.warnings.length > 0 || !older.dailyFolderSet || !older.templatesFolderSet) config.older = older;
  return config;
}

/**
 * `historyShare`: a file in the notebook, given from its top with `/` (`.history/notebook.bundle`).
 * Each name in it is checked; it can't leave the notebook or be the notebook itself.
 */
function shareFile(raw: unknown, notesRoot: string | null): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const bad = (): never => fail('"historyShare" must be a file inside the notebook, from its top, such as ".history/notebook.bundle"');
  if (typeof raw !== 'string' || raw.length > 200 || raw.includes('\\') || raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) bad();
  const names = (raw as string).split('/');
  for (const name of names) {
    // eslint-disable-next-line no-control-regex
    if (name === '' || name === '.' || name === '..' || /[\u0000-\u001f:*?"<>|]/.test(name) || /[. ]$/.test(name)) bad();
  }
  if (!notesRoot) return null;
  const full = resolve(notesRoot, ...names);
  if (!within(notesRoot, full) || full === resolve(notesRoot)) bad();
  return full;
}

function excludeList(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  const { list, problem } = checkExcludes(raw);
  return list ?? fail(`"syncExclude" can't be used: ${problem}`);
}

/** Whether `path` is `dir` or inside it. */
function within(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** The `drive` block. Its files must be outside the notebook, so they are never synced or shared. */
function driveConfig(raw: unknown, baseDir: string, notesRoot: string | null): DriveConfig {
  if (raw !== undefined && (typeof raw !== 'object' || raw === null || Array.isArray(raw))) fail('"drive" must be an object');
  const o = (raw ?? {}) as Record<string, unknown>;
  const enabled = o.enabled ?? false;
  if (typeof enabled !== 'boolean') fail('"drive.enabled" must be true or false');
  const secretsPath = optionalPath(o, 'secretsPath', baseDir) ?? join(baseDir, 'secrets.json');
  const tokenPath = optionalPath(o, 'tokenPath', baseDir) ?? join(stateDir(), 'drive-token.json');
  for (const [key, path] of [['secretsPath', secretsPath], ['tokenPath', tokenPath]] as const) {
    if (notesRoot && within(notesRoot, path)) fail(`"drive.${key}" must be outside the notes folder, so it is never synced or shared`);
  }
  const folderName = o.folderName ?? DEFAULT_DRIVE_FOLDER;
  if (typeof folderName !== 'string' || nameProblem(folderName) !== null) fail('"drive.folderName" must be a folder name, such as "Markdown Notebook"');
  const intervalSeconds = o.intervalSeconds ?? 60;
  if (typeof intervalSeconds !== 'number' || !Number.isFinite(intervalSeconds) || intervalSeconds < 15 || intervalSeconds > 86_400) {
    fail('"drive.intervalSeconds" must be a number of seconds from 15 to 86400');
  }
  const exclude = o.exclude ?? [];
  if (!Array.isArray(exclude) || exclude.some((e) => typeof e !== 'string' || e.trim() === '' || e.length > 200)) {
    fail('"drive.exclude" must be a list of paths or patterns, such as "Private/**"');
  }
  const maxFileMB = o.maxFileMB ?? 100;
  if (typeof maxFileMB !== 'number' || !Number.isFinite(maxFileMB) || maxFileMB <= 0 || maxFileMB > 1024) {
    fail('"drive.maxFileMB" must be a number of megabytes from 1 to 1024');
  }
  const maxDeletesPerPass = o.maxDeletesPerPass ?? 20;
  if (typeof maxDeletesPerPass !== 'number' || !Number.isInteger(maxDeletesPerPass) || maxDeletesPerPass < 0 || maxDeletesPerPass > 100_000) {
    fail('"drive.maxDeletesPerPass" must be a whole number from 0 to 100000');
  }
  const scope = o.scope ?? 'file';
  if (scope !== 'file' && scope !== 'full') fail('"drive.scope" must be "file" (only what the app makes, the default) or "full" (the whole Drive)');
  return {
    enabled: enabled as boolean,
    scope: scope as DriveScope,
    secretsPath,
    tokenPath,
    folderName: folderName as string,
    intervalSeconds: intervalSeconds as number,
    exclude: (exclude as string[]).map((e) => e.trim()),
    maxFileMB: maxFileMB as number,
    maxDeletesPerPass: maxDeletesPerPass as number,
  };
}

/** The `sync` block: what peer sync leaves out, and how big a file a device may send. */
function syncConfig(raw: unknown): SyncConfig {
  if (raw !== undefined && (typeof raw !== 'object' || raw === null || Array.isArray(raw))) fail('"sync" must be an object');
  const o = (raw ?? {}) as Record<string, unknown>;
  const exclude = o.exclude ?? [];
  if (!Array.isArray(exclude) || exclude.length > 200 || exclude.some((e) => typeof e !== 'string' || e.trim() === '' || e.length > 200 || e.includes('\\'))) {
    fail('"sync.exclude" must be a list of folders or files in the notebook, such as "Private"');
  }
  const maxFileMB = o.maxFileMB ?? 512;
  if (typeof maxFileMB !== 'number' || !Number.isFinite(maxFileMB) || maxFileMB <= 0 || maxFileMB > 4096) {
    fail('"sync.maxFileMB" must be a number of megabytes from 1 to 4096');
  }
  const device = o.device ?? null;
  if (device !== null && (typeof device !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} ._'-]{0,63}$/u.test(device))) {
    fail('"sync.device" must be a name of letters, digits, spaces, dots and dashes, at most 64');
  }
  const allowedRemotes = o.allowedRemotes ?? [];
  if (!Array.isArray(allowedRemotes) || allowedRemotes.length > 50 || allowedRemotes.some((h) => typeof h !== 'string' || !/^[\w.:[\]-]{1,260}$/.test(h))) {
    fail('"sync.allowedRemotes" must be a list of host names or addresses, such as "notes.example.com:8870"');
  }
  const maxDeletesPerPass = o.maxDeletesPerPass ?? 20;
  if (typeof maxDeletesPerPass !== 'number' || !Number.isInteger(maxDeletesPerPass) || maxDeletesPerPass < 0) fail('"sync.maxDeletesPerPass" must be a whole number');
  const allowPluginFiles = o.allowPluginFiles ?? false;
  if (typeof allowPluginFiles !== 'boolean') fail('"sync.allowPluginFiles" must be true or false');
  const maxNotebookMB = o.maxNotebookMB ?? 20_480;
  if (typeof maxNotebookMB !== 'number' || !Number.isFinite(maxNotebookMB) || maxNotebookMB <= 0) fail('"sync.maxNotebookMB" must be a number of megabytes');
  const minFreeMB = o.minFreeMB ?? 1024;
  if (typeof minFreeMB !== 'number' || !Number.isFinite(minFreeMB) || minFreeMB < 0) fail('"sync.minFreeMB" must be a number of megabytes');
  return {
    exclude: (exclude as string[]).map((e) => e.trim()),
    maxFileMB: maxFileMB as number,
    allowPluginFiles: allowPluginFiles as boolean,
    maxNotebookMB: maxNotebookMB as number,
    minFreeMB: minFreeMB as number,
    device: device as string | null,
    allowedRemotes: allowedRemotes as string[],
    maxDeletesPerPass: maxDeletesPerPass as number,
  };
}

/** The user's own settings file (it may not exist yet). */
export function userConfigPath(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Markdown Notebook', 'config.json');
  return join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'markdown-notebook', 'config.json');
}

/**
 * The app's own state folder (version history, the list of notebooks, the Google Drive token and
 * sync state), outside the notes and the settings: `%LOCALAPPDATA%\Markdown Notebook` on Windows,
 * `~/.local/state/markdown-notebook` elsewhere, or the folder in `MARKDOWN_NOTEBOOK_STATE_DIR`
 * (development and the demo use their own). The Linux service may write there; its settings
 * folder is read-only to it.
 */
export function stateDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.MARKDOWN_NOTEBOOK_STATE_DIR) return resolve(env.MARKDOWN_NOTEBOOK_STATE_DIR);
  if (platform === 'win32') return join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Markdown Notebook');
  return join(env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'markdown-notebook');
}

/** Where the history repository is: `historyGitDir`, or `history.git` in the state folder. */
export function historyGitDir(config: Pick<Config, 'historyGitDir'>, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  return config.historyGitDir ?? join(stateDir(env, platform), 'history.git');
}

/** Which settings file applies (it may not exist). */
export function configPath(appDir: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.MARKDOWN_NOTEBOOK_CONFIG) return resolve(env.MARKDOWN_NOTEBOOK_CONFIG);
  const user = userConfigPath(env, platform);
  if (existsSync(user)) return user;
  const beside = join(appDir, 'config.json');
  return existsSync(beside) ? beside : user;
}

/** The raw settings in a file; `{}` when there is none. A byte-order mark (Notepad) is fine. */
export function readRawConfig(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {};
  const text = readFileSync(path, 'utf8');
  let raw: unknown;
  try {
    raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (err) {
    throw new ConfigError(`${path} is not valid JSON: ${(err as Error).message}`);
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new ConfigError(`${path} must contain a JSON object`);
  return raw as Record<string, unknown>;
}

export function loadConfig(path: string): Config {
  return normalizeConfig(readRawConfig(path), dirname(path));
}

/** A port from `MARKDOWN_NOTEBOOK_PORT`, or undefined when it is not set or not a port. */
export function portFromEnv(env: NodeJS.ProcessEnv = process.env): number | undefined {
  const port = Number(env.MARKDOWN_NOTEBOOK_PORT);
  return env.MARKDOWN_NOTEBOOK_PORT && Number.isInteger(port) && port > 0 && port < 65536 ? port : undefined;
}

export type NotesState = 'ready' | 'not-set' | 'missing';

/** Whether the notes folder can be used now. Asked each time: a synced or removable drive comes and goes. */
export function notesState(config: Pick<Config, 'notesRoot'>): NotesState {
  if (!config.notesRoot) return 'not-set';
  try {
    return statSync(config.notesRoot).isDirectory() ? 'ready' : 'missing';
  } catch {
    return 'missing';
  }
}

/** Whether an address in `bind` reaches only this computer: 127.0.0.0/8, ::1 or localhost. */
export function isLoopback(address: string): boolean {
  const a = address.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (a === 'localhost' || a === '::1' || a === '0:0:0:0:0:0:0:1') return true;
  const v4 = a.startsWith('::ffff:') ? a.slice(7) : a;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4);
}

/** Whether the app can be reached from other computers (any `bind` address that is not loopback, 0.0.0.0 and :: included). */
export const listensBeyondThisComputer = (config: Pick<Config, 'bind'>): boolean => config.bind.some((b) => !isLoopback(b));
