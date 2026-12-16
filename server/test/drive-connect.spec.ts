import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig, stateDir, type Config } from '../src/config.js';
import { authUrl, createPkce, exchangeCode } from '../src/drive/auth.js';
import { DriveConnection } from '../src/drive/connection.js';
import { DRIVE_SCOPE } from '../src/drive/google.js';
import { codeFromRedirect } from '../src/drive/redirect.js';
import { CLIENT, FAKE, FakeGoogle, secretsJson } from './fake-google.js';

let folder: string;
let google: FakeGoogle;
let logged: string[];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'notebook-drive-'));
  mkdirSync(join(folder, 'Garden Journal'));
  mkdirSync(join(folder, 'settings'));
  writeFileSync(join(folder, 'settings', 'secrets.json'), secretsJson());
  google = new FakeGoogle();
  logged = [];
  // Everything the server writes to its log, from the app's own log lines and from anywhere else.
  for (const level of ['log', 'warn', 'error', 'info', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

function setup(drive: Record<string, unknown> = {}, listen = false) {
  const config: Config = normalizeConfig(
    {
      notesRoot: 'Garden Journal',
      drive: { enabled: true, secretsPath: 'settings/secrets.json', tokenPath: 'state/drive-token.json', ...drive },
    },
    folder,
  );
  const connection = new DriveConnection(config.drive, { fetcher: google.fetch, endpoints: FAKE, listen, log: (m) => logged.push(m) });
  return { config, connection, app: createApp(config, '1.2.3', { drive: connection }) };
}

const tokenFile = () => join(folder, 'state', 'drive-token.json');

/** Connect through the API the way the panel does, pasting the address back. */
async function connectByPaste(app: ReturnType<typeof setup>['app']) {
  const { body } = await request(app).post('/api/drive/connect').expect(200);
  const back = google.consent(body.authUrl);
  await request(app).post('/api/drive/finish').send({ url: back }).expect(200);
}

describe('the drive settings', () => {
  it('are off by default, with the token in the state folder', () => {
    const config = normalizeConfig({}, folder);
    expect(config.drive).toMatchObject({ enabled: false, folderName: 'Markdown Notebook', intervalSeconds: 60, exclude: [], maxFileMB: 100 });
    expect(config.drive.secretsPath).toBe(join(folder, 'secrets.json'));
    expect(config.drive.tokenPath).toBe(join(stateDir(), 'drive-token.json'));
  });

  it('put the state folder where the service may write', () => {
    expect(stateDir({ LOCALAPPDATA: 'C:\\Users\\you\\AppData\\Local' }, 'win32')).toBe(join('C:\\Users\\you\\AppData\\Local', 'Markdown Notebook'));
    expect(stateDir({ XDG_STATE_HOME: '/home/you/.local/state' }, 'linux')).toBe(join('/home/you/.local/state', 'markdown-notebook'));
  });

  it('refuse a token or client file inside the notes folder, and wrong values', () => {
    expect(() => normalizeConfig({ notesRoot: 'Garden Journal', drive: { tokenPath: 'Garden Journal/token.json' } }, folder)).toThrow(/outside the notes folder/);
    expect(() => normalizeConfig({ notesRoot: 'Garden Journal', drive: { secretsPath: 'Garden Journal/x/secrets.json' } }, folder)).toThrow(/outside the notes folder/);
    for (const drive of [{ enabled: 'yes' }, { folderName: 'a/b' }, { folderName: '.hidden' }, { intervalSeconds: 1 }, { exclude: 'Private' }, { maxFileMB: 0 }, []]) {
      expect(() => normalizeConfig({ drive }, folder), JSON.stringify(drive)).toThrow(/drive/);
    }
  });
});

describe('the consent page and the code exchange', () => {
  it('ask only for drive.file, with PKCE (S256) and a state', () => {
    const pkce = createPkce();
    expect(pkce.challenge).toBe(createHash('sha256').update(pkce.verifier).digest('base64url'));
    expect(pkce.verifier).toMatch(/^[\w-]{43}$/);
    const url = new URL(authUrl(CLIENT, 'http://127.0.0.1:50123/', pkce, 'the-state', FAKE));
    expect(url.searchParams.get('scope')).toBe(DRIVE_SCOPE);
    expect(url.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/drive.file');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBe(pkce.challenge);
    expect(url.searchParams.get('state')).toBe('the-state');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:50123/');
    expect(url.toString()).not.toContain(CLIENT.clientSecret);
    expect(url.toString()).not.toContain(pkce.verifier);
  });

  it('trade a code only with the right verifier and redirect URI', async () => {
    const pkce = createPkce();
    const redirect = 'http://127.0.0.1:50123/';
    const code = () => new URL(google.consent(authUrl(CLIENT, redirect, pkce, 's', FAKE))).searchParams.get('code')!;
    await expect(exchangeCode(google.fetch, CLIENT, code(), redirect, createPkce(), FAKE)).rejects.toThrow(/expired or was withdrawn/);
    await expect(exchangeCode(google.fetch, CLIENT, code(), 'http://127.0.0.1:50124/', pkce, FAKE)).rejects.toThrow(/Desktop app/);
    const used = code();
    const granted = await exchangeCode(google.fetch, CLIENT, used, redirect, pkce, FAKE);
    expect(google.refreshTokens.has(granted.token.refreshToken)).toBe(true);
    await expect(exchangeCode(google.fetch, CLIENT, used, redirect, pkce, FAKE)).rejects.toThrow(); // once only
  });
});

describe('the pasted address', () => {
  const expected = { redirectUri: 'http://127.0.0.1:50123/', state: 'S7aTe-value' };
  const ok = 'http://127.0.0.1:50123/?state=S7aTe-value&code=4/0Abc_d-e&scope=https://www.googleapis.com/auth/drive.file';

  it('gives the code from a loopback address with this sign-in’s state', () => {
    expect(codeFromRedirect(ok, expected)).toBe('4/0Abc_d-e');
    expect(codeFromRedirect(`  ${ok.replace('127.0.0.1', 'localhost')}\n`, expected)).toBe('4/0Abc_d-e');
  });

  it('refuses anything else, saying why', () => {
    const cases: [unknown, RegExp][] = [
      ['', /Paste the whole address/],
      [42, /Paste the whole address/],
      ['4/0Abc_d-e', /not a web address/],
      [ok.replace('http://127.0.0.1', 'https://127.0.0.1'), /not the address Google sent/],
      [ok.replace('127.0.0.1', 'example.com'), /not the address Google sent/],
      [ok.replace('127.0.0.1', '100.64.0.10'), /not the address Google sent/],
      [ok.replace('127.0.0.1', 'user:pw@127.0.0.1'), /not the address Google sent/],
      [ok.replace('50123', '50124'), /another attempt/],
      [ok.replace('50123/', '50123/other'), /another attempt/],
      [ok.replace('S7aTe-value', 'S7aTe-valuf'), /another attempt/],
      [ok.replace('state=S7aTe-value&', ''), /another attempt/],
      ['http://127.0.0.1:50123/?state=S7aTe-value', /no code/],
      ['http://127.0.0.1:50123/?state=S7aTe-value&error=access_denied', /not allowed/],
      ['http://127.0.0.1:50123/?state=S7aTe-value&code=<script>', /not one Google makes/],
      [`${ok}${'x'.repeat(5000)}`, /too long/],
    ];
    for (const [input, why] of cases) expect(() => codeFromRedirect(input, expected), String(input)).toThrow(why);
  });

  it('is quick on adversarial input', () => {
    const started = performance.now();
    for (const input of [`http://127.0.0.1:50123/?state=S7aTe-value&code=${'a'.repeat(120_000)}`, `${'http://'.repeat(20_000)}`, `http://127.0.0.1:50123/?${'state=a&'.repeat(15_000)}`]) {
      expect(() => codeFromRedirect(input, expected)).toThrow();
    }
    expect(codeFromRedirect(`http://127.0.0.1:50123/?state=S7aTe-value&code=${'a/'.repeat(1000)}`, expected)).toHaveLength(2000);
    expect(performance.now() - started).toBeLessThan(1500);
  });
});

describe('connecting through the API', () => {
  it('connects by pasting the address back, and keeps the token private', async () => {
    const { app } = setup();
    let res = await request(app).get('/api/drive').expect(200);
    expect(res.body).toEqual({ state: 'not-connected', detail: null, account: null, folderName: 'Markdown Notebook', scope: 'file', folder: { name: 'Markdown Notebook', location: null, chosen: false }, sync: null, refused: false });
    expect((await request(app).get('/api/health')).body.drive).toBe('not-connected');

    res = await request(app).post('/api/drive/connect').expect(200);
    expect(new URL(res.body.authUrl).origin).toBe('https://accounts.fake-google.test');
    expect((await request(app).get('/api/drive')).body.state).toBe('connecting');
    const back = google.consent(res.body.authUrl);
    res = await request(app).post('/api/drive/finish').send({ url: back }).expect(200);
    expect(res.body).toMatchObject({ state: 'connected', account: 'robin.vale@example.com' });

    const stored = JSON.parse(readFileSync(tokenFile(), 'utf8'));
    expect(google.refreshTokens.has(stored.refreshToken)).toBe(true);
    expect(stored.scope).toBe(DRIVE_SCOPE);
    expect((await request(app).get('/api/health')).body.drive).toBe('connected');
    // The browser never sees the token, the code, the verifier or the client secret.
    for (const path of ['/api/drive', '/api/health']) expect(google.leaks(JSON.stringify((await request(app).get(path)).body))).toEqual([]);
    expect(google.leaks(JSON.stringify(res.body))).toEqual([]);
    // The token went to Google in the body of a POST, never in a URL.
    for (const seen of google.seen) expect(google.leaks(seen.url)).toEqual([]);
  });

  it('keeps the token file readable only by its owner, written whole', async () => {
    const { app } = setup();
    await connectByPaste(app);
    if (process.platform === 'win32') {
      const acl = execFileSync('icacls', [tokenFile()], { encoding: 'utf8' });
      expect(acl).toContain(userInfo().username);
      expect(acl).not.toMatch(/Everyone|BUILTIN\\Users|Authenticated Users/i);
    } else {
      expect(statSync(tokenFile()).mode & 0o777).toBe(0o600);
    }
    expect(readFileSync(tokenFile(), 'utf8').endsWith('}\n')).toBe(true);
  });

  it('finishes by itself when the browser comes back to the loopback listener', async () => {
    const { app } = setup({}, true);
    const { body } = await request(app).post('/api/drive/connect').expect(200);
    const back = google.consent(body.authUrl);
    expect(new URL(back).hostname).toBe('127.0.0.1');
    // A wrong state at the listener is refused, and the sign-in still waits.
    const wrong = new URL(back);
    wrong.searchParams.set('state', 'not-it');
    let page = await fetch(wrong);
    expect(page.status).toBe(400);
    expect(await page.text()).toContain('another attempt');
    page = await fetch(back);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toBe("default-src 'none'");
    expect(await page.text()).toContain('Connected to Google Drive');
    expect((await request(app).get('/api/drive')).body.state).toBe('connected');
    // It listens once only.
    await expect(fetch(back)).rejects.toThrow();
  });

  it('refuses a pasted address from another sign-in, and lets the person try again', async () => {
    const { app } = setup();
    const { body } = await request(app).post('/api/drive/connect').expect(200);
    const back = new URL(google.consent(body.authUrl));
    back.searchParams.set('state', 'forged');
    let res = await request(app).post('/api/drive/finish').send({ url: back.toString() }).expect(400);
    expect(res.body).toMatchObject({ code: 'DRIVE', error: expect.stringMatching(/another attempt/) });
    res = await request(app).post('/api/drive/finish').send({ url: 'http://evil.example.com/?code=x&state=y' }).expect(400);
    expect((await request(app).get('/api/drive')).body.state).toBe('connecting');
    await request(app).post('/api/drive/cancel').expect(200);
    expect((await request(app).get('/api/drive')).body.state).toBe('not-connected');
    await request(app).post('/api/drive/finish').send({ url: 'http://127.0.0.1:1/?code=a&state=b' }).expect(409);
  });

  it('shows no control characters from Google’s error in the message', () => {
    const expected = { redirectUri: 'http://127.0.0.1:53682/', state: 'abc' };
    const err = (() => {
      try {
        codeFromRedirect('http://127.0.0.1:53682/?state=abc&error=bad%1B%5B31mred%07%E2%80%AE', expected);
      } catch (e) {
        return (e as Error).message;
      }
      return '';
    })();
    expect(err).toBe('Google did not allow access (bad[31mred).');
  });

  it('says when access was refused, or the Drive box was unticked', async () => {
    let { app } = setup();
    let { body } = await request(app).post('/api/drive/connect').expect(200);
    let res = await request(app).post('/api/drive/finish').send({ url: google.consent(body.authUrl, { deny: true }) }).expect(400);
    expect(res.body.error).toMatch(/not allowed/);

    google.grantScope = 'openid';
    ({ app } = setup());
    ({ body } = await request(app).post('/api/drive/connect').expect(200));
    res = await request(app).post('/api/drive/finish').send({ url: google.consent(body.authUrl) }).expect(400);
    expect(res.body.error).toMatch(/leave that box ticked/);
    expect(existsSync(tokenFile())).toBe(false);
    expect(google.revoked).toHaveLength(1);
  });

  it('disconnects: deletes the token and revokes it at Google', async () => {
    const { app } = setup();
    await connectByPaste(app);
    const token = JSON.parse(readFileSync(tokenFile(), 'utf8')).refreshToken as string;
    const res = await request(app).post('/api/drive/disconnect').expect(200);
    expect(res.body.state).toBe('not-connected');
    expect(existsSync(tokenFile())).toBe(false);
    expect(google.revoked).toEqual([token]);
    const revoke = google.seen.find((s) => s.url.startsWith(FAKE.revoke))!;
    expect(revoke.method).toBe('POST');
    expect(revoke.url).not.toContain(token);
  });

  it('says what is missing when there is no OAuth client, without repeating the file', async () => {
    writeFileSync(join(folder, 'settings', 'secrets.json'), JSON.stringify({ web: { client_id: 'x', client_secret: 'FAKE-WEB-SECRET' } }));
    const { app } = setup();
    let res = await request(app).get('/api/drive').expect(200);
    expect(res.body.state).toBe('no-client');
    expect(res.body.detail).toMatch(/Desktop app/);
    res = await request(app).post('/api/drive/connect').expect(400);
    expect(JSON.stringify(res.body)).not.toContain('FAKE-WEB-SECRET');
    writeFileSync(join(folder, 'settings', 'secrets.json'), '{ not json FAKE-BROKEN-SECRET');
    res = await request(app).get('/api/drive').expect(200);
    expect(res.body.detail).toMatch(/not valid JSON/);
    expect(JSON.stringify(res.body)).not.toContain('FAKE-BROKEN-SECRET');
  });

  it('is off unless turned on', async () => {
    const config = normalizeConfig({ notesRoot: 'Garden Journal' }, folder);
    const app = createApp(config, '1.2.3', { drive: new DriveConnection(config.drive, { fetcher: google.fetch, endpoints: FAKE, listen: false }) });
    expect((await request(app).get('/api/health')).body.drive).toBe('off');
    expect((await request(app).get('/api/drive')).body.state).toBe('off');
    await request(app).post('/api/drive/connect').expect(409);
  });

  it('refuses every change from another website', async () => {
    const { app } = setup();
    for (const path of ['/api/drive/connect', '/api/drive/finish', '/api/drive/cancel', '/api/drive/disconnect']) {
      await request(app).post(path).set('Host', '127.0.0.1:8870').set('Origin', 'https://example.com').expect(403);
      await request(app).post(path).set('Host', '127.0.0.1:8870').set('Sec-Fetch-Site', 'cross-site').expect(403);
    }
    await request(app).get('/api/drive/connect').expect(404);
    expect(existsSync(tokenFile())).toBe(false);
  });

  it('never writes a secret to the log', async () => {
    const { app } = setup({}, true);
    await connectByPaste(app);
    await request(app).post('/api/drive/disconnect').expect(200);
    const { body } = await request(app).post('/api/drive/connect').expect(200);
    await request(app).post('/api/drive/finish').send({ url: google.consent(body.authUrl).replace('state=', 'state=x') }).expect(400);
    await request(app).post('/api/drive/cancel').expect(200);
    expect(logged.some((l) => l.includes('connected to Google Drive'))).toBe(true);
    expect(google.leaks(logged.join('\n'))).toEqual([]);
  });

  it('never tells the browser a full path, only file and folder names; the log has them', async () => {
    writeFileSync(join(folder, 'settings', 'secrets.json'), '{ broken');
    const { app } = setup();
    let res = await request(app).get('/api/drive').expect(200);
    expect(res.body.detail).toMatch(/secrets\.json.*settings folder/);
    expect(JSON.stringify(res.body)).not.toContain(folder);
    res = await request(app).post('/api/drive/connect').expect(400);
    expect(JSON.stringify(res.body)).not.toContain(folder);
    expect(logged.some((l) => l.includes(join(folder, 'settings', 'secrets.json')))).toBe(true);

    writeFileSync(join(folder, 'settings', 'secrets.json'), secretsJson());
    mkdirSync(join(folder, 'state'), { recursive: true });
    writeFileSync(tokenFile(), 'damaged');
    res = await request(app).get('/api/drive').expect(200);
    expect(res.body).toMatchObject({ state: 'error', detail: expect.stringMatching(/drive-token\.json, in the state folder/) });
    expect(JSON.stringify(res.body)).not.toContain(folder);
    for (const path of ['/api/health', '/api/drive']) expect(JSON.stringify((await request(app).get(path)).body)).not.toMatch(/[A-Za-z]:\\\\|\/(home|Users|tmp)\//);
  });

  it('keeps a refresh token that Google replaced, written whole and private', async () => {
    google.rotateRefresh = true;
    const { app, connection } = setup();
    await connectByPaste(app);
    const before = JSON.parse(readFileSync(tokenFile(), 'utf8'));
    const tokens = connection.tokens()!;
    tokens.invalidate();
    await tokens.get();
    const after = JSON.parse(readFileSync(tokenFile(), 'utf8'));
    expect(after.refreshToken).not.toBe(before.refreshToken);
    expect(google.refreshTokens.has(after.refreshToken)).toBe(true);
    expect(after.account).toBe('robin.vale@example.com');
    if (process.platform !== 'win32') expect(statSync(tokenFile()).mode & 0o777).toBe(0o600);
    expect(google.leaks(logged.join('\n'))).toEqual([]);
  });
});
