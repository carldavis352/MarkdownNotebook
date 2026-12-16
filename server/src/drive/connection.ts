import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DriveConfig, DriveScope } from '../config.js';
import { writeFileAtomic } from '../notes/atomicWrite.js';
import { AccessTokens, authUrl, createPkce, exchangeCode, newState, revokeToken, TokenStore, type Pkce, type StoredToken } from './auth.js';
import { defaultLog, FULL_DRIVE_SCOPE, DriveProblem, GOOGLE, scopeFor, type FetchLike, type GoogleEndpoints, type Log } from './google.js';
import { listenOnce, type Loopback } from './loopback.js';
import { codeFromRedirect } from './redirect.js';
import { loadClient, type OAuthClient } from './secrets.js';

/**
 * The app's link to the person's Google Drive: connecting (the sign-in), the token, and
 * disconnecting. What the browser is told about it is `DriveStatus`, which never holds the token,
 * the code or anything from `secrets.json`.
 *
 * Connecting works two ways at once, so the person needn't know which applies:
 *   - The browser is on this computer: Google sends it to the one-shot listener, which finishes.
 *   - The app is on a server: the browser can't reach the listener, so the person pastes the
 *     address it was sent to into the app (`finish`).
 *
 * When Google stops accepting the saved sign-in (it was revoked, or expired: a client still in
 * "Testing" gets seven days), the person signs in again (`connect({ again: true })`) without
 * disconnecting: the old token stays until the new one is saved over it, and each notebook's folder
 * choice and sync records are untouched, so syncing carries on where it stopped.
 */

export type DriveState = 'off' | 'no-client' | 'not-connected' | 'connecting' | 'connected' | 'error';

export interface DriveStatus {
  state: DriveState;
  /** What is wrong, or what to do next, in words. */
  detail: string | null;
  /** The Google account's address, once connected. */
  account: string | null;
  /** The folder the notebook syncs with, in My Drive. */
  folderName: string;
  /**
   * What the app can reach in the Drive: `file`, only what it makes; `full`, the whole Drive (a
   * notebook can then sync with any folder). Once connected, what Google granted; before, what the
   * next sign-in asks for.
   */
  scope: DriveScope;
  /** Connected, but Google refuses the saved sign-in: signing in again fixes it. */
  refused: boolean;
}

interface Pending {
  scope: DriveScope;
  /** Signing in again: the new sign-in must be for the saved sign-in's account (null: not known). */
  again: { account: string | null } | null;
  client: OAuthClient;
  pkce: Pkce;
  state: string;
  redirectUri: string;
  listener: Loopback | null;
  expires: ReturnType<typeof setTimeout>;
}

/** How long a sign-in may take before it has to be started again. */
const SIGN_IN_MS = 10 * 60_000;

export interface ConnectionOptions {
  fetcher?: FetchLike;
  endpoints?: GoogleEndpoints;
  log?: Log;
  /** Listen on a loopback port for the redirect (off in tests that only paste). */
  listen?: boolean;
  /** Told when the app has just connected, or has just been disconnected. */
  onChange?: (connected: boolean) => void | Promise<void>;
}

export class DriveConnection {
  readonly fetcher: FetchLike;
  readonly endpoints: GoogleEndpoints;
  private readonly log: Log;
  private readonly store: TokenStore;
  private pending: Pending | null = null;
  private access: AccessTokens | null = null;
  private problem: string | null = null;
  /** Told when the app has just connected, or has just been disconnected. */
  onChange: ((connected: boolean) => void | Promise<void>) | null;

  constructor(
    readonly config: DriveConfig,
    private readonly options: ConnectionOptions = {},
  ) {
    this.fetcher = options.fetcher ?? ((url, init) => fetch(url, init));
    this.endpoints = options.endpoints ?? GOOGLE;
    this.log = options.log ?? defaultLog;
    this.store = new TokenStore(config.tokenPath);
    this.onChange = options.onChange ?? null;
  }

  /** The file that remembers the access chosen in the panel, beside the token. */
  private get accessPath(): string {
    return join(dirname(this.config.tokenPath), 'drive-access.json');
  }

  /** What the next sign-in asks for: the panel's choice, else config.json's `drive.scope`. */
  wantedScope(): DriveScope {
    try {
      const { scope } = JSON.parse(readFileSync(this.accessPath, 'utf8')) as { scope?: unknown };
      if (scope === 'file' || scope === 'full') return scope;
    } catch {
      // Not chosen in the panel.
    }
    return this.config.scope;
  }

