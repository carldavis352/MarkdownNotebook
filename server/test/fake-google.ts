import { createHash, randomBytes } from 'node:crypto';
import type { GoogleEndpoints } from '../src/drive/google.js';

/**
 * A pretend Google for the tests: its OAuth endpoints, in the process, through the `fetch` the app
 * is given. Nothing goes to the network, and no real account or client is involved.
 *
 * It checks what the real one checks: the client, the PKCE verifier against the challenge from
 * the consent URL, the redirect URI, that each code is used once, and the refresh token.
 */

export const FAKE: GoogleEndpoints = {
  auth: 'https://accounts.fake-google.test/o/oauth2/v2/auth',
  token: 'https://oauth.fake-google.test/token',
  revoke: 'https://oauth.fake-google.test/revoke',
  api: 'https://www.fake-google.test/drive/v3',
  upload: 'https://www.fake-google.test/upload/drive/v3',
};

export const CLIENT = { clientId: 'fake-client-1234.apps.googleusercontent.com', clientSecret: 'FAKE-CLIENT-SECRET-not-real' };

export const secretsJson = (client = CLIENT): string =>
  JSON.stringify({
    installed: {
      client_id: client.clientId,
      client_secret: client.clientSecret,
      auth_uri: FAKE.auth,
      token_uri: FAKE.token,
      redirect_uris: ['http://127.0.0.1'],
    },
  });

interface Grant {
  challenge: string;
  redirectUri: string;
  scope: string;
}

export interface Seen {
  method: string;
  url: string;
  body: string;
  auth: string | null;
}

