import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configPath, historyGitDir, loadConfig, stateDir } from '../config.js';
import { NOTEBOOK_STATE_DIR, readEntries } from '../notebooks/registry.js';
import { importOlderHistory } from './older.js';

/**
 * `npm run history:import`: bring an older install's versions into a notebook's history, the
 * same way as the History panel's button (see older.ts: the older history is copied from, never
 * run). For a history the panel can't reach: one kept outside the notebook (`--from`), or another
 * notebook's (`--notebook`).
 */

const USAGE = `Usage: npm run history:import -- [--notebook <id>] [--from <folder>]

  --notebook <id>   the notebook (default: the one in config.json)
  --from <folder>   the older history's folder, a full path: a ".git" folder, or the folder an
                    older install kept it in (its "historyGitDir"). Default: the notebook's .git

Markdown Notebook's own version history must have started for that notebook (open it once with
history on). The older history is only read.`;

class UsageError extends Error {}

function parseArgs(argv: string[]): { notebook: string | null; from: string | null; help: boolean } {
  const out = { notebook: null as string | null, from: null as string | null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (!v) throw new UsageError(`${a} needs a value.`);
      return v;
    };
    if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--notebook') out.notebook = value();
    else if (a === '--from') out.from = value();
    else throw new UsageError(`Unknown option "${a}".`);
  }
  return out;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }
  const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
  const config = loadConfig(configPath(appDir));
  const state = stateDir();
  let root = config.notesRoot;
  let gitDir = historyGitDir(config);
  if (args.notebook && args.notebook !== 'default') {
    const entry = readEntries(state).find((e) => e.id === args.notebook);
    if (!entry?.root) throw new UsageError(`There is no notebook "${args.notebook}".`);
    root = entry.root;
    gitDir = join(state, NOTEBOOK_STATE_DIR, entry.id, 'history.git');
  }
  if (!root) throw new UsageError('No notes folder is set: put "notesRoot" in config.json.');
  if (args.from && !isAbsolute(args.from)) throw new UsageError('--from must be a full path.');
  const source = args.from ? resolve(args.from) : join(root, '.git');
  if (!existsSync(join(gitDir, 'HEAD'))) throw new UsageError('That notebook has no version history yet. Open it in Markdown Notebook once with version history on, then run this again.');
  const { versions } = await importOlderHistory({ gitDir, workTree: root, stateDir: dirname(gitDir) }, source);
  console.log(versions ? `Brought in ${versions} older version${versions === 1 ? '' : 's'}. They are in the History panel.` : 'The older versions are in the history already.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error(err instanceof UsageError ? `${err.message}\n\n${USAGE}` : `Could not bring in the older history: ${(err as Error).message}`);
    process.exit(1);
  });
}
