import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appVersion, createApp } from './app.js';
import { configPath, ConfigError, loadConfig, notesState, portFromEnv, type Config } from './config.js';
import { ChangeHub } from './live/events.js';
import { watchFolder } from './live/watcher.js';
import { notesChanged } from './notes/search.js';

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

  const notes = notesState(config);
  if (notes === 'not-set') log(`no notes folder is set: put "notesRoot" in ${settings}`);
  else if (notes === 'missing') log(`the notes folder ${config.notesRoot} is not there (yet); the app waits for it`);
  else log(`notes in ${config.notesRoot}`);

  if (!config.clientDir) {
    const built = join(appDir, 'client/dist/client/browser');
    if (existsSync(join(built, 'index.html'))) config.clientDir = built;
    else log('the web app is not built (npm run build); only the API is served');
  }

  const hub = new ChangeHub();
  const app = createApp(config, appVersion(), hub);
  // Changes made outside the app (another editor, a sync program) reach the open pages too.
  if (config.notesRoot) {
    watchFolder(config.notesRoot, {
      onChange: (paths) => {
        log(`${paths.length} change${paths.length === 1 ? '' : 's'} from outside the app`);
        notesChanged();
        hub.publish({ paths, origin: null });
      },
    });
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

  const shutdown = () => process.exit(0);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  // The Windows tray program holds this pipe open: when it goes, however it goes, so does the server.
  if (process.env.MARKDOWN_NOTEBOOK_PARENT === 'stdin') process.stdin.on('end', shutdown).on('error', shutdown).resume();
}

main();
