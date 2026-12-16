import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { DriveProblem } from './google.js';

/**
 * The person's own OAuth client, from the JSON file Google Cloud Console downloads for a
 * **Desktop app** client (`secrets.json`). It is read when needed and never sent anywhere but to
 * Google's token endpoint. Messages about it never repeat what is in it.
 *
 * Shapes an older install used are read too, after the Desktop one (which wins):
 *
 *   - a **Web application** client (`{ "web": { … } }`): it keeps a saved sign-in working, but
 *     signing in again needs a Desktop app client (Google only sends a Web client back to the
 *     addresses registered for it);
 *   - flat keys, `{ "googleClientId": …, "googleClientSecret": … }` or `client_id`/`client_secret`;
 *   - the `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` environment variables, when the file has
 *     no client (or there is no file).
 *
 * Which of those was used is said once in the server's log, never what it held.
 */

export interface OAuthClient {
  clientId: string;
  /**
   * Google gives a Desktop client a "secret" too, though an installed app can't really keep one;
   * PKCE is what protects the exchange. It is still treated as a secret: never logged or shown.
   */
  clientSecret: string;
}

/** Where the client came from: the Desktop app file, or one of the older shapes. */
export type ClientShape = 'installed' | 'web' | 'flat' | 'environment';

const told = new Set<string>();

/** Say once which older shape the client came from (never its values). */
function notice(shape: ClientShape, path: string, log: (m: string) => void): void {
  if (shape === 'installed' || told.has(`${shape}:${path}`)) return;
  told.add(`${shape}:${path}`);
  const what =
    shape === 'web'
      ? `a "Web application" client in ${basename(path)} (an older install's): it keeps the saved sign-in working; to sign in again, download a "Desktop app" client`
      : shape === 'flat'
        ? `the client ID and secret written as separate keys in ${basename(path)} (an older install's shape)`
        : 'the GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET environment variables (as an older install read them)';
  log(`[drive] Google OAuth client from ${what}`);
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** The client in one of the file's shapes, best first, or null. */
function fromFile(o: Record<string, unknown>): { client: OAuthClient; shape: ClientShape } | null {
  const nested = (key: string): Record<string, unknown> => (typeof o[key] === 'object' && o[key] !== null && !Array.isArray(o[key]) ? (o[key] as Record<string, unknown>) : {});
  for (const shape of ['installed', 'web'] as const) {
    const n = nested(shape);
    const clientId = text(n['client_id']);
    const clientSecret = text(n['client_secret']);
    if (clientId && clientSecret) return { client: { clientId, clientSecret }, shape };
  }
  const clientId = text(o['googleClientId']) ?? text(o['client_id']);
  const clientSecret = text(o['googleClientSecret']) ?? text(o['client_secret']);
  return clientId && clientSecret ? { client: { clientId, clientSecret }, shape: 'flat' } : null;
}

export interface LoadOptions {
  /** For a new sign-in: a Web application client is refused, as Google would refuse the redirect. */
  forSignIn?: boolean;
  env?: NodeJS.ProcessEnv;
  log?: (message: string) => void;
}

export function loadClient(path: string, { forSignIn = false, env = process.env, log = (m) => console.log(m) }: LoadOptions = {}): OAuthClient {
  // The browser is told the file's name; the full path goes to the server's log.
  const file = `OAuth client file (${basename(path)}, set by "drive.secretsPath"; by default in the settings folder beside config.json)`;
  const problem = (message: string) => new DriveProblem(message.replace('THE_FILE', file), 400, undefined, undefined, message.replace('THE_FILE', `OAuth client file ${path}`));
  const fromEnv = (): OAuthClient | null => {
    const clientId = text(env['GOOGLE_CLIENT_ID']);
    const clientSecret = text(env['GOOGLE_CLIENT_SECRET']);
    if (!clientId || !clientSecret) return null;
    notice('environment', path, log);
    return { clientId, clientSecret };
  };
  let content: string;
  try {
    content = readFileSync(path, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    const environment = code === 'ENOENT' ? fromEnv() : null;
    if (environment) return environment;
    throw problem(
      code === 'ENOENT'
        ? 'There is no THE_FILE. Make one in Google Cloud and save it there: see "Setting up Google Drive sync" in the docs.'
        : `The THE_FILE can't be read (${code ?? 'error'}).`,
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(content.charCodeAt(0) === 0xfeff ? content.slice(1) : content);
  } catch {
    throw problem('The THE_FILE is not valid JSON. Download it from Google Cloud again.');
  }
  const o = (typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const found = fromFile(o);
  if (!found) {
    const environment = fromEnv();
    if (environment) return environment;
    throw problem('The THE_FILE has no "installed" client_id and client_secret. Download the Desktop app client\'s JSON from Google Cloud again.');
  }
  if (found.client.clientId.startsWith('YOUR_')) {
    throw problem('The THE_FILE is still the example. Put the one you downloaded from Google Cloud there.');
  }
  if (found.shape === 'web' && forSignIn) {
    throw problem('The client in the THE_FILE is a "Web application" client. It keeps a saved sign-in working, but signing in needs one of type "Desktop app": make one and save its JSON there.');
  }
  notice(found.shape, path, log);
  return found.client;
}
