import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig, type Config } from '../src/config.js';
import { DriveConnection } from '../src/drive/connection.js';
import { DRIVE_FULL_SCOPE, DRIVE_SCOPE } from '../src/drive/google.js';
import { DriveHub } from '../src/drive/hub.js';
import { Notebooks } from '../src/notebooks/runtime.js';
import { FakeDrive } from './fake-drive.js';
import { FAKE, secretsJson } from './fake-google.js';

/** Full access to the Drive (opt-in): the access setting, and choosing any folder for a notebook. */

let base: string;
let home: string;
let state: string;
let drive: FakeDrive;
let logged: string[];

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'notebook-drive-full-')));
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

function setup(scope?: 'file' | 'full') {
  const config: Config = normalizeConfig(
    {
      notesRoot: join(home, 'Garden Journal'),
      notebookRoots: [home],
      history: false,
      drive: { enabled: true, secretsPath: 'settings/secrets.json', tokenPath: join(state, 'drive-token.json'), ...(scope ? { scope } : {}) },
    },
    base,
  );
  const log = (m: string) => logged.push(m);
  const connection = new DriveConnection(config.drive, { fetcher: drive.fetch, endpoints: FAKE, listen: false, log });
  const hub = new DriveHub(connection, { stateDir: state, log, client: { sleep: async () => undefined } });
  const notebooks = new Notebooks(config, { stateDir: state, home, services: { attach: (nb) => void hub.attach(nb) }, log: () => undefined });
  const app = createApp(config, '1.2.3', { notebooks, drive: connection });
  return { app, hub, notebooks, connection, config };
}

type App = ReturnType<typeof setup>['app'];

async function connect(app: App, base = '/api') {
  const { body } = await request(app).post(`${base}/drive/connect`).expect(200);
  const url = new URL(body.authUrl);
  await request(app).post(`${base}/drive/finish`).send({ url: drive.consent(body.authUrl) }).expect(200);
  return url.searchParams.get('scope');
}

/** The person's own Drive: folders the app didn't make. */
function theirDrive() {
  const projects = drive.userFolder('Projects');
  const notes = drive.userFolder('Garden notes', projects.id);
  drive.userFile('Old idea.md', notes.id, 'from before');
  const laptop = drive.userFolder('My Laptop', null); // a Computers backup: no parent anyone can see
  const docs = drive.userFolder('Documents', laptop.id);
  const work = drive.userFolder('Acme notes', docs.id);
  const shared = drive.userFolder('Kit Harlow shared', null, { shared: true });
  const viewOnly = drive.userFolder('Read only from Kit', null, { shared: true, readOnly: true });
  const doc = drive.userFile('Plan', projects.id, null, 'application/vnd.google-apps.document');
  const link = drive.shortcut('Garden notes (shortcut)', 'root', notes.id);
  return { projects, notes, laptop, docs, work, shared, viewOnly, doc, link };
}

describe('what the app may reach in Google Drive', () => {
  it('reads drive.scope from config.json: "file" unless set to "full"', () => {
    expect(normalizeConfig({ drive: { enabled: true } }, base).drive.scope).toBe('file');
    expect(normalizeConfig({ drive: { enabled: true, scope: 'full' } }, base).drive.scope).toBe('full');
    expect(() => normalizeConfig({ drive: { scope: 'everything' } }, base)).toThrow(/drive.scope/);
  });

  it('asks only for drive.file unless full access is chosen, and has no chooser then', async () => {
    const { app } = setup();
    expect((await request(app).get('/api/drive')).body).toMatchObject({ scope: 'file', folder: { chosen: false } });
    expect(await connect(app)).toBe(DRIVE_SCOPE);
    const { notes } = theirDrive();
    await request(app).get('/api/drive/folders').expect(409);
    await request(app).post('/api/drive/folder').send({ id: notes.id }).expect(409);
  });

  it('asks for the full drive scope with drive.scope "full" in config.json', async () => {
    const { app } = setup('full');
    expect((await request(app).get('/api/drive')).body.scope).toBe('full');
    expect(await connect(app)).toBe(DRIVE_FULL_SCOPE);
    expect(JSON.parse(readFileSync(join(state, 'drive-token.json'), 'utf8')).scope).toBe(DRIVE_FULL_SCOPE);
  });

  it('switching access disconnects and revokes the old sign-in, and the next sign-in asks for the new access', async () => {
    const { app, connection } = setup();
    await connect(app);
    const before = [...drive.refreshTokens];
    const res = await request(app).post('/api/drive/scope').send({ scope: 'full' }).expect(200);
    expect(res.body).toMatchObject({ state: 'not-connected', scope: 'full' });
    expect(drive.revoked).toEqual(before);
    expect(existsSync(join(state, 'drive-token.json'))).toBe(false);
    expect(await connect(app)).toBe(DRIVE_FULL_SCOPE);
    expect(connection.fullAccess()).toBe(true);
    // The choice is the app's, kept beside the token; setting the same access again changes nothing.
    await request(app).post('/api/drive/scope').send({ scope: 'full' }).expect(200);
    expect(connection.connected()).toBe(true);
    await request(app).post('/api/drive/scope').send({ scope: 'everything' }).expect(400);
    await request(app).post('/api/drive/scope').set('Host', '127.0.0.1:8870').set('Origin', 'https://example.com').send({ scope: 'file' }).expect(403);
    await request(app).post('/api/drive/scope').send({ scope: 'file' }).expect(200);
    expect(connection.connected()).toBe(false);
  });

  it('refuses a sign-in where full access was unticked', async () => {
    const { app } = setup('full');
    drive.grantScope = DRIVE_SCOPE;
    const { body } = await request(app).post('/api/drive/connect').expect(200);
    const res = await request(app).post('/api/drive/finish').send({ url: drive.consent(body.authUrl) }).expect(400);
    expect(res.body.error).toMatch(/whole Drive was not allowed/);
  });
});

