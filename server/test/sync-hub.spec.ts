import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import { Notebooks } from '../src/notebooks/runtime.js';
import { checkSyncPath, syncNameProblem } from '../src/notes/paths.js';
import { HashCache, isSyncExcluded, layoutTooLarge, scanTree, unwritableHere } from '../src/remote/manifest.js';
import { Exclusions } from '../src/drive/local.js';
import { SyncHub } from '../src/remote/hub.js';
import { RateLimit } from '../src/remote/rate.js';
import { fileKind, isStoredOnHub } from '../src/remote/storage.js';

const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

let base: string;
let root: string;
let state: string;
let server: ReturnType<typeof createApp>;

const DEVICE = { 'X-Sync-Device': 'Robin laptop', 'X-Sync-Protocol': '2' };

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sync-hub-')));
  root = join(base, 'Garden Journal');
  state = join(base, 'state');
  mkdirSync(join(root, 'Plans'), { recursive: true });
  mkdirSync(join(root, '.obsidian'));
  mkdirSync(state);
  writeFileSync(join(root, 'Plans', 'Spring planting.md'), '# Spring planting\n');
  writeFileSync(join(root, 'Welcome.md'), '# Welcome\n');
  writeFileSync(join(root, '.obsidian', 'app.json'), '{}');
  writeFileSync(join(root, '.obsidian', 'workspace.json'), '{"open":[]}');
  writeFileSync(join(root, 'Plans', 'shed.dwg'), 'drawing');
  server = app();
});

function app(raw: Record<string, unknown> = {}) {
  const config = normalizeConfig({ notesRoot: root, history: false, ...raw }, base);
  return createApp(config, '1.2.3', { notebooks: new Notebooks(config, { stateDir: state, home: base, log: () => undefined }) });
}

const put = (path: string, body: string | Buffer, baseHash: string | null, extra: Record<string, string> = {}) =>
  request(server)
    .put(`/api/sync/file?path=${encodeURIComponent(path)}`)
    .set(DEVICE)
    .set('Content-Type', 'application/octet-stream')
    .set('X-Base-Hash', baseHash ?? 'none')
    .set('X-Content-Hash', sha(body))
    .set(extra)
    .send(Buffer.from(body));

const del = (path: string, baseHash: string) => request(server).delete(`/api/sync/file?path=${encodeURIComponent(path)}`).set(DEVICE).set('X-Base-Hash', baseHash);

describe('the manifest', () => {
  it('lists every file with its hash, stored kinds in files and the rest in held', async () => {
    const res = await request(server).get('/api/sync/manifest').set(DEVICE).expect(200);
    const files = (res.body.files as { path: string; hash: string }[]).map((f) => f.path).sort();
    expect(files).toEqual(['.obsidian/app.json', 'Plans/Spring planting.md', 'Welcome.md']);
    expect(res.body.held.map((f: { path: string }) => f.path)).toEqual(['Plans/shed.dwg']);
    expect(res.body.files.find((f: { path: string }) => f.path === 'Welcome.md').hash).toBe(sha('# Welcome\n'));
    expect(res.body).toMatchObject({ notebook: 'default', generation: 0, policy: { textMaxBytes: 1048576 } });
    expect(JSON.stringify(res.body)).not.toContain(base);
  });

  it('answers the cheap poll, and counts each change once', async () => {
    const before = (await request(server).get('/api/sync/state').expect(200)).body;
    await put('New.md', 'new', null).expect(200);
    const after = (await request(server).get('/api/sync/state').expect(200)).body;
    expect(after).toEqual({ epoch: before.epoch, generation: before.generation + 1 });
    // A save in the app moves it too.
    await request(server).post('/api/notes').send({ path: 'From the app.md', content: 'hi' }).expect(201);
    expect((await request(server).get('/api/sync/state')).body.generation).toBeGreaterThan(after.generation);
  });

  it('serves the same paths for another notebook under its id', async () => {
    const other = join(base, 'Acme Co');
    mkdirSync(other);
    writeFileSync(join(other, 'Plans.md'), 'acme');
    server = app({ notebookRoots: [base] });
    const added = await request(server).post('/api/notebooks').send({ name: 'Acme Co', root: other });
    expect(added.body).toMatchObject({ notebook: { id: 'acme-co' } });
    const res = await request(server).get('/api/notebooks/acme-co/sync/manifest').set(DEVICE).expect(200);
    expect(res.body.files.map((f: { path: string }) => f.path)).toEqual(['Plans.md']);
  });
});

