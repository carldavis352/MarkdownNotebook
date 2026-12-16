import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { watchFolder, type FolderWatcher } from '../live/watcher.js';
import { slugify, validId } from '../notebooks/registry.js';
import { DEVICE_NAME } from './hub.js';
import { checkServerUrl, notebookUrl } from './hub-client.js';
import { ReplicaSync } from './replica.js';

/**
 * The sync client: keeps folders on this computer in step with notebooks on the server (the hub),
 * with nothing else of the app. It is what runs on a laptop whose notes are edited in Obsidian.
 * Built into one file (`npm run build:sync-client`) that needs only Node.js.
 *
 *   node sync-client.mjs [--config path/to/sync-client.json] [--once] [--allow-deletes | --keep-files]
 *
 * Many deletes at once (more than `maxDeletesPerPass`, default 20, or a tenth of the files), or a
 * server that suddenly lists nothing, wait: nothing is deleted. Stop the client and run it once
 * with `--allow-deletes` to make them, or with `--keep-files` to put the files back where they went
 * from.
 *
 * `sync-client.json` (see packaging/sync-client/sync-client.example.json):
 *
 *   { "server": "http://100.64.0.10:8870",
 *     "device": "Robin laptop",
 *     "folders": [ { "notebook": "garden-journal", "path": "C:\\Users\\you\\Notes\\Garden Journal",
 *                    "exclude": ["Private"] } ] }
 *
 * Optional: `intervalSeconds` (default 10), `stateDir` (default `sync-state` beside the config),
 * `maxFileMB` (default 512), `maxDeletesPerPass` (default 20), `allowPluginFiles` (default false:
 * Obsidian plugins and snippets and .vscode never sync, see remote/manifest.ts).
 * The notebook `default` is the one in the server's config.json.
 *
 * It never stops for a sync problem. A server out of reach is normal for a laptop: it is tried
 * again, less and less often, for as long as the client runs, and what changed meanwhile goes
 * across when it answers again.
 */

interface FolderSpec {
  notebook: string;
  path: string;
  exclude?: string[];
}

export interface ClientConfig {
  server: string;
  device: string;
  intervalSeconds: number;
  maxFileMB: number;
  maxDeletesPerPass: number;
  allowPluginFiles: boolean;
  stateDir: string;
  folders: FolderSpec[];
}

const LOG_MAX_BYTES = 5 * 1024 * 1024;

export class ClientConfigError extends Error {}

