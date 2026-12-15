import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { DriveProblem } from './google.js';

/**
 * The person's own OAuth client, from the JSON file Google Cloud Console downloads for a
 * **Desktop app** client (`secrets.json`). It is read when needed and never sent anywhere but to
 * Google's token endpoint. Messages about it never repeat what is in it.
 */

export interface OAuthClient {
  clientId: string;
  /**
   * Google gives a Desktop client a "secret" too, though an installed app can't really keep one;
   * PKCE is what protects the exchange. It is still treated as a secret: never logged or shown.
   */
  clientSecret: string;
}

export function loadClient(path: string): OAuthClient {
  // The browser is told the file's name; the full path goes to the server's log.
  const file = `the OAuth client file (${basename(path)}, set by "drive.secretsPath"; by default in the settings folder beside config.json)`;
  const problem = (message: string) => new DriveProblem(message.replace('THE_FILE', file), 400, undefined, undefined, message.replace('THE_FILE', path));
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw problem(
      code === 'ENOENT'
        ? 'There is no THE_FILE. Make one in Google Cloud and save it there: see "Setting up Google Drive sync" in the docs.'
        : `THE_FILE can't be read (${code ?? 'error'}).`,
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    throw problem('THE_FILE is not valid JSON. Download it from Google Cloud again.');
  }
  const o = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  if (o['web'] !== undefined && o['installed'] === undefined) {
    throw problem('The client in THE_FILE is a "Web application" client. Make one of type "Desktop app" instead.');
  }
  const installed = (typeof o['installed'] === 'object' && o['installed'] !== null ? o['installed'] : {}) as Record<string, unknown>;
  const clientId = installed['client_id'];
  const clientSecret = installed['client_secret'];
  if (typeof clientId !== 'string' || !clientId || typeof clientSecret !== 'string' || !clientSecret) {
    throw problem('THE_FILE has no "installed" client_id and client_secret. Download the Desktop app client\'s JSON from Google Cloud again.');
  }
  if (clientId.startsWith('YOUR_')) {
    throw problem('THE_FILE is still the example. Put the one you downloaded from Google Cloud there.');
  }
  return { clientId, clientSecret };
}