describe('reading and writing files', () => {
  it('sends a file with its hash and time', async () => {
    const res = await request(server).get('/api/sync/file?path=Welcome.md').set(DEVICE).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect((res.body as Buffer).toString()).toBe('# Welcome\n');
    expect(res.headers['x-content-hash']).toBe(sha('# Welcome\n'));
    expect(Number(res.headers['x-mtime'])).toBeGreaterThan(0);
  });

  it('writes a new file, and replaces one only when the version it names is the one here', async () => {
    await put('Plans/Beans.md', 'beans', null, { 'X-Mtime': '1700000000000' }).expect(200);
    expect(readFileSync(join(root, 'Plans', 'Beans.md'), 'utf8')).toBe('beans');
    // A second "new file" with the same name is stale.
    const stale = await put('Plans/Beans.md', 'other beans', null).expect(409);
    expect(stale.body).toMatchObject({ code: 'CONFLICT', current: sha('beans') });
    await put('Plans/Beans.md', 'beans and peas', sha('nope')).expect(409);
    await put('Plans/Beans.md', 'beans and peas', sha('beans')).expect(200);
    expect(readFileSync(join(root, 'Plans', 'Beans.md'), 'utf8')).toBe('beans and peas');
    const status = (await request(server).get('/api/sync/status').expect(200)).body;
    expect(status.hub.devices).toEqual([expect.objectContaining({ device: 'Robin laptop', lastChange: expect.any(String), lastSeen: expect.any(String) })]);
  });

  it('lets exactly one of two writes naming the same version win', async () => {
    const welcome = sha('# Welcome\n');
    const results = await Promise.all([put('Welcome.md', 'from one', welcome), put('Welcome.md', 'from two', welcome), put('Welcome.md', 'from three', welcome)]);
    const codes = results.map((r) => r.status).sort();
    expect(codes).toEqual([200, 409, 409]);
    const winner = results.find((r) => r.status === 200)!;
    expect(sha(readFileSync(join(root, 'Welcome.md')))).toBe(winner.body.hash);
  });

  it('refuses a write that raced an edit in the app', async () => {
    const welcome = sha('# Welcome\n');
    writeFileSync(join(root, 'Welcome.md'), '# Welcome, edited in the app\n');
    await put('Welcome.md', 'from the laptop', welcome).expect(409);
    expect(readFileSync(join(root, 'Welcome.md'), 'utf8')).toBe('# Welcome, edited in the app\n');
  });

  it('deletes only the version named, and says when it was already gone', async () => {
    await del('Welcome.md', sha('something else')).expect(409);
    expect(existsSync(join(root, 'Welcome.md'))).toBe(true);
    expect((await del('Welcome.md', sha('# Welcome\n')).expect(200)).body).toMatchObject({ deleted: true });
    expect(existsSync(join(root, 'Welcome.md'))).toBe(false);
    expect((await del('Welcome.md', sha('# Welcome\n')).expect(200)).body).toMatchObject({ deleted: false });
  });

  it('removes a folder its last file left empty', async () => {
    await del('Plans/Spring planting.md', sha('# Spring planting\n')).expect(200);
    await del('Plans/shed.dwg', sha('drawing')).expect(200);
    expect(existsSync(join(root, 'Plans'))).toBe(false);
  });

  it('keeps nothing of a file that arrived damaged, too large, or sent the wrong way', async () => {
    await request(server)
      .put('/api/sync/file?path=Bad.md')
      .set(DEVICE)
      .set('Content-Type', 'application/octet-stream')
      .set('X-Base-Hash', 'none')
      .set('X-Content-Hash', sha('what was meant'))
      .send(Buffer.from('what arrived'))
      .expect(400);
    await request(server).put('/api/sync/file?path=Bad.md').set(DEVICE).set('Content-Type', 'text/plain').set('X-Base-Hash', 'none').set('X-Content-Hash', sha('x')).send('x').expect(415);
    server = app({ sync: { maxFileMB: 0.001 } });
    await put('Big.md', 'x'.repeat(2000), null).expect(413);
    expect(readdirSync(root).filter((n) => n.startsWith('.') && n !== '.obsidian')).toEqual([]);
    expect(existsSync(join(root, 'Bad.md')) || existsSync(join(root, 'Big.md'))).toBe(false);
  });

  it('takes no copy of a kind of file it only lists', async () => {
    await put('Model.stl', 'solid', null).expect(403);
    expect(existsSync(join(root, 'Model.stl'))).toBe(false);
  });

  it('syncs tool folders but never Obsidian’s open panes, .git, or the person’s exclusions', async () => {
    await put('.obsidian/hotkeys.json', '{}', null).expect(200);
    await put('.obsidian/workspace.json', '{}', sha('{"open":[]}')).expect(403);
    await put('.git/config', '[core]', null).expect(403);
    server = app({ sync: { exclude: ['Plans'] } });
    await request(server).get('/api/sync/file?path=Plans/Spring%20planting.md').set(DEVICE).expect(403);
    const res = await request(server).get('/api/sync/manifest').set(DEVICE).expect(200);
    expect(res.body.files.map((f: { path: string }) => f.path)).not.toContain('Plans/Spring planting.md');
  });
});

