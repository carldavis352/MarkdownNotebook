import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { userInfo } from 'node:os';
import { basename, dirname } from 'node:path';
import { writeFileAtomic } from '../notes/atomicWrite.js';
import { DRIVE_SCOPE, DriveProblem, GOOGLE, type FetchLike, type GoogleEndpoints } from './google.js';
import type { OAuthClient } from './secrets.js';

/**
 * Google sign-in for an installed app (OAuth 2.0 for desktop apps): the person's browser opens
 * Google's consent page, Google sends it back to `http://127.0.0.1:<port>/?code=…&state=…`, and the
 * app trades the code for a refresh token.
 *
 *   - PKCE (S256): the code is useless to anyone but the app that started the sign-in, which alone
 *     knows the verifier.
 *   - `state`: a random value the app checks on the way back, so a code from someone else's
 *     sign-in can't be slipped in.
 *   - `access_type=offline` and `prompt=consent`: Google returns a refresh token every time, not
 *     only on the first consent.
 *
 * The refresh token is kept in one file outside the notebook, readable only by its owner, and is
 * never logged, never sent to the browser and never put in a URL.
 */

export interface Pkce {
  verifier: string;
  challenge: string;
}

export function createPkce(): Pkce {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export const newState = (): string => randomBytes(24).toString('base64url');

export function authUrl(client: OAuthClient, redirectUri: string, pkce: Pkce, state: string, endpoints: GoogleEndpoints = GOOGLE, scope: string = DRIVE_SCOPE): string {
  const params = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'false',
    code_challenge: pkce.challenge,
    code_challenge_method: 'S256',
    state,
  });
  return `${endpoints.auth}?${params.toString()}`;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

/** What Google's error codes mean for the person. */
function explain(error: string | undefined, description: string | undefined, status: number): string {
  switch (error) {
    case 'invalid_client':
      return 'Google does not know this OAuth client. Download its JSON again, or make a new Desktop app client.';
    case 'invalid_grant':
      return 'Google refused the sign-in: it has expired or was withdrawn. Connect again.';
    case 'redirect_uri_mismatch':
      return 'The OAuth client is not a "Desktop app" client. Make one of that type.';
    case 'access_denied':
      return 'Access was not allowed. If the app is still "Testing" in Google Cloud, add your account as a test user, or publish it.';
    default:
      return `Google refused the request (${error ?? `HTTP ${status}`}${description ? `: ${description.slice(0, 200)}` : ''}).`;
  }
}

async function postForm(fetcher: FetchLike, url: string, form: Record<string, string>): Promise<TokenResponse> {
  let res: Response;
  try {
    res = await fetcher(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams(form).toString(),
    });
  } catch {
    throw new DriveProblem('Google could not be reached. Is this computer online?', 502);
  }
  const body = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok || body.error) throw new DriveProblem(explain(body.error, body.error_description, res.status), 502, res.status, body.error);
  return body;
}

export interface StoredToken {
  refreshToken: string;
  scope: string;
  /** The Google account's address, for the panel. Not secret, and not needed to sync. */
  account: string | null;
  connectedAt: string;
}

export interface Granted {
  token: StoredToken;
  accessToken: string;
  expiresIn: number;
}

/** Trade the code from the redirect for tokens. */
export async function exchangeCode(
  fetcher: FetchLike,
  client: OAuthClient,
  code: string,
  redirectUri: string,
  pkce: Pkce,
  endpoints: GoogleEndpoints = GOOGLE,
  /** The scope asked for (`drive.file` unless the person chose the whole Drive). */
  scope: string = DRIVE_SCOPE,
): Promise<Granted> {
  const body = await postForm(fetcher, endpoints.token, {
    client_id: client.clientId,
    client_secret: client.clientSecret,
    code,
    code_verifier: pkce.verifier,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
  });
  if (!body.access_token || !body.refresh_token) throw new DriveProblem('Google did not return a lasting sign-in. Connect again.', 502);
  // Google lets people untick a permission on the consent page.
  const scopes = (body.scope ?? scope).split(' ');
  if (!scopes.includes(scope)) {
    await revokeToken(fetcher, body.refresh_token, endpoints).catch(() => undefined);
    throw new DriveProblem(
      scope === DRIVE_SCOPE
        ? 'Access to the files the app makes in your Drive was not allowed. Connect again, and leave that box ticked.'
        : 'Access to your Google Drive was not allowed. Connect again, and leave that box ticked.',
    );
  }
  return {
    token: { refreshToken: body.refresh_token, scope, account: null, connectedAt: new Date().toISOString() },
    accessToken: body.access_token,
    expiresIn: body.expires_in ?? 3600,
  };
}

