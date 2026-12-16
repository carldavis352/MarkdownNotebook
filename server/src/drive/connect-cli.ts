import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { configPath, loadConfig, stateDir, type Config } from '../config.js';
import { DEFAULT_ID, NOTEBOOK_STATE_DIR } from '../notebooks/registry.js';
import { validFolderId } from './chooser.js';
import { DriveClient } from './client.js';
import { DriveConnection } from './connection.js';
import { DriveProblem, type FetchLike, type GoogleEndpoints } from './google.js';

/**
 * `npm run drive:connect`: connect the app to Google Drive from a terminal, then check that the
 * connection works. It does what **Connect…** in the app's Google Drive panel does, for when no
 * browser is handy on the computer the app runs on (a server reached over SSH, say):
 *
 *   - It prints the address of Google's consent page. When the browser is on this computer, Google
 *     sends it back to a one-shot listener on `127.0.0.1` and a random port, and that is all.
 *   - When the browser is on another device, it ends on a page that can't be reached, at an address
 *     starting `http://127.0.0.1:`; the person pastes that address into the terminal.
 *
 * Either way the address is checked as the app checks it (its port, its `state`), the code is
 * exchanged with the PKCE secret only this run knows, and the token is saved where the app keeps it,
 * readable only by the person (see TokenStore). The token is never printed.
 *
 * Then one request to the Drive API, about the folder config.json's notebook syncs with, shows that
 * Google accepts the sign-in and whether that folder is there.
 */

const USAGE = `Usage: npm run drive:connect

Connects Markdown Notebook to Google Drive, as Connect… in the app's Google Drive panel does,
then checks the connection with one request to Google Drive. It uses the same config.json as the
app (or the one MARKDOWN_NOTEBOOK_CONFIG names), with "drive": { "enabled": true } and your own
OAuth client in secrets.json (see docs/google-drive-setup.md).

Open the address it prints in a browser and allow access. With the browser on this computer that
is all. With the browser on another device, it ends on a page that can't be reached, at an address
starting http://127.0.0.1: copy that whole address, paste it here and press Enter.

Already connected, it only checks the connection.`;

/** How long the sign-in may take (the app's own sign-in expires after as long). */
const SIGN_IN_MS = 10 * 60_000;

export interface ConnectOptions {
  /** The app's state folder, where each notebook's Drive records are. */
  stateDir: string;
  /** A line of output for the person. */
  out: (line: string) => void;
  /** What the person types or pastes, a line at a time (null: nothing can be pasted). */
  lines: AsyncIterable<string> | null;
  fetcher?: FetchLike;
  endpoints?: GoogleEndpoints;
  /** Listen on a loopback port for the redirect (default true). */
  listen?: boolean;
  signInMs?: number;
}

/** Why it stopped: 0 connected and checked, 1 something failed, 2 the setup isn't there. */
export type ConnectResult = 0 | 1 | 2;

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Connect (unless already connected), then check the connection. */
export async function connectDrive(config: Config, o: ConnectOptions): Promise<ConnectResult> {
  if (!config.drive.enabled) {
    o.out('Google Drive sync is off. Turn it on in config.json with "drive": { "enabled": true }, then run this again.');
    return 2;
  }
  const connection = new DriveConnection(config.drive, {
    ...(o.fetcher ? { fetcher: o.fetcher } : {}),
    ...(o.endpoints ? { endpoints: o.endpoints } : {}),
    listen: o.listen ?? true,
    log: () => undefined,
  });
  const before = connection.status();
  if (before.state === 'no-client') {
    o.out(`${before.detail ?? 'There is no OAuth client.'} See docs/google-drive-setup.md, steps 1 to 4.`);
    return 2;
  }
  if (before.state === 'error' && !connection.connected()) {
    o.out(before.detail ?? 'The Google Drive settings could not be read.');
    return 1;
  }
  if (connection.connected()) {
    o.out(`Already connected to Google Drive${before.account ? ` as ${before.account}` : ''}. Checking the connection…`);
    o.out('(To use another account, choose Disconnect in the app’s Google Drive panel first.)');
  } else {
    const result = await signIn(connection, o);
    if (result !== 0) return result;
    const now = connection.status();
    o.out('');
    o.out(`Connected to Google Drive${now.account ? ` as ${now.account}` : ''}.`);
    o.out(`The sign-in is saved in ${config.drive.tokenPath}, readable only by you.`);
  }
  const checked = await check(config, connection, o);
  if (checked === 0) o.out('If the app is running, restart it to start syncing with this sign-in.');
  return checked;
}

