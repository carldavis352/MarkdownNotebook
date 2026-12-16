import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import { Notebooks } from '../src/notebooks/runtime.js';
import { ClientConfigError, pairingStateDir, parseClientConfig } from '../src/remote/client-cli.js';
import { checkServerUrl } from '../src/remote/hub-client.js';
import { ReplicaSync } from '../src/remote/replica.js';

let base: string;
let hubRoot: string;
let here: string;
let server: Server;
let url: string;
let app: ReturnType<typeof createApp>;
let replicas: ReplicaSync[];
let notebooks: Notebooks;

beforeEach(async () => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sync-replica-')));
  hubRoot = join(base, 'hub');
  here = join(base, 'laptop');
  mkdirSync(join(hubRoot, 'Plans'), { recursive: true });
  writeFileSync(join(hubRoot, 'Welcome.md'), '# Welcome\n');
  writeFileSync(join(hubRoot, 'Plans', 'Spring planting.md'), '# Spring planting\n\nTomatoes\nBeans\nPeas\n\n## Notes\nWater daily\n');
  const config = normalizeConfig({ notesRoot: hubRoot, history: false }, base);
  app = createApp(config, '1.2.3', { notebooks: (notebooks = new Notebooks(config, { stateDir: join(base, 'hub-state'), log: () => undefined })) });
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  replicas = [];
});

afterEach(async () => {
  await Promise.all(replicas.map((r) => r.stop()));
  await new Promise((r) => server.close(r));
});

let clock = new Date(2026, 9, 29, 15, 30);
function replica(device = 'Robin laptop', root = here, extra: Partial<ConstructorParameters<typeof ReplicaSync>[0]> = {}): ReplicaSync {
  const r = new ReplicaSync({ root, remote: url, stateDir: join(base, `state-${device}`), device, log: () => undefined, now: () => clock, ...extra });
  replicas.push(r);
  return r;
}

const readHere = (p: string) => readFileSync(join(here, p), 'utf8');
const readHub = (p: string) => readFileSync(join(hubRoot, p), 'utf8');