describe('paths that could lead elsewhere', () => {
  const tricks = ['../outside.md', '..%2Foutside.md', '/etc/passwd', 'C:/Windows/win.ini', 'Plans\\..\\..\\x.md', 'Plans/../../x.md', 'a/./b.md', 'con.md', 'Draft~1.md', 'x\u0000.md', '', 'Plans/', 'a//b.md'];
  for (const trick of tricks) {
    it(`refuses ${JSON.stringify(trick)}`, async () => {
      const path = trick === '..%2Foutside.md' ? trick : encodeURIComponent(trick);
      const read = await request(server).get(`/api/sync/file?path=${path}`).set(DEVICE);
      expect(read.status).toBe(400);
      const write = await request(server)
        .put(`/api/sync/file?path=${path}`)
        .set(DEVICE)
        .set('Content-Type', 'application/octet-stream')
        .set('X-Base-Hash', 'none')
        .set('X-Content-Hash', sha('x'))
        .send(Buffer.from('x'));
      expect(write.status).toBe(400);
    });
  }

  it('refuses a path given twice, or not as text', async () => {
    await request(server).get('/api/sync/file?path=Welcome.md&path=../x').set(DEVICE).expect(400);
  });

  it('never follows a link out of the notebook', async () => {
    const outside = join(base, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'secret.md'), 'secret');
    try {
      symlinkSync(outside, join(root, 'Linked'), 'junction');
    } catch {
      return; // no links on this system
    }
    await request(server).get('/api/sync/file?path=Linked/secret.md').set(DEVICE).expect(400);
    await put('Linked/new.md', 'x', null).expect(400);
    expect(existsSync(join(outside, 'new.md'))).toBe(false);
    const manifest = await request(server).get('/api/sync/manifest').set(DEVICE).expect(200);
    expect(JSON.stringify(manifest.body)).not.toContain('secret');
  });
});