describe('choosing a folder, with full access', () => {
  it('browses My Drive and Shared with me, opens a folder, and finds a Computers backup by searching', async () => {
    const { app } = setup('full');
    await connect(app);
    const f = theirDrive();
    const top = (await request(app).get('/api/drive/folders').expect(200)).body.folders;
    expect(top).toEqual(
      expect.arrayContaining([
        { id: f.projects.id, name: 'Projects', where: 'My Drive' },
        { id: f.notes.id, name: 'Garden notes (shortcut)', where: 'My Drive' },
        { id: f.shared.id, name: 'Kit Harlow shared', where: 'Shared with me' },
      ]),
    );
    expect(top.map((t: { name: string }) => t.name)).not.toContain('My Laptop');
    const inside = (await request(app).get(`/api/drive/folders?parent=${f.projects.id}`).expect(200)).body.folders;
    expect(inside).toEqual([{ id: f.notes.id, name: 'Garden notes', where: 'My Drive / Projects' }]); // never the Google Doc
    const found = (await request(app).get('/api/drive/folders?q=acme').expect(200)).body.folders;
    expect(found).toEqual([{ id: f.work.id, name: 'Acme notes', where: 'My Laptop / Documents' }]);
    await request(app).get('/api/drive/folders?q=').expect(400);
    await request(app).get(`/api/drive/folders?q=${'x'.repeat(101)}`).expect(400);
    await request(app).get('/api/drive/folders?parent=../../etc').expect(400);
  });

  it('syncs a notebook with the folder chosen, and Change folder moves it to another', async () => {
    const { app, hub } = setup('full');
    await connect(app);
    const f = theirDrive();
    hub.get('default')!.stop();
    const res = await request(app).post('/api/drive/folder').send({ id: f.notes.id }).expect(200);
    expect(res.body).toMatchObject({ folderName: 'Garden notes', folder: { name: 'Garden notes', location: 'My Drive / Projects', chosen: true } });
    hub.get('default')!.stop();
    await hub.get('default')!.syncNow();
    expect(drive.pathsIn(f.notes.id)).toEqual(['Old idea.md', 'Spring planting.md']);
    expect(readFileSync(join(home, 'Garden Journal', 'Old idea.md'), 'utf8')).toBe('from before');
    expect(drive.appFolder()).toBeUndefined(); // the app made no folder of its own

    // Change folder: to one in a Computers backup. Nothing is deleted on either side.
    await request(app).post('/api/drive/folder').send({ id: f.work.id }).expect(200);
    hub.get('default')!.stop();
    await hub.get('default')!.syncNow();
    expect(drive.pathsIn(f.work.id)).toEqual(['Old idea.md', 'Spring planting.md']);
    expect(drive.pathsIn(f.notes.id)).toEqual(['Old idea.md', 'Spring planting.md']);
    expect(JSON.parse(readFileSync(join(state, 'notebook-state', 'default', 'drive', 'folder.json'), 'utf8'))).toMatchObject({
      chosen: { id: f.work.id, name: 'Acme notes', location: 'My Laptop / Documents' },
    });
  });

  it('accepts a shortcut as the folder it points at', async () => {
    const { app } = setup('full');
    await connect(app);
    const f = theirDrive();
    const res = await request(app).post('/api/drive/folder').send({ id: f.link.id }).expect(200);
    expect(res.body.folder).toMatchObject({ name: 'Garden notes', chosen: true });
  });

  it('refuses what is not a folder it can use: a Google Doc, a file, My Drive itself, the trash, a view-only share, a bad id', async () => {
    const { app } = setup('full');
    await connect(app);
    const f = theirDrive();
    const file = drive.userFile('Loose.md', f.projects.id);
    const binned = drive.userFolder('Binned', f.projects.id, { trashed: true });
    const refused = async (id: unknown, status = 400) => (await request(app).post('/api/drive/folder').send({ id }).expect(status)).body.error;
    expect(await refused(f.doc.id)).toMatch(/not a folder/);
    expect(await refused(file.id)).toMatch(/not a folder/);
    expect(await refused('root')).toMatch(/not the whole of it/);
    expect(await refused(binned.id)).toMatch(/trash/);
    expect(await refused(f.viewOnly.id)).toMatch(/only view/);
    expect(await refused('no-such-folder', 404)).toMatch(/can’t open it/);
    expect(await refused('../secrets.json')).toMatch(/not a Drive folder/);
    expect(await refused(42)).toMatch(/not a Drive folder/);
    expect(existsSync(join(state, 'notebook-state', 'default', 'drive', 'folder.json'))).toBe(false); // nothing chosen
  });

  it('never lets two notebooks sync with one folder, or one inside the other', async () => {
    const { app, notebooks } = setup('full');
    const acme = notebooks.add({ name: 'Acme Co', root: join(home, 'Acme Co') });
    await connect(app);
    const f = theirDrive();
    await request(app).post('/api/drive/folder').send({ id: f.projects.id }).expect(200);
    const other = `/api/notebooks/${acme.id}/drive/folder`;
    expect((await request(app).post(other).send({ id: f.projects.id }).expect(409)).body.error).toMatch(/Another notebook/);
    expect((await request(app).post(other).send({ id: f.notes.id }).expect(409)).body.error).toMatch(/Another notebook/);
    await request(app).post(other).send({ id: f.work.id }).expect(200);
    expect((await request(app).post('/api/drive/folder').send({ id: f.docs.id }).expect(409)).body.error).toMatch(/Another notebook/);
  });

  it('lets only one of two notebooks choosing the same folder at once have it', async () => {
    const { app, notebooks } = setup('full');
    const acme = notebooks.add({ name: 'Acme Co', root: join(home, 'Acme Co') });
    await connect(app);
    const f = theirDrive();
    drive.delayMs = 5; // the two checks overlap unless they take turns
    const results = await Promise.all([
      request(app).post('/api/drive/folder').send({ id: f.notes.id }),
      request(app).post(`/api/notebooks/${acme.id}/drive/folder`).send({ id: f.notes.id }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('sees a notebook folder nested deeper than a dozen folders', async () => {
    const { app, notebooks } = setup('full');
    const acme = notebooks.add({ name: 'Acme Co', root: join(home, 'Acme Co') });
    await connect(app);
    let at = drive.userFolder('Level 0');
    const top = at;
    for (let i = 1; i <= 20; i++) at = drive.userFolder(`Level ${i}`, at.id);
    await request(app).post('/api/drive/folder').send({ id: at.id }).expect(200);
    expect((await request(app).post(`/api/notebooks/${acme.id}/drive/folder`).send({ id: top.id }).expect(409)).body.error).toMatch(/Another notebook/);
  });

  it('goes back to the app’s own folder with access to only its files, and keeps the choice for later', async () => {
    const { app, hub } = setup('full');
    await connect(app);
    const f = theirDrive();
    await request(app).post('/api/drive/folder').send({ id: f.notes.id }).expect(200);
    await request(app).post('/api/drive/scope').send({ scope: 'file' }).expect(200);
    await connect(app);
    const status = (await request(app).get('/api/drive').expect(200)).body;
    expect(status).toMatchObject({ scope: 'file', folderName: 'Markdown Notebook', folder: { chosen: false } });
    hub.get('default')!.stop();
    await hub.get('default')!.syncNow();
    expect(drive.remotePaths()).toEqual(['Spring planting.md']);
  });

  it('says so, and makes no other folder, when the chosen folder is gone', async () => {
    const { app, hub } = setup('full');
    await connect(app);
    const f = theirDrive();
    await request(app).post('/api/drive/folder').send({ id: f.notes.id }).expect(200);
    hub.get('default')!.stop();
    f.notes.trashed = true;
    await hub.get('default')!.syncNow();
    const status = (await request(app).get('/api/drive').expect(200)).body;
    expect(status.sync.lastError).toMatch(/no longer in your Google Drive/);
    expect(drive.appFolder()).toBeUndefined();
    expect(drive.leaks(logged.join('\n'))).toEqual([]);
    expect(drive.leaks(JSON.stringify(status))).toEqual([]);
  });
});