describe('a replica', () => {
  it('fills an empty folder from the server, then sends what changes here', async () => {
    const r = replica();
    await r.syncNow();
    expect(readHere('Plans/Spring planting.md')).toContain('Tomatoes');
    expect(r.status()).toMatchObject({ state: 'idle', downloaded: 2, uploaded: 0 });

    writeFileSync(join(here, 'Plans', 'Beans.md'), 'Runner beans\n');
    writeFileSync(join(here, 'Welcome.md'), '# Welcome, from the laptop\n');
    await r.syncNow();
    expect(readHub('Plans/Beans.md')).toBe('Runner beans\n');
    expect(readHub('Welcome.md')).toBe('# Welcome, from the laptop\n');
  });

  it('takes the server’s edits and deletions, keeping a deleted file in its trash', async () => {
    const r = replica();
    await r.syncNow();
    writeFileSync(join(hubRoot, 'Welcome.md'), '# Welcome, edited on the server\n');
    rmSync(join(hubRoot, 'Plans', 'Spring planting.md'));
    await r.syncNow();
    expect(readHere('Welcome.md')).toBe('# Welcome, edited on the server\n');
    expect(existsSync(join(here, 'Plans'))).toBe(false);
    const day = readdirSync(r.trashDir)[0]!;
    expect(readFileSync(join(r.trashDir, day, 'Plans', 'Spring planting.md'), 'utf8')).toContain('Tomatoes');
  });

  it('leaves its own copy of what the server stops syncing (the notebook’s "leave out of sync")', async () => {
    const r = replica();
    await r.syncNow();
    notebooks.default.config.syncExclude = ['Plans'];
    await r.syncNow();
    await r.syncNow();
    expect(readHere('Plans/Spring planting.md')).toContain('Tomatoes');
    expect(readHub('Plans/Spring planting.md')).toContain('Tomatoes');
    expect(r.status().waiting).toEqual([]);
    expect(existsSync(r.trashDir) ? readdirSync(r.trashDir) : []).toEqual([]);
  });

  it('deletes on the server what was deleted here', async () => {
    const r = replica();
    await r.syncNow();
    rmSync(join(here, 'Welcome.md'));
    await r.syncNow();
    expect(existsSync(join(hubRoot, 'Welcome.md'))).toBe(false);
  });

  it('merges edits to different parts of a note made on both sides', async () => {
    const r = replica();
    await r.syncNow();
    writeFileSync(join(here, 'Plans', 'Spring planting.md'), readHere('Plans/Spring planting.md').replace('Tomatoes', 'Cherry tomatoes'));
    writeFileSync(join(hubRoot, 'Plans', 'Spring planting.md'), readHub('Plans/Spring planting.md').replace('Water daily', 'Water every other day'));
    await r.syncNow();
    const merged = '# Spring planting\n\nCherry tomatoes\nBeans\nPeas\n\n## Notes\nWater every other day\n';
    expect(readHere('Plans/Spring planting.md')).toBe(merged);
    expect(readHub('Plans/Spring planting.md')).toBe(merged);
    expect(r.status().merged).toBe(1);
  });

  it('keeps both versions when the same lines changed on both sides', async () => {
    const r = replica();
    await r.syncNow();
    writeFileSync(join(here, 'Welcome.md'), '# Welcome, laptop\n');
    writeFileSync(join(hubRoot, 'Welcome.md'), '# Welcome, server\n');
    await r.syncNow();
    const copy = 'Welcome (conflict 2026-10-29 1530 Robin laptop).md';
    expect(readHere('Welcome.md')).toBe('# Welcome, server\n');
    expect(readHere(copy)).toBe('# Welcome, laptop\n');
    expect(readHub(copy)).toBe('# Welcome, laptop\n');
    expect(r.status().conflicts).toEqual([copy]);
  });

  it('keeps an edit that raced a delete', async () => {
    const r = replica();
    await r.syncNow();
    writeFileSync(join(here, 'Welcome.md'), '# Welcome, still wanted\n');
    rmSync(join(hubRoot, 'Welcome.md'));
    await r.syncNow();
    expect(readHub('Welcome.md')).toBe('# Welcome, still wanted\n');
  });

  it('keeps files the server only lists, tells the server about them, and never moves them', async () => {
    mkdirSync(here, { recursive: true });
    writeFileSync(join(here, 'shed.stl'), 'solid shed');
    const r = replica();
    await r.syncNow();
    expect(existsSync(join(hubRoot, 'shed.stl'))).toBe(false);
    expect(readHere('shed.stl')).toBe('solid shed');
    const listing = (await request(app).get('/api/sync/listing').expect(200)).body;
    expect(listing).toEqual([expect.objectContaining({ device: 'Robin laptop', root: here, files: [expect.objectContaining({ path: 'shed.stl' })] })]);
    expect(r.status().listed).toBe(1);
    // A restarted server has forgotten it; the replica sends it again.
    const config = normalizeConfig({ notesRoot: hubRoot, history: false }, base);
    const again = createApp(config, '1.2.3', { notebooks: (notebooks = new Notebooks(config, { stateDir: join(base, 'hub-state'), log: () => undefined })) });
    await new Promise((res) => server.close(res));
    server = again.listen(Number(new URL(url).port), '127.0.0.1');
    await new Promise((res) => server.once('listening', res));
    expect((await request(again).get('/api/sync/listing').expect(200)).body).toEqual([]);
    await r.syncNow();
    expect((await request(again).get('/api/sync/listing').expect(200)).body).toHaveLength(1);
  });

  it('never sends .git, Obsidian’s open panes or excluded folders, but does send the rest of .obsidian', async () => {
    mkdirSync(join(here, '.git'), { recursive: true });
    mkdirSync(join(here, '.obsidian'), { recursive: true });
    mkdirSync(join(here, 'Private'), { recursive: true });
    writeFileSync(join(here, '.git', 'HEAD'), 'ref: x');
    writeFileSync(join(here, '.obsidian', 'workspace.json'), '{}');
    writeFileSync(join(here, '.obsidian', 'hotkeys.json'), '{}');
    writeFileSync(join(here, 'Private', 'Diary.md'), 'secret');
    await replica('Robin laptop', here, { exclude: ['Private'] }).syncNow();
    expect(existsSync(join(hubRoot, '.obsidian', 'hotkeys.json'))).toBe(true);
    expect(existsSync(join(hubRoot, '.obsidian', 'workspace.json'))).toBe(false);
    expect(existsSync(join(hubRoot, '.git'))).toBe(false);
    expect(existsSync(join(hubRoot, 'Private'))).toBe(false);
  });

  it('skips a name the server can’t hold, and says so', async () => {
    mkdirSync(here, { recursive: true });
    writeFileSync(join(here, 'Draft~1.md'), 'x');
    const r = replica();
    await r.syncNow();
    expect(r.status().skipped).toEqual([expect.objectContaining({ path: 'Draft~1.md' })]);
  });

  it('keeps two laptops in step through the server', async () => {
    const other = join(base, 'desktop');
    const a = replica('Robin laptop');
    const b = replica('Kit desktop', other);
    await a.syncNow();
    await b.syncNow();
    writeFileSync(join(here, 'From the laptop.md'), 'hello');
    await a.syncNow();
    await b.syncNow();
    expect(readFileSync(join(other, 'From the laptop.md'), 'utf8')).toBe('hello');
    const status = (await request(app).get('/api/sync/status').expect(200)).body;
    expect(status.hub.devices.map((d: { device: string }) => d.device)).toEqual(['Kit desktop', 'Robin laptop']);
  });

  it('is offline, not broken, while the server can’t be reached, and catches up after', async () => {
    const r = replica();
    await r.syncNow();
    await new Promise((res) => server.close(res));
    writeFileSync(join(here, 'Offline.md'), 'written offline');
    await expect(r.syncNow()).rejects.toThrow(/can't reach/);
    expect(r.status().state).toBe('offline');
    server = app.listen(Number(new URL(url).port), '127.0.0.1');
    await new Promise((res) => server.once('listening', res));
    await r.syncNow();
    expect(readHub('Offline.md')).toBe('written offline');
  });

  it('never follows a link in its own folder out of it', async () => {
    const r = replica();
    await r.syncNow();
    const outside = join(base, 'outside');
    mkdirSync(outside);
    try {
      (await import('node:fs')).symlinkSync(outside, join(here, 'Linked'), 'junction');
    } catch {
      return;
    }
    mkdirSync(join(hubRoot, 'Linked'));
    writeFileSync(join(hubRoot, 'Linked', 'note.md'), 'x');
    await r.syncNow();
    expect(existsSync(join(outside, 'note.md'))).toBe(false);
    expect(r.status().skipped.map((s) => s.path)).toContain('Linked/note.md');
  });
});

describe('what a replica takes from a server', () => {
  const many = (dir: string, n: number) => {
    mkdirSync(join(dir, 'Many'), { recursive: true });
    for (let i = 0; i < n; i++) writeFileSync(join(dir, 'Many', `Note ${i}.md`), `note ${i}\n`);
  };

  it('holds back many deletes from the server until they are allowed', async () => {
    many(hubRoot, 25);
    const r = replica();
    await r.syncNow();
    rmSync(join(hubRoot, 'Many'), { recursive: true });
    writeFileSync(join(hubRoot, 'Welcome.md'), '# Welcome, still synced\n');
    await r.syncNow();
    expect(readdirSync(join(here, 'Many'))).toHaveLength(25);
    expect(readHere('Welcome.md')).toBe('# Welcome, still synced\n');
    expect(r.status().waiting).toEqual([expect.objectContaining({ direction: 'local', count: 25 })]);
    r.decide('local', true);
    await r.syncNow();
    expect(existsSync(join(here, 'Many'))).toBe(false);
    expect(r.status().waiting).toEqual([]);
  });

  it('can keep them instead: they go back to the server', async () => {
    many(hubRoot, 25);
    const r = replica();
    await r.syncNow();
    rmSync(join(hubRoot, 'Many'), { recursive: true });
    await r.syncNow();
    r.decide('local', false);
    await r.syncNow();
    expect(readdirSync(join(hubRoot, 'Many'))).toHaveLength(25);
  });

  it('holds back many deletes made here, and never takes an empty server as "delete everything"', async () => {
    many(hubRoot, 25);
    const r = replica();
    await r.syncNow();
    rmSync(join(here, 'Many'), { recursive: true });
    await r.syncNow();
    expect(readdirSync(join(hubRoot, 'Many'))).toHaveLength(25);
    expect(r.status().waiting).toEqual([expect.objectContaining({ direction: 'remote', count: 25 })]);

    // A server that suddenly lists nothing (a disk not mounted, say): two files are not "many",
    // but nothing is deleted here either.
    const other = join(base, 'small');
    const s = replica('Kit desktop', other);
    rmSync(join(hubRoot, 'Many'), { recursive: true });
    await s.syncNow();
    rmSync(join(hubRoot, 'Welcome.md'));
    rmSync(join(hubRoot, 'Plans'), { recursive: true });
    await s.syncNow();
    expect(readFileSync(join(other, 'Welcome.md'), 'utf8')).toBe('# Welcome\n');
    expect(s.status().waiting).toEqual([expect.objectContaining({ direction: 'local', count: 2 })]);
  });

  it('takes no file larger than the server said, or than it allows', async () => {
    const { createServer } = await import('node:http');
    const hash = (await import('node:crypto')).createHash('sha256').update('abc').digest('hex');
    const fake = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url!.startsWith('/sync/manifest')) res.end(JSON.stringify({ epoch: 'e', generation: 1, files: [{ path: 'Lie.md', size: 3, mtimeMs: 1, hash }, { path: 'Big.md', size: 900 * 1024 * 1024, mtimeMs: 1, hash }] }));
      else if (req.url!.startsWith('/sync/file')) res.end('x'.repeat(100_000));
      else res.end('{}');
    });
    fake.listen(0, '127.0.0.1');
    await new Promise((res) => fake.once('listening', res));
    try {
      const r = replica('Robin laptop', here, { remote: `http://127.0.0.1:${(fake.address() as AddressInfo).port}` });
      await r.syncNow();
      expect(existsSync(join(here, 'Lie.md'))).toBe(false);
      expect(existsSync(join(here, 'Big.md'))).toBe(false);
      expect(r.status().skipped.map((s) => s.path).sort()).toEqual(['Big.md', 'Lie.md']);
      expect(readdirSync(here)).toEqual([]);
    } finally {
      await new Promise((res) => fake.close(res));
    }
  });

  it('takes only small .json files from the canvas layout folder, and sends only those', async () => {
    const { createServer } = await import('node:http');
    const { createHash } = await import('node:crypto');
    const h = (t: string) => createHash('sha256').update(t).digest('hex');
    const fake = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url!.startsWith('/sync/manifest')) {
        res.end(JSON.stringify({ epoch: 'e', generation: 1, files: [
          { path: '.layout/board.json', size: 2, mtimeMs: 1, hash: h('{}') },
          { path: '.layout/run.js', size: 1, mtimeMs: 1, hash: h('x') },
          { path: '.layout/huge.json', size: 3 * 1024 * 1024, mtimeMs: 1, hash: h('x') },
        ] }));
      } else if (req.url!.startsWith('/sync/file')) {
        res.setHeader('Content-Type', 'application/octet-stream');
        res.end(req.url!.includes('board') ? '{}' : 'x');
      } else res.end('{}');
    });
    fake.listen(0, '127.0.0.1');
    await new Promise((res) => fake.once('listening', res));
    try {
      await replica('Robin laptop', here, { remote: `http://127.0.0.1:${(fake.address() as AddressInfo).port}` }).syncNow();
      expect(readdirSync(join(here, '.layout'))).toEqual(['board.json']);
    } finally {
      await new Promise((res) => fake.close(res));
    }
    // This side's own: only the .json goes.
    mkdirSync(join(base, 'other', '.layout'), { recursive: true });
    writeFileSync(join(base, 'other', '.layout', 'mine.json'), '{}');
    writeFileSync(join(base, 'other', '.layout', 'mine.txt'), 'x');
    await replica('Kit desktop', join(base, 'other')).syncNow();
    expect(readdirSync(join(hubRoot, '.layout'))).toEqual(['mine.json']);
  });

  it('takes no plugin files from a server that has them', async () => {
    mkdirSync(join(hubRoot, '.obsidian', 'plugins', 'p'), { recursive: true });
    writeFileSync(join(hubRoot, '.obsidian', 'plugins', 'p', 'main.js'), 'run me');
    writeFileSync(join(hubRoot, '.obsidian', 'app.json'), '{}');
    mkdirSync(join(hubRoot, 'sub', '.obsidian', 'plugins', 'e'), { recursive: true });
    mkdirSync(join(hubRoot, 'sub', '.vscode'), { recursive: true });
    writeFileSync(join(hubRoot, 'sub', '.obsidian', 'plugins', 'e', 'main.js'), 'run me');
    writeFileSync(join(hubRoot, 'sub', '.vscode', 'tasks.json'), '{}');
    writeFileSync(join(hubRoot, 'sub', 'Note.md'), 'note');
    const config = normalizeConfig({ notesRoot: hubRoot, history: false, sync: { allowPluginFiles: true } }, base);
    const permissive = createApp(config, '1.2.3', { notebooks: new Notebooks(config, { stateDir: join(base, 'hub-state-2'), log: () => undefined }) });
    const s2 = permissive.listen(0, '127.0.0.1');
    await new Promise((res) => s2.once('listening', res));
    try {
      await replica('Robin laptop', here, { remote: `http://127.0.0.1:${(s2.address() as AddressInfo).port}/api` }).syncNow();
      expect(existsSync(join(here, '.obsidian', 'app.json'))).toBe(true);
      expect(existsSync(join(here, '.obsidian', 'plugins'))).toBe(false);
      expect(existsSync(join(here, 'sub', '.obsidian', 'plugins'))).toBe(false);
      expect(existsSync(join(here, 'sub', '.vscode'))).toBe(false);
      expect(readFileSync(join(here, 'sub', 'Note.md'), 'utf8')).toBe('note');
    } finally {
      await new Promise((res) => s2.close(res));
    }
  });
});