describe('what could harm other computers or the server', () => {
  it('never syncs files other programs run, unless the settings allow it', async () => {
    for (const path of ['.obsidian/plugins/evil/main.js', '.obsidian/snippets/x.css', '.obsidian/community-plugins.json', '.vscode/tasks.json']) {
      await put(path, 'run me', null).expect(403);
      expect(isSyncExcluded(path)).toBe(true);
      expect(isSyncExcluded(path, { allowPluginFiles: true })).toBe(false);
    }
    mkdirSync(join(root, '.obsidian', 'plugins', 'p'), { recursive: true });
    writeFileSync(join(root, '.obsidian', 'plugins', 'p', 'main.js'), 'x');
    const manifest = (await request(server).get('/api/sync/manifest').set(DEVICE).expect(200)).body;
    expect(JSON.stringify(manifest)).not.toContain('plugins');
    await request(server).get('/api/sync/file?path=.obsidian/plugins/p/main.js').set(DEVICE).expect(403);
    server = app({ sync: { allowPluginFiles: true } });
    await put('.obsidian/plugins/p/data.json', '{}', null).expect(200);
    // Google Drive sync leaves every dot folder out.
    expect(new Exclusions([], root).excluded('.obsidian/plugins/p/main.js')).toBe(true);
    expect(new Exclusions([], root).excluded('Work/.obsidian/plugins/p/main.js')).toBe(true);
  });

  it('finds plugin files at any depth and in any letter case', async () => {
    for (const path of ['Work/.obsidian/plugins/x/main.js', 'a/b/.OBSIDIAN/Snippets/s.css', 'Work/.obsidian/community-plugins.json', 'sub/.vscode/tasks.json', 'sub/.VSCode/settings.json']) {
      expect(isSyncExcluded(path), path).toBe(true);
      await put(path, 'run me', null).expect(403);
    }
    for (const path of ['Work/.obsidian/app.json', 'Notes/plugins/list.md', 'Work/.obsidian/themes/t.css']) expect(isSyncExcluded(path), path).toBe(false);
    mkdirSync(join(root, 'Work', '.obsidian', 'plugins', 'e'), { recursive: true });
    writeFileSync(join(root, 'Work', '.obsidian', 'plugins', 'e', 'main.js'), 'x');
    const manifest = (await request(server).get('/api/sync/manifest').set(DEVICE).expect(200)).body;
    expect(JSON.stringify(manifest)).not.toContain('plugins');
  });

  it('keeps the canvas layout folder to small .json files, both ways', async () => {
    await put('.layout/board.json', '{}', null).expect(200);
    await put('.layout/boards/garden.json', '{}', null).expect(200);
    await put('.layout/run.js', 'x', null).expect(403);
    await put('.layout/.hidden/a.json', '{}', null).expect(403);
    // Refused from its length, before the body is read (the connection may close on the sender).
    const big = await put('.layout/big.json', 'x'.repeat(2 * 1024 * 1024 + 1), null).catch((err: Error) => err);
    if (!(big instanceof Error)) expect(big.status).toBe(413);
    expect(layoutTooLarge('.layout/big.json', 2 * 1024 * 1024 + 1)).toBe(true);
    expect(layoutTooLarge('Big.json', 3 * 1024 * 1024)).toBe(false);
    expect(existsSync(join(root, '.layout', 'big.json'))).toBe(false);
    writeFileSync(join(root, '.layout', 'huge.json'), 'x'.repeat(2 * 1024 * 1024 + 1));
    writeFileSync(join(root, '.layout', 'notes.txt'), 'x');
    const manifest = (await request(server).get('/api/sync/manifest').set(DEVICE).expect(200)).body;
    const paths = [...manifest.files, ...manifest.held].map((f: { path: string }) => f.path);
    expect(paths.filter((p: string) => p.startsWith('.layout')).sort()).toEqual(['.layout/board.json', '.layout/boards/garden.json']);
  });

  it('leaves out the notebook’s own syncExclude patterns, as Google Drive sync does', async () => {
    server = app({ syncExclude: ['Plans/*.dwg', 'Secret'] });
    await put('Secret/a.md', 'x', null).expect(403);
    await put('Plans/b.dwg', 'x', null).expect(403);
    await put('Plans/c.md', 'x', null).expect(200);
    const manifest = (await request(server).get('/api/sync/manifest').set(DEVICE).expect(200)).body;
    expect([...manifest.files, ...manifest.held].map((f: { path: string }) => f.path)).not.toContain('Plans/shed.dwg');
    expect(isSyncExcluded('a/b.md', { patterns: ['**/b.md'] })).toBe(true);
  });

  it('refuses a file that would take the notebook past its quota (507)', async () => {
    server = app({ sync: { maxNotebookMB: 0.0001 } });
    await put('Big.md', 'x'.repeat(200), null).expect(507);
    expect(existsSync(join(root, 'Big.md'))).toBe(false);
    server = app({ sync: { minFreeMB: 1e12 } });
    await put('Small.md', 'x', null).expect(507);
  });

  it('lets no one address push out other devices’ listings by naming itself many times', async () => {
    const entry = (i: number) => ({ path: `Big/file-${i}.zip`, size: 1, mtimeMs: 1, hash: 'a'.repeat(64) });
    const hub = new SyncHub(root, null);
    await hub.setListing('Kit desktop', '', [entry(1)], 'device-address-2');
    for (const name of ['devA', 'devB', 'devC', 'devD', 'devE', 'devF']) {
      await hub.setListing(name, '', Array.from({ length: 20_000 }, (_, i) => entry(i)), 'device-address-1');
    }
    const devices = hub.listings().map((l) => l.device);
    expect(devices).toContain('Kit desktop');
    expect(devices.filter((d) => d.startsWith('dev'))).toEqual(['devE', 'devF']);
    // Many addresses: the listings updated longest ago make room, never refusing the newest.
    const many = new SyncHub(root, null);
    for (let n = 0; n < 8; n++) await many.setListing(`Laptop ${n}`, '', Array.from({ length: 20_000 }, (_, i) => entry(i)), `addr-${n}`);
    expect(many.listings().reduce((s, l) => s + l.files.length, 0)).toBeLessThanOrEqual(100_000);
    expect(many.listings().map((l) => l.device)).toContain('Laptop 7');
  });

  it('checks the device name before writing anything', async () => {
    await put('Named.md', 'x', null, { 'X-Sync-Device': 'bad/name' }).expect(400);
    expect(existsSync(join(root, 'Named.md'))).toBe(false);
  });

  it('caps a listing, and checks it by name only', async () => {
    const entry = (i: number) => ({ path: `Big/file-${i}.zip`, size: 1, mtimeMs: 1, hash: 'a'.repeat(64) });
    const send = (device: string, files: unknown[]) =>
      request(server).put('/api/sync/listing').set({ ...DEVICE, 'X-Sync-Device': device }).set('Content-Type', 'application/octet-stream').send(Buffer.from(JSON.stringify({ root: '', files })));
    await send('Robin laptop', Array.from({ length: 20_001 }, (_, i) => entry(i))).expect(413);
    const started = Date.now();
    await send('Robin laptop', Array.from({ length: 20_000 }, (_, i) => entry(i))).expect(200);
    expect(Date.now() - started).toBeLessThan(5000);
    await send('Kit desktop', [entry(1)]).expect(200);
    expect((await request(server).get('/api/sync/listing').expect(200)).body).toHaveLength(2);
  });
});

