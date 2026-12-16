import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { normalizeConfig, type Config } from '../src/config.js';
import { connectDrive, type ConnectOptions } from '../src/drive/connect-cli.js';
import { FAKE, secretsJson } from './fake-google.js';
import { FakeDrive } from './fake-drive.js';

let folder: string;
let drive: FakeDrive;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'notebook-drive-cli-'));
  mkdirSync(join(folder, 'Garden Journal'));
  mkdirSync(join(folder, 'settings'));
  writeFileSync(join(folder, 'settings', 'secrets.json'), secretsJson());
  drive = new FakeDrive();
});

const config = (drive: Record<string, unknown> = {}): Config =>
  normalizeConfig({ notesRoot: 'Garden Journal', drive: { enabled: true, secretsPath: 'settings/secrets.json', tokenPath: 'state/drive-token.json', ...drive } }, folder);
const tokenFile = () => join(folder, 'state', 'drive-token.json');

/** What the person pastes, a line at a time, as they get round to it. */
class Typing implements AsyncIterable<string> {
  private readonly queue: string[] = [];
  private wake: (() => void) | null = null;
  private ended = false;
  type(line: string): void {
    this.queue.push(line);
    this.wake?.();
  }
  end(): void {
    this.ended = true;
    this.wake?.();
  }
  async *[Symbol.asyncIterator](): AsyncIterator<string> {
    for (;;) {
      while (this.queue.length) yield this.queue.shift()!;
      if (this.ended) return;
      await new Promise<void>((r) => (this.wake = r));
      this.wake = null;
    }
  }
}

/** Run it; `answer` is called with each line printed, to play the person's part. */
async function run(cfg: Config, answer: (line: string) => void, extra: Partial<ConnectOptions> = {}) {
  const printed: string[] = [];
  const code = await connectDrive(cfg, {
    stateDir: join(folder, 'state'),
    out: (line) => {
      printed.push(line);
      answer(line);
    },
    lines: null,
    fetcher: drive.fetch,
    endpoints: FAKE,
    listen: false,
    ...extra,
  });
  const text = printed.join('\n');
  // Never the token, the code, the PKCE secret or the client secret.
  expect(drive.leaks(text)).toEqual([]);
  return { code, text };
}

const isConsent = (line: string) => line.startsWith(FAKE.auth);
/** Requests to the Drive API itself (not signing in, not asking who the account is). */
const apiCalls = () => drive.seen.filter((s) => s.url.startsWith(FAKE.api) && !s.url.includes('/about'));

describe('npm run drive:connect', () => {
  it('connects with the address pasted back, saves the token for the owner only, and checks the folder', async () => {
    const typing = new Typing();
    const { code, text } = await run(
      config(),
      (line) => {
        if (!isConsent(line)) return;
        typing.type('not an address');
        typing.type(drive.consent(line));
      },
      { lines: typing },
    );
    typing.end();
    expect(code).toBe(0);
    expect(text).toContain('That is not a web address');
    expect(text).toContain('Paste the address again');
    expect(text).toContain('Connected to Google Drive as robin.vale@example.com.');
    expect(text).toContain('There is no "Markdown Notebook" folder in your Drive yet');
    const saved = JSON.parse(readFileSync(tokenFile(), 'utf8')) as { refreshToken: string; account: string };
    expect(drive.refreshTokens.has(saved.refreshToken)).toBe(true);
    expect(saved.account).toBe('robin.vale@example.com');
    if (process.platform !== 'win32') expect(statSync(tokenFile()).mode & 0o777).toBe(0o600);
    // One request to the Drive API, to check the connection.
    expect(apiCalls()).toHaveLength(1);
  });

  it('finishes by itself when the browser comes back to the loopback listener', async () => {
    let redirect: Promise<Response> | null = null;
    const { code, text } = await run(
      config(),
      (line) => {
        // The browser, on this computer, following Google's redirect.
        if (isConsent(line)) redirect = fetch(drive.consent(line));
      },
      { listen: true },
    );
    expect(code).toBe(0);
    expect(text).toContain('Connected to Google Drive');
    expect((await redirect!).status).toBe(200);
    expect(existsSync(tokenFile())).toBe(true);
  });

  it('only checks the connection when it is connected already, and finds the folder', async () => {
    const typing = new Typing();
    await run(config(), (line) => isConsent(line) && typing.type(drive.consent(line)), { lines: typing });
    typing.end();
    drive.remoteWrite('Seed list.md', '# Seeds');
    const before = drive.seen.length;
    const again = await run(config(), () => undefined);
    expect(again.code).toBe(0);
    expect(again.text).toContain('Already connected to Google Drive as robin.vale@example.com');
    expect(again.text).toContain('the notebook will sync with the folder "Markdown Notebook"');
    expect(drive.seen.slice(before).some((s) => s.url.startsWith(FAKE.token) && s.body.includes('authorization_code'))).toBe(false);
  });

  it('checks the folder the notebook last synced with', async () => {
    const typing = new Typing();
    await run(config(), (line) => isConsent(line) && typing.type(drive.consent(line)), { lines: typing });
    typing.end();
    const synced = drive.remoteWrite('Seed list.md', '# Seeds').parents[0]!;
    const records = join(folder, 'state', 'notebook-state', 'default', 'drive');
    mkdirSync(records, { recursive: true });
    writeFileSync(join(records, 'sync.json'), JSON.stringify({ folderId: synced }));
    expect((await run(config(), () => undefined)).text).toContain('the notebook syncs with "Markdown Notebook"');
    writeFileSync(join(records, 'sync.json'), JSON.stringify({ folderId: 'gone0000' }));
    const gone = await run(config(), () => undefined);
    expect(gone.code).toBe(0);
    expect(gone.text).toContain('is no longer there');
  });

  it('says what is missing when Drive sync is off or there is no OAuth client', async () => {
    expect((await run(config({ enabled: false }), () => undefined)).code).toBe(2);
    const none = await run(config({ secretsPath: 'settings/missing.json' }), () => undefined);
    expect(none.code).toBe(2);
    expect(none.text).toContain('google-drive-setup.md');
    expect(existsSync(tokenFile())).toBe(false);
  });

  it('stops when access is refused, and saves nothing', async () => {
    const typing = new Typing();
    const { code, text } = await run(config(), (line) => isConsent(line) && typing.type(drive.consent(line, { deny: true })), { lines: typing });
    typing.end();
    expect(code).toBe(1);
    expect(text).toContain('Access was not allowed');
    expect(existsSync(tokenFile())).toBe(false);
  });

  it('gives up after a while with no answer', async () => {
    const { code, text } = await run(config(), () => undefined, { signInMs: 50 });
    expect(code).toBe(1);
    expect(text).toContain('No answer from Google');
    expect(existsSync(tokenFile())).toBe(false);
  });
});
