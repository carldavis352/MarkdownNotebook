// A throw-away Markdown Notebook with the invented demo notebook (scripts/demo/notebook): a copy
// in a temporary folder, deleted when it stops. For trying a change by hand (npm run demo, on port
// 8871, or DEMO_PORT) and for the documentation's pictures (npm run docs:screenshots). Needs npm run build.
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(import.meta.url), '../..');

export interface Demo {
  base: string;
  /** The copy of the demo notebook it serves, for changing a note as another program would. */
  notes: string;
  stop(): Promise<void>;
}

/** The app only ever shows the notebook folder's own name, so the temporary path stays private. */
export const DEMO_NOTEBOOK = 'Demo Notebook';

/**
 * `drive` turns Google Drive sync on with an invented OAuth client (it can't sign in to Google), for
 * pictures of the Google Drive panel. `share` shares the history in the notebook (`historyShare`).
 */
export async function startDemo({ port = Number(process.env.DEMO_PORT) || 8871, drive = false, share = false } = {}): Promise<Demo> {
  if (!existsSync(join(root, 'server/dist/server.js'))) throw new Error('Run npm run build first.');
  const folder = mkdtempSync(join(tmpdir(), 'markdown-notebook-demo-'));
  const notes = join(folder, DEMO_NOTEBOOK);
  cpSync(join(root, 'scripts/demo/notebook'), notes, { recursive: true });
  mkdirSync(join(folder, 'settings'));
  const config = join(folder, 'settings', 'config.json');
  // The demo notebook uses the recommended layout: daily notes in Calendar (templates in AIOS/templates
  // are found without a setting), and its AI access rules.
  const settings: Record<string, unknown> = { notesRoot: notes, historyGitDir: join(folder, 'settings', 'history.git'), dailyFolder: 'Calendar' };
  mkdirSync(join(folder, 'state'));
  const ai = { read: ['Atlas', 'Calendar', 'Efforts', 'AIOS'], write: ['AIOS'] };
  writeFileSync(join(folder, 'state', 'notebooks.json'), JSON.stringify({ notebooks: [{ id: 'default', name: DEMO_NOTEBOOK, ai }] }, null, 2));
  if (share) settings['historyShare'] = '.history/notebook.bundle';
  if (drive) {
    const client = { client_id: 'demo-client.apps.googleusercontent.com', client_secret: 'demo-not-a-secret', redirect_uris: ['http://127.0.0.1'] };
    writeFileSync(join(folder, 'settings', 'secrets.json'), JSON.stringify({ installed: client }));
    settings['drive'] = { enabled: true, secretsPath: join(folder, 'settings', 'secrets.json'), tokenPath: join(folder, 'state', 'drive-token.json') };
  }
  writeFileSync(config, JSON.stringify(settings, null, 2));

  const base = `http://127.0.0.1:${port}`;
  const child: ChildProcess = spawn(process.execPath, [join(root, 'server/dist/server.js')], {
    env: { ...process.env, MARKDOWN_NOTEBOOK_CONFIG: config, MARKDOWN_NOTEBOOK_STATE_DIR: join(folder, 'state'), MARKDOWN_NOTEBOOK_PORT: String(port), MARKDOWN_NOTEBOOK_PARENT: 'stdin' },
    stdio: ['pipe', 'ignore', 'inherit'],
  });
  const stop = async () => {
    const gone = new Promise((r) => child.once('exit', r));
    child.stdin?.end();
    if (child.exitCode === null) await gone;
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  try {
    for (let i = 0; ; i++) {
      if (child.exitCode !== null) throw new Error(`the demo server stopped (is port ${port} in use?)`);
      const health = await fetch(`${base}/api/health`).then((r) => (r.ok ? r.json() : null), () => null);
      if (health?.configured) break;
      if (i > 100) throw new Error('the demo server did not start');
      await new Promise((r) => setTimeout(r, 100));
    }
  } catch (e) {
    await stop();
    throw e;
  }
  return { base, notes, stop };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const demo = await startDemo();
  console.log(`Demo notebook at ${demo.base}\nCtrl+C stops it and deletes its folder.`);
  process.on('SIGINT', () => void demo.stop().then(() => process.exit(0)));
}