describe('the sync client’s settings', () => {
  const ok = { server: 'http://100.64.0.10:8870', device: 'Robin laptop', folders: [{ notebook: 'garden-journal', path: join(tmpdir(), 'Garden Journal') }] };

  it('reads a good file', () => {
    const c = parseClientConfig(ok, tmpdir());
    expect(c).toMatchObject({ server: 'http://100.64.0.10:8870', device: 'Robin laptop', intervalSeconds: 10, stateDir: join(tmpdir(), 'sync-state') });
    expect(pairingStateDir(c.stateDir, c.folders[0]!)).toMatch(/garden-journal-[0-9a-f]{10}$/);
  });

  it('refuses what it can’t use', () => {
    const bad: unknown[] = [
      { ...ok, server: 'ftp://100.64.0.10' },
      { ...ok, server: 'http://100.64.0.10:8870/api' },
      { ...ok, server: 'http://user:pw@100.64.0.10' },
      { ...ok, folders: [] },
      { ...ok, folders: [{ notebook: '../x', path: ok.folders[0]!.path }] },
      { ...ok, folders: [{ notebook: 'x', path: 'relative' }] },
      { ...ok, folders: [ok.folders[0], { notebook: 'y', path: join(ok.folders[0]!.path, 'inner') }] },
      { ...ok, device: 'bad\nname' },
      { ...ok, intervalSeconds: 0 },
      { ...ok, stateDir: join(ok.folders[0]!.path, 'state') },
    ];
    for (const raw of bad) expect(() => parseClientConfig(raw, tmpdir()), JSON.stringify(raw)).toThrow(ClientConfigError);
  });

  it('takes only plain http(s) server addresses', () => {
    expect(checkServerUrl('https://notes.example.ts.net/')).toBe('https://notes.example.ts.net');
    expect(() => checkServerUrl('javascript:alert(1)')).toThrow();
    expect(() => checkServerUrl('http://100.64.0.10:8870?x=1')).toThrow();
  });
});