describe('devices', () => {
  it('refuses an old protocol and a name that is not a device name', async () => {
    await request(server).get('/api/sync/manifest').set('X-Sync-Device', 'Old laptop').expect(426);
    await request(server).get('/api/sync/state').set('X-Sync-Device', 'bad\tname').set('X-Sync-Protocol', '2').expect(400);
    await request(server).get('/api/sync/state').set('X-Sync-Device', 'x'.repeat(65)).set('X-Sync-Protocol', '2').expect(400);
  });

  it('records what a device keeps that the app only lists, and moves nothing for it', async () => {
    const files = [
      { path: 'Plans/shed.dwg', size: 7, mtimeMs: 1, hash: sha('drawing') },
      { path: 'Plans/house.step', size: 10, mtimeMs: 1, hash: sha('house') },
      { path: 'Welcome.md', size: 10, mtimeMs: 1, hash: sha('x') }, // a note: stored, so not listed
      { path: '../escape.zip', size: 10, mtimeMs: 1, hash: sha('x') },
    ];
    const res = await request(server)
      .put('/api/sync/listing')
      .set(DEVICE)
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from(JSON.stringify({ root: 'C:\\Users\\you\\Notes', files })))
      .expect(200);
    expect(res.body).toEqual({ device: 'Robin laptop', listed: 2 });
    expect(readFileSync(join(root, 'Plans', 'shed.dwg'), 'utf8')).toBe('drawing');
    const listing = (await request(server).get('/api/sync/listing').expect(200)).body;
    expect(listing).toEqual([expect.objectContaining({ device: 'Robin laptop', root: 'C:\\Users\\you\\Notes' })]);
    expect(listing[0].files.map((f: { path: string }) => f.path)).toEqual(['Plans/shed.dwg', 'Plans/house.step']);
    // The notebook menu's size line says what only that device keeps.
    let usage = null;
    for (let i = 0; i < 20 && !usage?.elsewhere?.length; i++) {
      usage = (await request(server).get('/api/notebooks').expect(200)).body.notebooks[0].usage;
      if (!usage?.elsewhere?.length) await new Promise((r) => setTimeout(r, 100));
    }
    expect(usage.elsewhere).toEqual([{ device: 'Robin laptop', files: 2, bytes: 17 }]);
    // Kept in memory only: nothing a device sends is written to the server's disk.
    expect(existsSync(join(state, 'sync', 'listings'))).toBe(false);
  });

  it('refuses a listing without a device, or with bad entries', async () => {
    await request(server).put('/api/sync/listing').set('Content-Type', 'application/json').send({ files: [] }).expect(400);
    await request(server).put('/api/sync/listing').set(DEVICE).set('Content-Type', 'application/json').send({ files: [{ path: 'a.zip' }] }).expect(400);
  });

  it('is refused from another website like every change', async () => {
    await request(server)
      .put('/api/sync/file?path=Web.md')
      .set('Origin', 'https://example.com')
      .set('Content-Type', 'application/octet-stream')
      .set('X-Base-Hash', 'none')
      .set('X-Content-Hash', sha('x'))
      .send(Buffer.from('x'))
      .expect(403);
  });
});