  /** What the stored sign-in can reach, or null when not connected. */
  grantedScope(): DriveScope | null {
    try {
      const token = this.config.enabled ? this.store.load() : null;
      return token ? (token.scope.split(' ').includes(FULL_DRIVE_SCOPE) ? 'full' : 'file') : null;
    } catch {
      return null;
    }
  }

  /** Whether the app can reach the whole Drive now (connected with full access). */
  fullAccess(): boolean {
    return this.grantedScope() === 'full';
  }

  /**
   * Choose what the app may reach. Changing it while connected disconnects (the old sign-in is
   * revoked at Google): the next Connect asks Google again, for the new access.
   */
  async setScope(scope: unknown): Promise<DriveStatus> {
    if (scope !== 'file' && scope !== 'full') throw new DriveProblem('Say "file" or "full".');
    if (!this.config.enabled) throw new DriveProblem('Google Drive sync is off in config.json.', 409);
    this.cancel();
    writeFileAtomic(this.accessPath, `${JSON.stringify({ scope })}\n`, { mode: 0o600 });
    const granted = this.grantedScope();
    if (granted && granted !== scope) {
      this.log(`switching to ${scope === 'full' ? 'full access to Google Drive' : 'access to only the files the app makes'}: disconnecting first`);
      await this.disconnect();
    }
    return this.status();
  }

  status(): DriveStatus {
    const base = { account: null, folderName: this.config.folderName, scope: this.grantedScope() ?? this.wantedScope(), refused: false };
    if (!this.config.enabled) return { ...base, state: 'off', detail: 'Google Drive sync is off. Turn it on in config.json ("drive": { "enabled": true }).' };
    let token: StoredToken | null;
    try {
      token = this.store.load();
    } catch (err) {
      return { ...base, state: 'error', detail: this.told(err) };
    }
    // Signing in, for the first time or again.
    if (this.pending) return { ...base, state: 'connecting', detail: null, account: token?.account ?? null };
    if (token) return { ...base, state: this.problem ? 'error' : 'connected', detail: this.problem, account: token.account, refused: this.problem !== null };
    try {
      loadClient(this.config.secretsPath, { forSignIn: true });
    } catch (err) {
      return { ...base, state: 'no-client', detail: this.told(err) };
    }
    return { ...base, state: 'not-connected', detail: null };
  }

  private lastLogged: string | null = null;

  /** A problem's words for the browser; its full paths go to the server's log, once. */
  private told(err: unknown): string {
    const message = (err as Error).message;
    const forLog = err instanceof DriveProblem ? (err.forLog ?? message) : message;
    if (forLog !== this.lastLogged) {
      this.lastLogged = forLog;
      this.log(forLog);
    }
    return message;
  }

  /** Google replaced the refresh token: keep the new one. */
  private readonly rotate = (refreshToken: string): void => {
    const token = this.store.load();
    if (token) this.store.save({ ...token, refreshToken });
  };

  /** Whether a token is stored (what the health check says, and nothing more). */
  connected(): boolean {
    try {
      return this.config.enabled && this.store.load() !== null;
    } catch {
      return false;
    }
  }

  /** Record a problem with the connection (Google refused the token, say), or clear it. */
  setProblem(problem: string | null): void {
    this.problem = problem;
  }

  /** Access tokens for the Drive API, or null when not connected. */
  tokens(): AccessTokens | null {
    if (this.access) return this.access;
    const token = this.connected() ? this.store.load() : null;
    if (!token) return null;
    this.access = new AccessTokens(this.fetcher, loadClient(this.config.secretsPath), token.refreshToken, this.endpoints, this.rotate);
    return this.access;
  }