/** `sync-client.json`, checked. Relative paths are from the file's own folder. */
export function parseClientConfig(raw: unknown, configDir: string): ClientConfig {
  const fail = (m: string): never => {
    throw new ClientConfigError(m);
  };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) fail('the settings must be a JSON object');
  const o = raw as Record<string, unknown>;
  let server = '';
  try {
    server = checkServerUrl(typeof o.server === 'string' ? o.server : '');
  } catch (err) {
    fail(`"server": ${(err as Error).message}`);
  }
  const folders = o.folders;
  if (!Array.isArray(folders) || folders.length === 0 || folders.length > 50) fail('"folders" must list at least one folder (at most 50)');
  const specs = (folders as unknown[]).map((f, i): FolderSpec => {
    const e = (f ?? {}) as Record<string, unknown>;
    if (!validId(e.notebook)) fail(`folders[${i}].notebook must be a notebook's id on the server, such as "garden-journal" (or "default")`);
    if (typeof e.path !== 'string' || !isAbsolute(e.path)) fail(`folders[${i}].path must be the full path of a folder`);
    const spec: FolderSpec = { notebook: e.notebook as string, path: resolve(e.path as string) };
    if (e.exclude !== undefined) {
      if (!Array.isArray(e.exclude) || e.exclude.some((x) => typeof x !== 'string' || x.trim() === '' || x.length > 200)) fail(`folders[${i}].exclude must be a list of folders or files`);
      spec.exclude = (e.exclude as string[]).map((x) => x.trim().replace(/\\/g, '/'));
    }
    return spec;
  });
  for (let i = 0; i < specs.length; i++) {
    for (let j = 0; j < i; j++) {
      const rel = relative(specs[j]!.path, specs[i]!.path);
      const rel2 = relative(specs[i]!.path, specs[j]!.path);
      const inside = (r: string) => r === '' || (!r.startsWith('..') && !isAbsolute(r));
      if (inside(rel) || inside(rel2)) fail(`folders[${j}] and folders[${i}] overlap: each folder can sync with one notebook`);
    }
  }
  let device = typeof o.device === 'string' && o.device.trim() ? o.device.trim() : hostname();
  if (!DEVICE_NAME.test(device)) {
    if (typeof o.device === 'string' && o.device.trim()) fail('"device" must be letters, digits, spaces, dots and dashes, at most 64');
    device = 'Laptop';
  }
  const interval = o.intervalSeconds ?? 10;
  if (typeof interval !== 'number' || !(interval >= 2) || interval > 3600) fail('"intervalSeconds" must be a number from 2 to 3600');
  const stateDir = typeof o.stateDir === 'string' && o.stateDir.trim() ? o.stateDir.trim() : 'sync-state';
  const state = isAbsolute(stateDir) ? resolve(stateDir) : resolve(configDir, stateDir);
  for (const f of specs) {
    const rel = relative(f.path, state);
    if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) fail('"stateDir" must be outside every synced folder');
  }
  const maxFileMB = o.maxFileMB ?? 512;
  if (typeof maxFileMB !== 'number' || !(maxFileMB > 0) || maxFileMB > 4096) fail('"maxFileMB" must be a number of megabytes from 1 to 4096');
  const maxDeletes = o.maxDeletesPerPass ?? 20;
  if (typeof maxDeletes !== 'number' || !Number.isInteger(maxDeletes) || maxDeletes < 0) fail('"maxDeletesPerPass" must be a whole number');
  const allowPluginFiles = o.allowPluginFiles ?? false;
  if (typeof allowPluginFiles !== 'boolean') fail('"allowPluginFiles" must be true or false');
  return {
    server,
    device,
    intervalSeconds: interval as number,
    maxFileMB: maxFileMB as number,
    maxDeletesPerPass: maxDeletes as number,
    allowPluginFiles: allowPluginFiles as boolean,
    stateDir: state,
    folders: specs,
  };
}

