import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig, type Config } from '../src/config.js';
import { DriveConnection } from '../src/drive/connection.js';
import { DriveHub } from '../src/drive/hub.js';
import { Notebooks } from '../src/notebooks/runtime.js';
import { FakeDrive } from './fake-drive.js';
import { FAKE, secretsJson } from './fake-google.js';

/** Google Drive sync of several notebooks over one connection: each with its own Drive folder and records. */

let base: string;
let home: string;
let state: string;
let drive: FakeDrive;
let logged: string[];

const ACME = 'Markdown Notebook - Acme Co';

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'notebook-drive-notebooks-')));
  home = join(base, 'home');
  state = join(base, 'state');
  for (const dir of [join(home, 'Garden Journal'), join(home, 'Acme Co'), join(base, 'settings'), state]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(base, 'settings', 'secrets.json'), secretsJson());
  writeFileSync(join(home, 'Garden Journal', 'Spring planting.md'), '# Spring planting\n');
  writeFileSync(join(home, 'Acme Co', 'Quarterly plan.md'), '# Quarterly plan\n');
  drive = new FakeDrive();
  logged = [];
  for (const level of ['log', 'warn', 'error', 'info', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

function setup() {
  const config: Config = normalizeConfig(
    {
      notesRoot: join(home, 'Garden Journal'),
      notebookRoots: [home],
      history: false,
      drive: { enabled: true, secretsPath: 'settings/secrets.json', tokenPath: join(state, 'drive-token.json') },
    },
    base,
  );
  const log = (m: string) => logged.push(m);
  const connection = new DriveConnection(config.drive, { fetcher: drive.fetch, endpoints: FAKE, listen: false, log });
  const hub = new DriveHub(connection, { stateDir: state, log, client: { sleep: async () => undefined } });
  const notebooks = new Notebooks(config, { stateDir: state, home, services: { attach: (nb) => void hub.attach(nb) }, log: () => undefined });
  const app = createApp(config, '1.2.3', { notebooks, drive: connection });
  return { app, hub, notebooks, connection };
}

async function connect(app: ReturnType<typeof setup>['app']) {
  const { body } = await request(app).post('/api/drive/connect').expect(200);
  await request(app).post('/api/drive/finish').send({ url: drive.consent(body.authUrl) }).expect(200);
}

async function twoNotebooks() {
  const s = setup();
  const acme = s.notebooks.add({ name: 'Acme Co', root: join(home, 'Acme Co') });
  await request(s.app).get(`/api/notebooks/${acme.id}/health`).expect(200); // started on first use
  await connect(s.app);
  for (const id of ['default', acme.id]) s.hub.get(id)!.stop(); // the tests sync by hand
  return { ...s, acme };
}

describe('Google Drive sync of every notebook', () => {
  it('syncs two notebooks with two Drive folders, and nothing crosses between them', async () => {
    const { app, hub, acme } = await twoNotebooks();
    await request(app).post('/api/drive/sync').expect(200);
    const res = await request(app).post(`/api/notebooks/${acme.id}/drive/sync`).expect(200);
    expect(res.body).toMatchObject({ state: 'connected', account: 'robin.vale@example.com', folderName: ACME, sync: { last: { uploaded: 1 } } });
    expect((await request(app).get('/api/drive').expect(200)).body.folderName).toBe('Markdown Notebook');

    expect(drive.remotePaths('Markdown Notebook')).toEqual(['Spring planting.md']);
    expect(drive.remotePaths(ACME)).toEqual(['Quarterly plan.md']);

    // A note added in Drive to one notebook's folder comes down to that notebook only.
    drive.appName = ACME;
    drive.remoteWrite('From phone.md', 'from the phone');
    await hub.get('default')!.syncNow();
    await hub.get(acme.id)!.syncNow();
    expect(readFileSync(join(home, 'Acme Co', 'From phone.md'), 'utf8')).toBe('from the phone');
    expect(existsSync(join(home, 'Garden Journal', 'From phone.md'))).toBe(false);
    expect(drive.remotePaths('Markdown Notebook')).toEqual(['Spring planting.md']);

    // Each keeps its own records, in its own state folder.
    const records = (id: string) => JSON.parse(readFileSync(join(state, 'notebook-state', id, 'drive', 'sync.json'), 'utf8')) as { files: Record<string, unknown>; folderId: string };
    expect(Object.keys(records('default').files)).toEqual(['Spring planting.md']);
    expect(Object.keys(records(acme.id).files).sort()).toEqual(['From phone.md', 'Quarterly plan.md']);
    expect(records('default').folderId).not.toBe(records(acme.id).folderId);
    expect(JSON.parse(readFileSync(join(state, 'notebook-state', acme.id, 'drive', 'folder.json'), 'utf8'))).toEqual({ name: ACME });
  });

  it('holds many deletes per notebook, and allowing them in one leaves the other waiting', async () => {
    const { app, hub, acme } = await twoNotebooks();
    for (const name of ['Markdown Notebook', ACME]) {
      drive.appName = name;
      for (let i = 0; i < 25; i++) drive.remoteWrite(`Old/${i}.md`, `note ${i}`);
    }
    for (const id of ['default', acme.id]) await hub.get(id)!.syncNow();
    for (const name of ['Markdown Notebook', ACME]) {
      drive.appName = name;
      drive.remoteTrash('Old');
    }
    for (const id of ['default', acme.id]) await hub.get(id)!.syncNow();

    const waiting = async (path: string) => (await request(app).get(path).expect(200)).body.sync.waiting;
    expect(await waiting('/api/drive')).toEqual([{ direction: 'local', count: 25, paths: expect.arrayContaining(['Old/0.md']) }]);
    expect(await waiting(`/api/notebooks/${acme.id}/drive`)).toEqual([{ direction: 'local', count: 25, paths: expect.arrayContaining(['Old/0.md']) }]);

    await request(app).post(`/api/notebooks/${acme.id}/drive/deletes`).send({ direction: 'local', allow: true }).expect(200);
    await hub.get(acme.id)!.syncNow();
    await hub.get('default')!.syncNow();
    expect(await waiting(`/api/notebooks/${acme.id}/drive`)).toEqual([]);
    expect(existsSync(join(home, 'Acme Co', 'Old', '3.md'))).toBe(false);
    // The other notebook still asks, and still has its files.
    expect(await waiting('/api/drive')).toHaveLength(1);
    expect(readFileSync(join(home, 'Garden Journal', 'Old', '3.md'), 'utf8')).toBe('note 3');

    // Removed files are in that notebook's own trash, and restore into it.
    const removed = (await request(app).get(`/api/notebooks/${acme.id}/drive`).expect(200)).body.sync.removed;
    expect(removed).toHaveLength(25);
    expect((await request(app).get('/api/drive').expect(200)).body.sync.removed).toEqual([]);
    const id = removed.find((r: { path: string }) => r.path === 'Old/3.md').id;
    await request(app).post('/api/drive/restore').send({ id }).expect(404);
    await request(app).post(`/api/notebooks/${acme.id}/drive/restore`).send({ id }).expect(200);
    expect(readFileSync(join(home, 'Acme Co', 'Old', '3.md'), 'utf8')).toBe('note 3');
  });

  it('keeps conflicts to the notebook they happened in', async () => {
    const { app, hub, acme } = await twoNotebooks();
    for (const id of ['default', acme.id]) await hub.get(id)!.syncNow();
    writeFileSync(join(home, 'Acme Co', 'Quarterly plan.md'), '# Edited here\n');
    drive.appName = ACME;
    drive.remoteWrite('Quarterly plan.md', '# Edited in Drive\n');
    for (const id of ['default', acme.id]) await hub.get(id)!.syncNow();
    expect((await request(app).get(`/api/notebooks/${acme.id}/drive`)).body.sync.conflicts).toHaveLength(1);
    expect((await request(app).get('/api/drive')).body.sync.conflicts).toEqual([]);
  });

  it('connects and disconnects once for every notebook', async () => {
    const { app, hub, acme } = await twoNotebooks();
    expect((await request(app).get(`/api/notebooks/${acme.id}/drive`)).body.state).toBe('connected');
    await request(app).post(`/api/notebooks/${acme.id}/drive/disconnect`).expect(200);
    expect((await request(app).get('/api/drive')).body.state).toBe('not-connected');
    await request(app).post(`/api/notebooks/${acme.id}/drive/sync`).expect(409);
    expect(hub.get(acme.id)).not.toBeNull();
    // The routes refuse other websites like every other change.
    await request(app).post(`/api/notebooks/${acme.id}/drive/connect`).set('Host', '127.0.0.1:8870').set('Origin', 'https://example.com').expect(403);
  });

  it('never gives two notebooks one Drive folder, and keeps a folder name when the notebook is renamed', async () => {
    const { notebooks, hub, app } = setup();
    // Names that clean up to the same folder name.
    const a = notebooks.add({ name: 'Acme/Co', root: join(home, 'Acme Co') });
    mkdirSync(join(home, 'Acme Co 2'));
    const b = notebooks.add({ name: 'Acme Co', root: join(home, 'Acme Co 2') });
    await request(app).get(`/api/notebooks/${a.id}/health`).expect(200);
    await request(app).get(`/api/notebooks/${b.id}/health`).expect(200);
    expect(hub.get(a.id)!.folderName).toBe('Markdown Notebook - Acme Co');
    expect(hub.get(b.id)!.folderName).toBe('Markdown Notebook - Acme Co 2');
    notebooks.rename(a.id, 'Kit Harlow');
    expect(hub.get(a.id)!.folderName).toBe('Markdown Notebook - Acme Co');
  });

  it('moves config.json’s notebook’s records from before, so it doesn’t sync afresh', async () => {
    // Where they were: beside the token, and the trash in notebook-state/default/drive-trash.
    writeFileSync(join(state, 'drive-sync.json'), '{"version":1}');
    mkdirSync(join(state, 'notebook-state', 'default', 'drive-trash', '2026-03-14T09-30-00-000Z'), { recursive: true });
    writeFileSync(join(state, 'notebook-state', 'default', 'drive-trash', '2026-03-14T09-30-00-000Z', 'Old.md'), 'old');
    setup();
    expect(readFileSync(join(state, 'notebook-state', 'default', 'drive', 'sync.json'), 'utf8')).toBe('{"version":1}');
    expect(readFileSync(join(state, 'notebook-state', 'default', 'drive', 'trash', '2026-03-14T09-30-00-000Z', 'Old.md'), 'utf8')).toBe('old');
    expect(existsSync(join(state, 'drive-sync.json'))).toBe(false);
    expect(existsSync(join(state, 'notebook-state', 'default', 'drive-trash'))).toBe(false);
  });

  it('stops a notebook’s sync when it is removed from the list', async () => {
    const { notebooks, hub, acme } = await twoNotebooks();
    const sync = hub.get(acme.id)!;
    const halt = vi.spyOn(sync, 'halt');
    await notebooks.remove(acme.id);
    expect(halt).toHaveBeenCalled();
    expect(hub.get(acme.id)).toBeNull();
    expect(drive.leaks(logged.join('\n'))).toEqual([]);
  });
});
