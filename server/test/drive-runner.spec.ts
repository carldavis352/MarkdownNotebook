import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import { DriveConnection } from '../src/drive/connection.js';
import { DriveSync } from '../src/drive/runner.js';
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
  const sync = new DriveSync(config, connection, { log, client: { sleep: async () => undefined }, onLocalChange });
  const app = createApp(config, '1.2.3', { drive: connection, sync });
  const { body } = await request(app).post('/api/drive/connect').expect(200);
  await request(app).post('/api/drive/finish').send({ url: drive.consent(body.authUrl) }).expect(200);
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
    // The sync state is beside the token, outside the notebook.
    expect(JSON.parse(readFileSync(join(folder, 'state', 'drive-sync.json'), 'utf8')).files['Welcome.md']).toBeDefined();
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