export const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export class FakeGoogle {
  readonly account = 'robin.vale@example.com';
  /** Every request, in order (bodies as text, for checking nothing leaks where it shouldn't). */
  readonly seen: Seen[] = [];
  /** Every value that must never be logged or reach the browser. */
  readonly secrets = new Set<string>([CLIENT.clientSecret]);
  readonly refreshTokens = new Set<string>();
  readonly accessTokens = new Set<string>();
  readonly revoked: string[] = [];
  /** Give a new refresh token on each renewal, retiring the old one (Google may). */
  rotateRefresh = false;
  /** The scopes the next consent grants (people can untick a box). */
  grantScope: string | null = null;
  private readonly codes = new Map<string, Grant>();
  /** The scope each refresh and access token was granted. */
  private readonly scopes = new Map<string, string>();

  /** The scope the request's access token was granted (`''` when none). */
  scopeOf(req: Request): string {
    const auth = req.headers.get('authorization') ?? '';
    return this.scopes.get(auth.slice(7)) ?? '';
  }

  /** Extra routes (the Drive API, in the sync tests). */
  protected api(_req: Request, _url: URL): Promise<Response | null> | Response | null {
    return null;
  }

  readonly fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const req = new Request(input, init);
    const body = init.body === undefined || init.body === null ? '' : typeof init.body === 'string' ? init.body : '[binary]';
    this.seen.push({ method: req.method, url: input, body, auth: req.headers.get('authorization') });
    const url = new URL(input);
    if (input.startsWith(FAKE.token)) return this.token(new URLSearchParams(await req.text()));
    if (input.startsWith(FAKE.revoke)) {
      const token = new URLSearchParams(await req.text()).get('token') ?? '';
      if (!this.refreshTokens.delete(token)) return json(400, { error: 'invalid_token' });
      this.revoked.push(token);
      return json(200, {});
    }
    if (!this.authorized(req)) return json(401, { error: { code: 401, message: 'Invalid Credentials', errors: [{ reason: 'authError' }] } });
    if (url.pathname.endsWith('/drive/v3/about')) return json(200, { user: { emailAddress: this.account, displayName: 'Robin Vale' } });
    return (await this.api(req, url)) ?? json(404, { error: { code: 404, message: 'Not found (fake)', errors: [{ reason: 'notFound' }] } });
  };

  authorized(req: Request): boolean {
    const auth = req.headers.get('authorization') ?? '';
    return auth.startsWith('Bearer ') && this.accessTokens.has(auth.slice(7));
  }

  /**
   * The person allows access on the consent page: the address Google would send the browser to.
   * Checks the consent URL as Google does.
   */
  consent(authUrl: string, { deny = false } = {}): string {
    const url = new URL(authUrl);
    const p = url.searchParams;
    if (`${url.origin}${url.pathname}` !== FAKE.auth) throw new Error(`consent: wrong page ${url.origin}${url.pathname}`);
    if (p.get('client_id') !== CLIENT.clientId) throw new Error('consent: unknown client');
    if (p.get('code_challenge_method') !== 'S256' || !p.get('code_challenge')) throw new Error('consent: no PKCE');
    if (p.get('response_type') !== 'code') throw new Error('consent: not a code flow');
    const redirectUri = p.get('redirect_uri') ?? '';
    if (!/^http:\/\/127\.0\.0\.1:\d+\/$/.test(redirectUri)) throw new Error(`consent: redirect ${redirectUri}`);
    const back = new URL(redirectUri);
    back.searchParams.set('state', p.get('state') ?? '');
    if (deny) {
      back.searchParams.set('error', 'access_denied');
      return back.toString();
    }
    const code = `4/${randomBytes(12).toString('base64url')}`;
    this.secrets.add(code);
    this.codes.set(code, { challenge: p.get('code_challenge')!, redirectUri, scope: this.grantScope ?? p.get('scope') ?? '' });
    back.searchParams.set('code', code);
    back.searchParams.set('scope', p.get('scope') ?? '');
    return back.toString();
  }

  private issue(scope = ''): string {
    const access = `ya29.fake-${randomBytes(12).toString('base64url')}`;
    this.scopes.set(access, scope);
    this.accessTokens.add(access);
    this.secrets.add(access);
    return access;
  }

  private token(form: URLSearchParams): Response {
    if (form.get('client_id') !== CLIENT.clientId || form.get('client_secret') !== CLIENT.clientSecret) return json(401, { error: 'invalid_client' });
    if (form.get('grant_type') === 'authorization_code') {
      const code = form.get('code') ?? '';
      const grant = this.codes.get(code);
      this.codes.delete(code); // once only
      if (!grant) return json(400, { error: 'invalid_grant', error_description: 'Bad code' });
      const verifier = form.get('code_verifier') ?? '';
      if (createHash('sha256').update(verifier).digest('base64url') !== grant.challenge) return json(400, { error: 'invalid_grant', error_description: 'Bad verifier' });
      if (form.get('redirect_uri') !== grant.redirectUri) return json(400, { error: 'redirect_uri_mismatch' });
      const refresh = `1//fake-refresh-${randomBytes(16).toString('base64url')}`;
      this.refreshTokens.add(refresh);
      this.scopes.set(refresh, grant.scope);
      this.secrets.add(refresh);
      this.secrets.add(verifier);
      return json(200, { access_token: this.issue(grant.scope), refresh_token: refresh, expires_in: 3599, scope: grant.scope, token_type: 'Bearer' });
    }
    if (form.get('grant_type') === 'refresh_token') {
      const old = form.get('refresh_token') ?? '';
      if (!this.refreshTokens.has(old)) return json(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
      const scope = this.scopes.get(old) ?? '';
      if (!this.rotateRefresh) return json(200, { access_token: this.issue(scope), expires_in: 3599, token_type: 'Bearer' });
      this.refreshTokens.delete(old);
      const fresh = `1//fake-refresh-${randomBytes(16).toString('base64url')}`;
      this.scopes.set(fresh, scope);
      this.refreshTokens.add(fresh);
      this.secrets.add(fresh);
      return json(200, { access_token: this.issue(scope), refresh_token: fresh, expires_in: 3599, token_type: 'Bearer' });
    }
    return json(400, { error: 'unsupported_grant_type' });
  }

  /** Whether any secret appears in `text`. */
  leaks(text: string): string[] {
    return [...this.secrets].filter((s) => s && text.includes(s));
  }
}
