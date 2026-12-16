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
    expect(res.body.sync.conflicts).toEqual([{ path: 'Welcome.md', copy: expect.stringMatching(/^Welcome \(conflict from Drive \d{4}-\d\d-\d\d \d\d-\d\d\)\.md$/), at: expect.any(String) }]);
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