/** The sign-in: the consent page's address, then the redirect, by the listener or pasted. */
async function signIn(connection: DriveConnection, o: ConnectOptions): Promise<ConnectResult> {
  let authUrl: string;
  try {
    ({ authUrl } = await connection.connect());
  } catch (err) {
    o.out(`Could not start connecting: ${said(err)}`);
    return 1;
  }
  o.out('Open this address in a browser, sign in to Google and allow access:');
  o.out('');
  o.out(authUrl);
  o.out('');
  o.out('With the browser on this computer, that is all: this finishes by itself.');
  if (o.lines) {
    o.out('With the browser on another device, it ends on a page that can’t be reached, at an address');
    o.out('starting http://127.0.0.1: copy that whole address, paste it here and press Enter.');
  }
  let finished = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = new Promise<ConnectResult>((resolveDone) => {
    // The listener heard from the browser and connected.
    connection.onChange = (connected) => {
      if (connected) resolveDone(0);
    };
    timer = setTimeout(() => {
      o.out(`No answer from Google within ${Math.round((o.signInMs ?? SIGN_IN_MS) / 60_000)} minutes. Run this again to start over.`);
      resolveDone(1);
    }, o.signInMs ?? SIGN_IN_MS);
    void (async () => {
      if (!o.lines) return;
      for await (const line of o.lines) {
        if (finished) return;
        if (!line.trim()) continue;
        try {
          await connection.finish(line.trim().replace(/^["'<]|["'>]$/g, ''));
          resolveDone(0);
          return;
        } catch (err) {
          if (connection.connected()) {
            resolveDone(0);
            return;
          }
          o.out(said(err));
          if (connection.status().state !== 'connecting' || refused(line)) {
            // The code was used up (or the sign-in expired): there is nothing left to paste.
            resolveDone(1);
            return;
          }
          o.out('Paste the address again, or press Ctrl+C to stop.');
        }
      }
    })();
  });
  const result = await done;
  clearTimeout(timer);
  finished = true;
  connection.onChange = null;
  connection.cancel();
  return result;
}

/** Whether a pasted address is Google saying access was not allowed: pasting again won't help. */
function refused(line: string): boolean {
  try {
    return new URL(line.trim()).searchParams.has('error');
  } catch {
    return false;
  }
}

/** The Drive records of config.json's notebook: its chosen folder, and the one it last synced with. */
function records(state: string): { chosen: { id: string; name: string } | null; folderId: string | null } {
  const dir = join(state, NOTEBOOK_STATE_DIR, DEFAULT_ID, 'drive');
  const read = (name: string): Record<string, unknown> | null => {
    try {
      return JSON.parse(readFileSync(join(dir, name), 'utf8')) as Record<string, unknown>;
    } catch {
      return null;
    }
  };
  const chosen = read('folder.json')?.['chosen'] as { id?: unknown; name?: unknown } | undefined;
  const folderId = read('sync.json')?.['folderId'];
  return {
    chosen: chosen && validFolderId(chosen.id) && typeof chosen.name === 'string' ? { id: chosen.id, name: chosen.name.slice(0, 500) } : null,
    folderId: validFolderId(folderId) ? folderId : null,
  };
}

/** One request to the Drive API, about the folder config.json's notebook syncs with. */
async function check(config: Config, connection: DriveConnection, o: ConnectOptions): Promise<ConnectResult> {
  const tokens = connection.tokens();
  if (!tokens) {
    o.out('The sign-in was not saved. Run this again.');
    return 1;
  }
  const client = new DriveClient(tokens, {
    ...(o.fetcher ? { fetcher: o.fetcher } : {}),
    ...(o.endpoints ? { endpoints: o.endpoints } : {}),
    attempts: 3,
  });
  const { chosen, folderId } = records(o.stateDir);
  const usesChosen = chosen !== null && connection.fullAccess();
  try {
    if (usesChosen) {
      const found = await client.folderInfo(chosen.id);
      if (!found || found.trashed) {
        o.out(`Google Drive answers, but the folder chosen for the notebook, "${chosen.name}", can’t be opened. Choose another with Change folder in the app.`);
        return 1;
      }
      o.out(`Google Drive answers: the notebook syncs with the folder you chose, "${found.name}".`);
    } else if (folderId) {
      const found = await client.getFile(folderId);
      if (!found || found.trashed) {
        o.out(`Google Drive answers. The notebook’s folder "${config.drive.folderName}" is no longer there; the app makes a new one when it next syncs.`);
      } else o.out(`Google Drive answers: the notebook syncs with "${found.name}".`);
    } else {
      const found = await client.findFolder(config.drive.folderName);
      o.out(
        found
          ? `Google Drive answers: the notebook will sync with the folder "${found.name}" in your Drive.`
          : `Google Drive answers. There is no "${config.drive.folderName}" folder in your Drive yet: the app makes it when it first syncs.`,
      );
    }
  } catch (err) {
    o.out(`Google Drive did not accept the request: ${err instanceof DriveProblem || err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
  return 0;
}

async function main(): Promise<ConnectResult> {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE);
    return 0;
  }
  if (args.length) {
    console.error(`Unknown option: ${args[0]}\n\n${USAGE}`);
    return 2;
  }
  const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
  const config = loadConfig(configPath(appDir));
  const input = createInterface({ input: process.stdin, terminal: false });
  try {
    return await connectDrive(config, { stateDir: stateDir(), out: (line) => console.log(line), lines: input });
  } finally {
    input.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(`Connecting failed: ${said(err)}`);
      process.exit(1);
    },
  );
}