/** Ask Google to forget a token. The token goes in the body, never in the URL. */
export async function revokeToken(fetcher: FetchLike, token: string, endpoints: GoogleEndpoints = GOOGLE): Promise<void> {
  await postForm(fetcher, endpoints.revoke, { token });
}

/**
 * The token file. Written whole (a temporary file, then renamed over it), readable only by its
 * owner: mode 600 on Linux and macOS; on Windows, an access list for the person alone (best effort:
 * `%LOCALAPPDATA%` is already private to them).
 */
export class TokenStore {
  constructor(readonly path: string) {}

  /** A problem naming the file for the browser (no path), and with its path for the log. */
  private problem(message: string): DriveProblem {
    const named = `The Google Drive token file (${basename(this.path)}, in the state folder)`;
    return new DriveProblem(message.replace('THE_FILE', named), 500, undefined, undefined, message.replace('THE_FILE', this.path));
  }

  load(): StoredToken | null {
    let text: string;
    try {
      text = readFileSync(this.path, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw this.problem("THE_FILE can't be read.");
    }
    try {
      const o = JSON.parse(text) as Partial<StoredToken>;
      if (typeof o.refreshToken !== 'string' || !o.refreshToken) throw new Error('no token');
      return {
        refreshToken: o.refreshToken,
        scope: typeof o.scope === 'string' ? o.scope : DRIVE_SCOPE,
        account: typeof o.account === 'string' ? o.account : null,
        connectedAt: typeof o.connectedAt === 'string' ? o.connectedAt : '',
      };
    } catch {
      throw this.problem('THE_FILE is damaged. Disconnect, then connect again.');
    }
  }

  save(token: StoredToken): void {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    writeFileAtomic(this.path, `${JSON.stringify(token, null, 2)}\n`, { mode: 0o600 });
    if (process.platform === 'win32') restrictToOwner(this.path);
  }

  clear(): void {
    rmSync(this.path, { force: true });
  }
}

/** Windows: take away inherited access, leaving only the person running the app. Best effort. */
export function restrictToOwner(path: string): void {
  try {
    execFileSync('icacls', [path, '/inheritance:r', '/grant:r', `${userInfo().username}:F`], { stdio: 'ignore', windowsHide: true, timeout: 10_000 });
  } catch {
    // The folder's own access list (the person's local app data) still applies.
  }
}

/** Renew access tokens from the refresh token, one renewal at a time. */
export class AccessTokens {
  private current: { token: string; expiresAt: number } | null = null;
  private renewing: Promise<string> | null = null;

  constructor(
    private readonly fetcher: FetchLike,
    private readonly client: OAuthClient,
    private refreshToken: string,
    private readonly endpoints: GoogleEndpoints = GOOGLE,
    /** Google sent a new refresh token in place of the old one: keep it. */
    private readonly onRotate?: (refreshToken: string) => void,
  ) {}

  /** Start with an access token already in hand (straight after connecting). */
  prime(token: string, expiresIn: number): void {
    this.current = { token, expiresAt: Date.now() + expiresIn * 1000 };
  }

  async get(): Promise<string> {
    // Renewed a minute early, so it doesn't run out in the middle of an upload.
    if (this.current && Date.now() < this.current.expiresAt - 60_000) return this.current.token;
    this.renewing ??= this.renew().finally(() => {
      this.renewing = null;
    });
    return this.renewing;
  }

  /** Forget the access token (Google said it is no good), so the next call renews it. */
  invalidate(): void {
    this.current = null;
  }

  private async renew(): Promise<string> {
    const body = await postForm(this.fetcher, this.endpoints.token, {
      client_id: this.client.clientId,
      client_secret: this.client.clientSecret,
      refresh_token: this.refreshToken,
      grant_type: 'refresh_token',
    });
    if (!body.access_token) throw new DriveProblem('Google did not renew the sign-in. Connect again.', 502);
    // Google may replace the refresh token; the old one then stops working, so the new one is saved.
    if (body.refresh_token && body.refresh_token !== this.refreshToken) {
      this.refreshToken = body.refresh_token;
      this.onRotate?.(body.refresh_token);
    }
    this.current = { token: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 };
    return body.access_token;
  }
}