  /**
   * Begin a sign-in: the address of Google's consent page, for the browser to open. `again`: sign
   * in again while connected (Google refused the saved sign-in), for the same access as before.
   */
  async connect({ again = false }: { again?: boolean } = {}): Promise<{ authUrl: string }> {
    if (!this.config.enabled) throw new DriveProblem('Google Drive sync is off in config.json.', 409);
    if (this.connected() && !again) throw new DriveProblem('Already connected. Disconnect first to use another account.', 409);
    const client = loadClient(this.config.secretsPath, { forSignIn: true });
    this.cancel();
    const pkce = createPkce();
    const state = newState();
    // Again: the access the saved sign-in had, so a folder chosen with full access stays usable.
    const scope = (again ? this.grantedScope() : null) ?? this.wantedScope();
    let listener: Loopback | null = null;
    if (this.options.listen !== false) {
      listener = await listenOnce(async (url) => {
        try {
          await this.finish(url);
          return { ok: true, message: 'You can close this tab and go back to Markdown Notebook.' };
        } catch (err) {
          return { ok: false, message: err instanceof DriveProblem ? err.message : 'Something went wrong. Go back to Markdown Notebook and try again.' };
        }
      });
    }
    // Without a listener (it couldn't open a port), the address only has to look right to paste back.
    const redirectUri = listener?.redirectUri ?? `http://127.0.0.1:${49152 + Math.floor(Math.random() * 16000)}/`;
    const expires = setTimeout(() => this.cancel(), SIGN_IN_MS);
    expires.unref();
    let againAs: { account: string | null } | null = null;
    if (again) {
      try {
        againAs = { account: this.store.load()?.account ?? null };
      } catch {
        againAs = { account: null }; // damaged: nothing to compare with
      }
    }
    this.pending = { scope, again: againAs, client, pkce, state, redirectUri, listener, expires };
    this.log(`waiting for Google sign-in${scope === 'full' ? ' (full access to the Drive)' : ''}`);
    return { authUrl: authUrl(client, redirectUri, pkce, state, this.endpoints, scopeFor(scope)) };
  }

  /** Finish a sign-in with the address Google sent the browser to. */
  async finish(redirectUrl: unknown): Promise<DriveStatus> {
    const pending = this.pending;
    if (!pending) throw new DriveProblem('There is no sign-in waiting to finish. Choose Connect first.', 409);
    const code = codeFromRedirect(redirectUrl, pending);
    // A code works once: whatever happens next, this sign-in is used up.
    this.cancel();
    const granted = await exchangeCode(this.fetcher, pending.client, code, pending.redirectUri, pending.pkce, this.endpoints, scopeFor(pending.scope));
    const access = new AccessTokens(this.fetcher, pending.client, granted.token.refreshToken, this.endpoints, this.rotate);
    access.prime(granted.accessToken, granted.expiresIn);
    const account = await this.accountOf(access);
    // Signing in again as someone else would quietly sync this notebook with another person's Drive.
    // Only when both accounts are known and the same: otherwise Disconnect, then Connect.
    const before = pending.again?.account ?? null;
    if (pending.again && (!before || !account || account.toLowerCase() !== before.toLowerCase())) {
      try {
        await revokeToken(this.fetcher, granted.token.refreshToken, this.endpoints);
      } catch {
        // Not saved anywhere, so it is unused either way.
      }
      throw new DriveProblem(
        before && account
          ? `You signed in as ${account}, but the app syncs with the Google Drive of ${before}. Sign in again as ${before}, or choose Disconnect, then Connect, to use another account.`
          : 'It can’t be checked that this is the same Google account as before. Choose Disconnect, then Connect.',
        409,
      );
    }
    this.store.save({ ...granted.token, account });
    this.access = access;
    this.problem = null;
    this.log('connected to Google Drive');
    void this.onChange?.(true);
    return this.status();
  }

  /** Abandon a sign-in that is waiting. */
  cancel(): void {
    if (!this.pending) return;
    clearTimeout(this.pending.expires);
    this.pending.listener?.close();
    this.pending = null;
  }

  /** Forget the token here, and ask Google to forget it too. */
  async disconnect(): Promise<DriveStatus> {
    this.cancel();
    // First stop a sync that is running, and wait for it, so nothing uses the access after this.
    await this.onChange?.(false);
    let token: StoredToken | null = null;
    try {
      token = this.store.load();
    } catch {
      // Damaged: nothing to revoke, but the file still goes.
    }
    this.store.clear();
    this.access = null;
    this.problem = null;
    if (token) {
      try {
        await revokeToken(this.fetcher, token.refreshToken, this.endpoints);
      } catch {
        this.log('disconnected; Google could not be told, so also remove the app at https://myaccount.google.com/permissions');
        return this.status();
      }
    }
    this.log('disconnected from Google Drive');
    return this.status();
  }

  /** The account's address, to show which Drive this is. Not needed to sync, so a failure is fine. */
  private async accountOf(access: AccessTokens): Promise<string | null> {
    try {
      const res = await this.fetcher(`${this.endpoints.api}/about?fields=user(emailAddress)`, {
        headers: { Authorization: `Bearer ${await access.get()}`, Accept: 'application/json' },
      });
      if (!res.ok) return null;
      const body = (await res.json()) as { user?: { emailAddress?: unknown } };
      const email = body.user?.emailAddress;
      return typeof email === 'string' && email.length <= 320 ? email : null;
    } catch {
      return null;
    }
  }
}
