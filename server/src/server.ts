import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appVersion, createApp } from './app.js';
import { DriveConnection } from './drive/connection.js';
import { DriveHub } from './drive/hub.js';
import { configPath, ConfigError, historyGitDir, loadConfig, notesState, portFromEnv, stateDir, type Config } from './config.js';
import { History } from './history/history.js';
import { watchFolder } from './live/watcher.js';
import { Notebooks, type Notebook } from './notebooks/runtime.js';
import { olderNotice } from './older/settings.js';
import { importOlderState } from './older/state.js';
import { writeLocalKey } from './platform/localKey.js';

/** Markdown Notebook's entry point. Where its settings come from: see `config.ts`. */

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const log = (msg: string) => console.log(`[markdown-notebook] ${msg}`);

function readConfig(path: string): Config {
  try {
    return loadConfig(path);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    console.error(`[markdown-notebook] ${err.message}`);
    process.exit(1);
  }
}

function main(): void {
  const settings = configPath(appDir);
  const config = readConfig(settings);
  config.port = portFromEnv() ?? config.port;
  log(`version ${appVersion()}, settings ${existsSync(settings) ? settings : '(none yet: using the defaults)'}`);
  // An older install's settings and records keep working (older/): said once, keys and names only.
  let brought: string[] = [];
  try {
    brought = importOlderState(config, { settingsDir: dirname(settings), stateDir: stateDir(), log });
  } catch (err) {
    log(`an older install's records could not all be brought in: ${(err as Error).message}`);
  }
  const older = olderNotice(config.older, brought);
  if (older) log(older);
  for (const warning of config.older?.warnings ?? []) log(`WARNING: ${warning}`);

  const notes = notesState(config);
  if (notes === 'not-set') log(`no notes folder is set: put "notesRoot" in ${settings}`);
  else if (notes === 'missing') log(`the notes folder ${config.notesRoot} is not there (yet); the app waits for it`);
  else log(`notes in ${config.notesRoot}`);

  if (!config.clientDir) {
    const built = join(appDir, 'client/dist/client/browser');
    if (existsSync(join(built, 'index.html'))) config.clientDir = built;
    else log('the web app is not built (npm run build); only the API is served');
  }

  const drive = new DriveConnection(config.drive);
  if (config.drive.enabled) {
    const status = drive.status();
    log(`Google Drive sync: ${status.state}${status.detail ? ` (${status.detail})` : ''}`);
  }
  // Google Drive sync, one Drive folder per notebook, over the app's one connection. Files it
  // changed here are in search, in history, and on the open pages. (The folder watcher doesn't
  // report them: the sync registers its writes as the app's own.)
  const state = stateDir();
  const syncs = new DriveHub(drive, { stateDir: state });
  const notebooks: Notebooks = new Notebooks(config, {
    stateDir: state,
    // A notebook must not hold the settings or the app itself.
    protectedDirs: [dirname(settings), appDir],
    services: {
      history: (nb) => startHistory(nb),
      // Changes made outside the app (another editor, a sync program) reach the open pages too, are
      // saved as a version once they have settled (see Notebook.changedOutside), and tell Google
      // Drive sync which files to look at.
      watch: (nb, changed) => {
        if (!nb.config.notesRoot) return null;
        const watcher = watchFolder(nb.config.notesRoot, {
          onChange: (paths) => {
            log(`${paths.length} change${paths.length === 1 ? '' : 's'} from outside the app${nb.isDefault ? '' : ` in notebook "${nb.id}"`}`);
            changed(paths);
            syncs.hint(nb.id, paths);
          },
        });
        syncs.watching(nb.id, () => watcher.mode !== 'waiting');
        return watcher;
      },
      attach: (nb) => void syncs.attach(nb),
    },
  });
  if (config.sync.allowPluginFiles) log('WARNING: sync.allowPluginFiles is on: Obsidian plugins and .vscode sync, so any device that can reach this app can make your other computers run its code');
  const others = notebooks.all().length - 1;
  if (others > 0) log(`${others} other notebook${others === 1 ? '' : 's'} (started when first opened)`);
  // For the MCP server to know it is talking to this app (platform/localKey.ts).
  let localKey: string | undefined;
  try {
    localKey = writeLocalKey(stateDir());
  } catch (err) {
    log(`the local key could not be written (${(err as Error).message}): the MCP server will write notes itself`);
  }
  const app = createApp(config, appVersion(), { notebooks, drive, ...(localKey ? { localKey } : {}) });
  // config.json's notebook syncs from the start, and so does every other one that has synced
  // before: notes changed on another device come down even if it isn't opened here.
  notebooks.default.start();
  if (config.drive.enabled) for (const nb of notebooks.all()) if (!nb.isDefault && syncs.hasSynced(nb.id)) nb.start();
  // Copies of notebooks on other servers keep in step in the background, opened or not.
  for (const nb of notebooks.all()) {
    if (!nb.remote) continue;
    log(`notebook "${nb.id}" is a copy of "${nb.remote.notebook}" on ${nb.remote.url}`);
    nb.start();
  }
  for (const bind of config.bind) {
    const server = app.listen(config.port, bind, () => log(`open http://${bind.includes(':') ? `[${bind}]` : bind}:${config.port}`));
    server.on('error', (err: NodeJS.ErrnoException) => {
      console.error(
        err.code === 'EADDRINUSE'
          ? `[markdown-notebook] port ${config.port} is already in use on ${bind}. Is Markdown Notebook already running?`
          : `[markdown-notebook] cannot listen on ${bind}:${config.port}: ${err.message}`,
      );
      process.exit(1);
    });
  }

  // Save a last version of anything pending, but never hang on the way out.
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    const done = () => process.exit(0);
    setTimeout(done, 5000).unref();
    syncs.stopAll();
    void notebooks.closeAll().finally(done);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  // The Windows tray program holds this pipe open: when it goes, however it goes, so does the server.
  if (process.env.MARKDOWN_NOTEBOOK_PARENT === 'stdin') process.stdin.on('end', shutdown).on('error', shutdown).resume();
}

/** A notebook's version history, if it is on and it has a folder. Git's absence is reported by the history itself. */
function startHistory(nb: Notebook): History | null {
  const config = nb.config;
  // On or off on this computer: the choice made in the app (history-enabled.json), else the settings.
  if (!nb.historyEnabled || !config.notesRoot) return null;
  const gitDir = historyGitDir(config);
  const rel = relative(config.notesRoot, gitDir);
  if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) {
    log('version history is off: its folder would be inside the notes folder. Set "historyGitDir" to a folder outside it.');
    return null;
  }
  log(`version history${nb.isDefault ? '' : ` of notebook "${nb.id}"`} in ${gitDir}${config.historyShare ? `, shared in ${config.historyShare}` : ''}`);
  return new History({
    gitDir,
    workTree: config.notesRoot,
    stateDir: dirname(gitDir),
    backupPath: config.historyBackupPath,
    sharePath: config.historyShare,
    backupEveryMs: config.historyBackupMinutes * 60_000,
    maxFileBytes: config.historyMaxFileMB * 1024 * 1024,
  });
}

main();