describe('the rules', () => {
  it('limits how fast one address may call', () => {
    let now = 0;
    const rate = new RateLimit(3, 1, () => now);
    expect([rate.take('a'), rate.take('a'), rate.take('a')]).toEqual([0, 0, 0]);
    expect(rate.take('a')).toBeGreaterThan(0);
    expect(rate.take('b')).toBe(0);
    now = 1000;
    expect(rate.take('a')).toBe(0);
  });

  it('allows dot names in sync paths, and nothing else the notes refuse', () => {
    expect(checkSyncPath('.obsidian/plugins/x/main.js')).toHaveLength(4);
    expect(syncNameProblem('.obsidian')).toBeNull();
    expect(syncNameProblem('..')).not.toBeNull();
    expect(syncNameProblem('.')).not.toBeNull();
    expect(syncNameProblem('.con')).toBeNull();
    expect(syncNameProblem('con.md')).not.toBeNull();
    expect(() => checkSyncPath('a/../b')).toThrow();
  });

  it('decides what the hub stores from the name and size alone', () => {
    expect(fileKind('Plans/a.MD')).toBe('note');
    expect(fileKind('.gitignore')).toBe('text');
    expect(isStoredOnHub('big.csv', 2 * 1024 * 1024)).toBe(false);
    expect(isStoredOnHub('film.mp4', 4 * 1024 ** 3)).toBe(true);
    expect(isStoredOnHub('model.stl', 10)).toBe(false);
  });

  it('leaves out what is never notebook content', () => {
    for (const p of ['.git/HEAD', 'a/.git/x', 'Thumbs.db', 'a/desktop.ini', '~$Plan.docx', '.obsidian/workspace.json', '.obsidian/workspace-mobile.json', 'a/.x.md.sync~1.0', 'a/.b.md.mn-tmp-1-2']) {
      expect(isSyncExcluded(p), p).toBe(true);
    }
    for (const p of ['.obsidian/app.json', 'Notes/workspace.json', 'a.md']) expect(isSyncExcluded(p), p).toBe(false);
    expect(isSyncExcluded('Private/a.md', ['/Private/'])).toBe(true);
  });

  it('knows which names Windows cannot hold', () => {
    expect(unwritableHere('Q&A: why?.md', 'win32')).not.toBeNull();
    expect(unwritableHere('Q&A: why?.md', 'linux')).toBeNull();
    expect(unwritableHere('aux.md', 'win32')).not.toBeNull();
  });

  it('hashes a file again only when its size or time moved', async () => {
    const cache = new HashCache(join(state, 'hashes.json'));
    const first = await scanTree(root, cache);
    cache.save();
    const again = await scanTree(root, new HashCache(join(state, 'hashes.json')));
    expect([...again.values()].map((f) => f.hash)).toEqual([...first.values()].map((f) => f.hash));
    expect(first.has('.obsidian/workspace.json')).toBe(false);
  });
});
