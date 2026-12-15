import { readFileSync } from 'node:fs';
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
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new DriveProblem(
      code === 'ENOENT'
        ? `There is no OAuth client file at ${path}. Make one in Google Cloud and save it there: see "Setting up Google Drive sync" in the docs.`
        : `The OAuth client file at ${path} can't be read (${code ?? 'error'}).`,
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    throw new DriveProblem(`The OAuth client file at ${path} is not valid JSON. Download it from Google Cloud again.`);
  }
  const o = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  if (o['web'] !== undefined && o['installed'] === undefined) {
    throw new DriveProblem(`The OAuth client in ${path} is a "Web application" client. Make one of type "Desktop app" instead.`);
  }
  const installed = (typeof o['installed'] === 'object' && o['installed'] !== null ? o['installed'] : {}) as Record<string, unknown>;
  const clientId = installed['client_id'];
  const clientSecret = installed['client_secret'];
  if (typeof clientId !== 'string' || !clientId || typeof clientSecret !== 'string' || !clientSecret) {
    throw new DriveProblem(`The OAuth client file at ${path} has no "installed" client_id and client_secret. Download the Desktop app client's JSON from Google Cloud again.`);
  }
  if (clientId.startsWith('YOUR_')) {
    throw new DriveProblem(`The OAuth client file at ${path} is still the example. Put the one you downloaded from Google Cloud there.`);
  }
  return { clientId, clientSecret };
}