/** One state folder per pairing, so two folders never share a base. */
export function pairingStateDir(stateDir: string, folder: FolderSpec): string {
  return join(stateDir, `${slugify(folder.notebook === 'default' ? 'notes' : folder.notebook)}-${createHash('sha256').update(folder.path).digest('hex').slice(0, 10)}`);
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** `--config`, else sync-client.json beside this script, else in the current folder. */
function configPath(): string {
  const given = arg('--config');
  if (given) return resolve(given);
  const here = join(dirname(fileURLToPath(import.meta.url)), 'sync-client.json');
  return existsSync(here) ? here : resolve('sync-client.json');
}

/**
 * A log line to the console and to a file. Each start sets the last run's log aside as `.1`, and
 * so does every 5 MB written, so the log never takes more than about 10 MB.
 */
function makeLogger(file: string): (line: string) => void {
  mkdirSync(dirname(file), { recursive: true });
  const setAside = (): void => {
    try {
      rmSync(`${file}.1`, { force: true });
      renameSync(file, `${file}.1`);
    } catch {
      // No log yet.
    }
  };
  setAside();
  let written = 0;
  return (line) => {
    const stamped = `${new Date().toISOString()} ${line.replace(/[\r\n]+/g, ' ')}\n`;
    console.log(stamped.trimEnd());
    try {
      if (written > LOG_MAX_BYTES) {
        setAside();
        written = 0;
      }
      appendFileSync(file, stamped);
      written += Buffer.byteLength(stamped);
    } catch {
      // Logging must never be what stops sync.
    }
  };
}

async function main(): Promise<void> {
  const path = configPath();
  let config: ClientConfig;
  try {
    if (!existsSync(path)) throw new ClientConfigError(`no settings at ${path}: copy sync-client.example.json to sync-client.json`);
    const text = readFileSync(path, 'utf8');
    let raw: unknown;
    try {
      raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    } catch (err) {
      throw new ClientConfigError(`${path} is not valid JSON: ${(err as Error).message}`);
    }
    config = parseClientConfig(raw, dirname(path));
  } catch (err) {
    console.error(`sync-client: ${(err as Error).message}`);
    process.exit(2);
  }
  const log = makeLogger(join(config.stateDir, 'sync-client.log'));
  const once = process.argv.includes('--once');
  const allowDeletes = process.argv.includes('--allow-deletes');
  const keepFiles = process.argv.includes('--keep-files');
  if (allowDeletes && keepFiles) {
    console.error('sync-client: --allow-deletes and --keep-files say opposite things: give one');
    process.exit(2);
  }
  if ((allowDeletes || keepFiles) && !once) {
    console.error('sync-client: --allow-deletes and --keep-files are for one pass: add --once (and stop the running client first)');
    process.exit(2);
  }

  log(`sync-client starting as "${config.device}", server ${config.server} (settings: ${path})`);
  const running: { replica: ReplicaSync; watcher: FolderWatcher | null }[] = [];
  for (const folder of config.folders) {
    const tag = `[${folder.notebook}]`;
    if (!existsSync(folder.path)) log(`${tag} the folder is not there yet; making ${folder.path}`);
    const replica = new ReplicaSync({
      root: folder.path,
      remote: notebookUrl(config.server, folder.notebook),
      stateDir: pairingStateDir(config.stateDir, folder),
      device: config.device,
      intervalMs: config.intervalSeconds * 1000,
      maxFileMB: config.maxFileMB,
      maxDeletesPerPass: config.maxDeletesPerPass,
      allowPluginFiles: config.allowPluginFiles,
      allowAllDeletes: allowDeletes,
      ...(folder.exclude ? { exclude: folder.exclude } : {}),
      log: (m) => log(`${tag} ${m}`),
    });
    log(`${tag} ${folder.path} <-> ${config.server}`);

    if (once) {
      try {
        replica.cleanTrash();
        await replica.syncNow();
        if (keepFiles && replica.status().waiting.length) {
          for (const w of replica.status().waiting) replica.decide(w.direction, false);
          await replica.syncNow();
        }
        const s = replica.status();
        log(
          `${tag} done: ${s.uploaded} up, ${s.downloaded} down, ${s.merged} merged, ${s.deletedLocal + s.deletedRemote} deleted, ` +
            `${s.conflicts.length} conflict(s), ${s.skipped.length} skipped, ${s.listed} kept here only (the server lists them)`,
        );
        for (const skip of s.skipped) log(`${tag}   skipped ${skip.path}: ${skip.reason}`);
        for (const w of s.waiting) {
          log(`${tag}   waiting: ${w.count} deletes ${w.direction === 'local' ? 'here (gone from the server)' : 'on the server (gone from here)'}; run with --once --allow-deletes or --keep-files`);
        }
      } catch (err) {
        log(`${tag} failed: ${(err as Error).message}`);
        process.exitCode = 1;
      }
      continue;
    }

    // Changes saved here go across within a second or two, not at the next poll. (The watcher
    // leaves out dot folders such as .obsidian: those go at the next full look, every 5 minutes.)
    const watcher = watchFolder(folder.path, { onChange: (paths) => replica.nudge(paths) });
    replica.start();
    running.push({ replica, watcher });
  }
  if (once) return;
  // The replicas' timers don't hold the process open on their own.
  const keepAlive = setInterval(() => undefined, 60_000);

  const shutdown = (): void => {
    log('sync-client stopping');
    clearInterval(keepAlive);
    void Promise.all(
      running.map(async (r) => {
        r.watcher?.close();
        await r.replica.stop();
      }),
    ).finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) void main();
