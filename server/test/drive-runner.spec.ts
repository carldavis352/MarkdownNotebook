import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import { DriveConnection } from '../src/drive/connection.js';
import { DriveHub } from '../src/drive/hub.js';
import { ChangeHub } from '../src/live/events.js';
import { FakeDrive } from './fake-drive.js';
import { FAKE, secretsJson } from './fake-google.js';

let folder: string;
let drive: FakeDrive;
let logged: string[];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'notebook-drive-runner-'));
  mkdirSync(join(folder, 'Garden Journal'));
  mkdirSync(join(folder, 'settings'));
  writeFileSync(join(folder, 'settings', 'secrets.json'), secretsJson());
  writeFileSync(join(folder, 'Garden Journal', 'Welcome.md'), '# Welcome\n');
  drive = new FakeDrive();
  logged = [];
  for (const level of ['log', 'warn', 'error', 'info', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function connected(onLocalChange?: (paths: string[]) => void) {
  const config = normalizeConfig(
    { notesRoot: 'Garden Journal', drive: { enabled: true, secretsPath: 'settings/secrets.json', tokenPath: 'state/drive-token.json' } },
    folder,
  );
  const log = (m: string) => logged.push(m);
  const connection = new DriveConnection(config.drive, { fetcher: drive.fetch, endpoints: FAKE, listen: false, log });
  const changes = new ChangeHub();
  if (onLocalChange) vi.spyOn(changes, 'publish').mockImplementation((event) => onLocalChange(event.paths));
  const driveHub = new DriveHub(connection, { stateDir: null, log, client: { sleep: async () => undefined } });
  const app = createApp(config, '1.2.3', { drive: connection, driveHub, hub: changes });
  const { body } = await request(app).post('/api/drive/connect').expect(200);
  await request(app).post('/api/drive/finish').send({ url: drive.consent(body.authUrl) }).expect(200);
  const sync = driveHub.get('default')!;
  sync.stop(); // the tests sync by hand
  return { app, sync, config };
}

describe('syncing through the app', () => {
  it('syncs on request, and the status says what it did, never a token', async () => {
    const { app } = await connected();
    const res = await request(app).post('/api/drive/sync').expect(200);
    expect(res.body).toMatchObject({ state: 'connected', account: 'robin.vale@example.com', sync: { state: 'idle', lastError: null, last: { full: true, uploaded: 1 } } });
    expect(drive.remotePaths()).toEqual(['Welcome.md']);
    expect(drive.leaks(JSON.stringify(res.body))).toEqual([]);
    expect((await request(app).get('/api/health')).body.drive).toBe('connected');
    // The sync state is in the notebook's own state folder, outside the notebook.
    expect(JSON.parse(readFileSync(join(folder, 'state', 'notebook-state', 'default', 'drive', 'sync.json'), 'utf8')).files['Welcome.md']).toBeDefined();
    expect(drive.leaks(logged.join('\n'))).toEqual([]);
  });

  it('never runs two syncs at once', async () => {
    const { sync } = await connected();
    drive.delayMs = 5;
    await Promise.all([sync.syncNow(), sync.syncNow(), sync.syncNow()]);
    expect(drive.maxActive).toBe(1);
    expect(drive.remotePaths()).toEqual(['Welcome.md']);
  });

  it('lists conflicts in the status, newest first, with their copies', async () => {
    const { app, sync } = await connected();
    await sync.syncNow();
    writeFileSync(join(folder, 'Garden Journal', 'Welcome.md'), '# Welcome, edited here\n');
    drive.remoteWrite('Welcome.md', '# Welcome, edited in Drive\n');
    const res = await request(app).post('/api/drive/sync').expect(200);
    expect(res.body.sync.conflicts).toEqual([{ path: 'Welcome.md', copy: expect.stringMatching(/^Welcome \(conflict \d{4}-\d\d-\d\d \d\d-\d\d\)\.md$/), at: expect.any(String), kept: 'drive' }]);
  });

  it('says when the sync fails, and refuses sync requests from other websites or when not connected', async () => {
    const { app } = await connected();
    for (let i = 0; i < 6; i++) drive.trouble.push({ status: 503 });
    const res = await request(app).post('/api/drive/sync').expect(200);
    expect(res.body.sync).toMatchObject({ state: 'error', lastError: expect.stringMatching(/HTTP 503/) });
    await request(app).post('/api/drive/sync').set('Host', '127.0.0.1:8870').set('Origin', 'https://example.com').expect(403);
    await request(app).post('/api/drive/disconnect').expect(200);
    await request(app).post('/api/drive/sync').expect(409);
  });

  it('tells the open pages and history what it changed here, and takes the app’s saves as hints', async () => {
    const changed: string[][] = [];
    const { app, sync } = await connected((paths) => changed.push(paths));
    sync.watching(() => true);
    await sync.syncNow();
    drive.remoteWrite('From phone.md', 'hello');
    await sync.syncNow();
    expect(changed).toEqual([['From phone.md']]);
    // A save through the app hints its path; nothing else here is looked at.
    await request(app).post('/api/notes').send({ path: 'Garden plan.md', content: '# Plan' }).expect(201);
    writeFileSync(join(folder, 'Garden Journal', 'Unseen.md'), 'not reported by anyone');
    await sync.syncNow();
    expect(drive.remotePaths()).toEqual(['From phone.md', 'Garden plan.md', 'Welcome.md']);
  });
});

describe('signing in again', () => {
  it('when Google refuses the sign-in, signs in again without disconnecting, keeping the folder and what was synced', async () => {
    const { app, sync } = await connected();
    await sync.syncNow();
    const records = join(folder, 'state', 'notebook-state', 'default', 'drive', 'sync.json');
    const folderId = (JSON.parse(readFileSync(records, 'utf8')) as { folderId: string }).folderId;
    // Google withdraws the sign-in (a client in Testing, after seven days).
    drive.refreshTokens.clear();
    drive.accessTokens.clear();
    await sync.syncNow();
    const refused = await request(app).get('/api/drive').expect(200);
    expect(refused.body).toMatchObject({ state: 'error', refused: true, account: 'robin.vale@example.com', sync: { state: 'error' } });
    expect(refused.body.detail).toMatch(/Sign in again/);
    // Connect is for when not connected; Sign in again is this.
    await request(app).post('/api/drive/connect').send({}).expect(409);
    const { body } = await request(app).post('/api/drive/connect').send({ again: true }).expect(200);
    expect((await request(app).get('/api/drive').expect(200)).body).toMatchObject({ state: 'connecting', account: 'robin.vale@example.com' });
    const back = await request(app).post('/api/drive/finish').send({ url: drive.consent(body.authUrl) }).expect(200);
    expect(back.body).toMatchObject({ state: 'connected', refused: false });
    // The same folder and records: the next sync carries on, uploading only what changed.
    sync.stop();
    writeFileSync(join(folder, 'Garden Journal', 'Welcome.md'), '# Welcome, edited while refused\n');
    await sync.syncNow();
    const after = await request(app).get('/api/drive').expect(200);
    expect(after.body.sync).toMatchObject({ state: 'idle', last: { uploaded: 1, downloaded: 0 } });
    expect((JSON.parse(readFileSync(records, 'utf8')) as { folderId: string }).folderId).toBe(folderId);
    expect([...drive.items.values()].filter((i) => i.name === 'Markdown Notebook' && !i.trashed)).toHaveLength(1);
    expect(drive.remoteRead('Welcome.md')).toBe('# Welcome, edited while refused\n');
    expect(drive.leaks(logged.join('\n'))).toEqual([]);
  });

  it('refuses to sign in again as another account, keeping the refused sign-in and revoking the new one', async () => {
    const { app, sync } = await connected();
    await sync.syncNow();
    const before = readFileSync(join(folder, 'state', 'drive-token.json'), 'utf8');
    drive.refreshTokens.clear();
    drive.accessTokens.clear();
    await sync.syncNow();
    const { body } = await request(app).post('/api/drive/connect').send({ again: true }).expect(200);
    drive.account = 'kit.harlow@example.com';
    const res = await request(app).post('/api/drive/finish').send({ url: drive.consent(body.authUrl) }).expect(409);
    expect(res.body.error).toMatch(/You signed in as kit\.harlow@example\.com, but the app syncs with the Google Drive of robin\.vale@example\.com/);
    expect(readFileSync(join(folder, 'state', 'drive-token.json'), 'utf8')).toBe(before);
    expect(drive.revoked).toHaveLength(1);
    expect((await request(app).get('/api/drive').expect(200)).body).toMatchObject({ state: 'error', refused: true, account: 'robin.vale@example.com' });
    // The right account is taken.
    drive.account = 'robin.vale@example.com';
    const again = await request(app).post('/api/drive/connect').send({ again: true }).expect(200);
    await request(app).post('/api/drive/finish').send({ url: drive.consent(again.body.authUrl) }).expect(200);
    expect((await request(app).get('/api/drive').expect(200)).body).toMatchObject({ state: 'connected', refused: false });
  });

  it('refuses to sign in again when the saved sign-in names no account, pointing to Disconnect and Connect', async () => {
    const { app, sync } = await connected();
    await sync.syncNow();
    const file = join(folder, 'state', 'drive-token.json');
    const saved = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify({ ...saved, account: null }));
    drive.refreshTokens.clear();
    drive.accessTokens.clear();
    await sync.syncNow();
    for (const who of ['kit.harlow@example.com', 'robin.vale@example.com']) {
      drive.account = who;
      const { body } = await request(app).post('/api/drive/connect').send({ again: true }).expect(200);
      const res = await request(app).post('/api/drive/finish').send({ url: drive.consent(body.authUrl) }).expect(409);
      expect(res.body.error).toMatch(/Disconnect, then Connect/);
    }
    expect((JSON.parse(readFileSync(file, 'utf8')) as { refreshToken: string }).refreshToken).toBe(saved['refreshToken']);
    // Disconnect, then Connect, still works, as anyone.
    drive.account = 'kit.harlow@example.com';
    await request(app).post('/api/drive/disconnect').expect(200);
    const fresh = await request(app).post('/api/drive/connect').send({}).expect(200);
    await request(app).post('/api/drive/finish').send({ url: drive.consent(fresh.body.authUrl) }).expect(200);
    expect((await request(app).get('/api/drive').expect(200)).body).toMatchObject({ state: 'connected', account: 'kit.harlow@example.com' });
  });

  it('can be cancelled, leaving the refused sign-in as it was', async () => {
    const { app, sync } = await connected();
    await sync.syncNow();
    drive.refreshTokens.clear();
    drive.accessTokens.clear();
    await sync.syncNow();
    await request(app).post('/api/drive/connect').send({ again: true }).expect(200);
    const res = await request(app).post('/api/drive/cancel').expect(200);
    expect(res.body).toMatchObject({ state: 'error', refused: true });
    expect(readFileSync(join(folder, 'state', 'drive-token.json'), 'utf8')).toContain('refreshToken');
  });
});

describe('the panel’s controls', () => {
  it('limits Sync now to once in ten seconds', async () => {
    const { app } = await connected();
    await request(app).post('/api/drive/sync').expect(200);
    const res = await request(app).post('/api/drive/sync').expect(429);
    expect(res.headers['retry-after']).toBe('10');
  });

  it('holds many deletes for the person, lets them keep or allow, and restores removed files', async () => {
    const { app, sync } = await connected();
    for (let i = 0; i < 25; i++) drive.remoteWrite(`Old/${i}.md`, `note ${i}`);
    await sync.syncNow();
    drive.remoteTrash('Old');
    await sync.syncNow();
    let body = (await request(app).get('/api/drive').expect(200)).body;
    expect(body.sync.waiting).toEqual([{ direction: 'local', count: 25, paths: expect.arrayContaining(['Old/0.md']) }]);
    await request(app).post('/api/drive/deletes').set('Host', '127.0.0.1:8870').set('Origin', 'https://example.com').send({ direction: 'local', allow: true }).expect(403);
    await request(app).post('/api/drive/deletes').send({ direction: 'sideways', allow: true }).expect(400);
    await request(app).post('/api/drive/deletes').send({ direction: 'local', allow: true }).expect(200);
    await sync.syncNow();
    body = (await request(app).get('/api/drive').expect(200)).body;
    expect(body.sync.waiting).toEqual([]);
    expect(body.sync.removed).toHaveLength(25);
    expect(JSON.stringify(body)).not.toContain(folder); // the trash is named, not its path
    const id = body.sync.removed.find((r: { path: string }) => r.path === 'Old/3.md').id;
    const restored = await request(app).post('/api/drive/restore').send({ id }).expect(200);
    expect(restored.body.restored).toBe('Old/3.md');
    expect(readFileSync(join(folder, 'Garden Journal', 'Old', '3.md'), 'utf8')).toBe('note 3');
    await request(app).post('/api/drive/restore').send({ id }).expect(404);
    await request(app).post('/api/drive/restore').send({ id: '../../secrets.json' }).expect(400);
  });

  it('stops a running sync before disconnecting, and sends nothing to Google after', async () => {
    const { app, sync } = await connected();
    for (let i = 0; i < 30; i++) writeFileSync(join(folder, 'Garden Journal', `n${i}.md`), `${i}`);
    drive.delayMs = 15;
    const running = sync.syncNow().catch(() => undefined);
    await new Promise((r) => setTimeout(r, 60));
    await request(app).post('/api/drive/disconnect').expect(200);
    const after = drive.seen.length;
    await running;
    await new Promise((r) => setTimeout(r, 100));
    expect(drive.seen.slice(after).filter((s) => s.auth)).toEqual([]);
    expect(drive.remotePaths().length).toBeLessThan(31);
    expect(logged.some((l) => l.includes('sync stopped'))).toBe(true);
  });
});
