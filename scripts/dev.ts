// The server for development, on port 8871 with its own settings and notebook in data/dev
// (gitignored), so it never touches a Markdown Notebook you use. The first run copies the invented
// demo notebook there. The web app with live reload: `npm run dev:client`, on port 4871.
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(import.meta.url), '../..');
const dev = join(root, 'data/dev');
const config = join(dev, 'config.json');
const notebook = join(dev, 'notebook');

mkdirSync(dev, { recursive: true });
if (!existsSync(notebook)) cpSync(join(root, 'scripts/demo/notebook'), notebook, { recursive: true });
// Paths relative to this file: data/dev/notebook and data/dev/history.git. The demo notebook uses
// the recommended layout: daily notes in Calendar. Written only when there is none ('wx').
try {
  writeFileSync(config, `${JSON.stringify({ notesRoot: 'notebook', historyGitDir: 'history.git', dailyFolder: 'Calendar' }, null, 2)}\n`, { flag: 'wx' });
} catch (err) {
  if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
}

const tsx = join(root, 'node_modules/tsx/dist/cli.mjs');
const child = spawn(process.execPath, [tsx, 'watch', 'src/server.ts'], {
  cwd: join(root, 'server'),
  stdio: 'inherit',
  env: { ...process.env, MARKDOWN_NOTEBOOK_PORT: '8871', MARKDOWN_NOTEBOOK_CONFIG: config, MARKDOWN_NOTEBOOK_STATE_DIR: join(dev, 'state') },
});
child.on('exit', (code) => (process.exitCode = code ?? 1));
