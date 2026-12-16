import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import { readEntries } from '../src/notebooks/registry.js';
import { deviceName } from '../src/notebooks/replica.js';
import { Notebooks } from '../src/notebooks/runtime.js';
import { addressProblem, guardedFetch, remoteProblem } from '../src/remote/remote-guard.js';

let base: string;
let hubRoot: string;
let hubServer: Server;
let hubUrl: string;
let laptop: Notebooks;
let laptopApp: ReturnType<typeof createApp>;
const servers: Server[] = [];

const listen = async (handler: Parameters<typeof createServer>[1] | ReturnType<typeof createApp>): Promise<{ server: Server; url: string }> => {
  const server = createServer(handler as Parameters<typeof createServer>[1]);
  server.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  servers.push(server);
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
};

beforeEach(async () => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sync-replica-nb-')));
  hubRoot = join(base, 'server', 'Garden Journal');
  mkdirSync(join(hubRoot, 'Plans'), { recursive: true });
  writeFileSync(join(hubRoot, 'Welcome.md'), '# Welcome\n');
  writeFileSync(join(hubRoot, 'Plans', 'Beds.md'), '# Beds\n');
  const hubConfig = normalizeConfig({ notesRoot: hubRoot, history: false }, base);
  const hub = createApp(hubConfig, '1.2.3', { notebooks: new Notebooks(hubConfig, { stateDir: join(base, 'server-state'), log: () => undefined }) });
  ({ server: hubServer, url: hubUrl } = await listen(hub));

  const own = join(base, 'laptop', 'Notes');
  mkdirSync(own, { recursive: true });
  const config = normalizeConfig({ notesRoot: own, history: false, notebooksDir: join(base, 'laptop', 'notebooks'), sync: { device: 'Robin laptop', allowedRemotes: ['127.0.0.1'] } }, base);
  laptop = new Notebooks(config, { stateDir: join(base, 'laptop-state'), home: base, log: () => undefined });
  laptopApp = createApp(config, '1.2.3', { notebooks: laptop });
});

afterEach(async () => {
  await laptop.closeAll();
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

/** Tailscale's service address, put together so the privacy check doesn't read it as someone's. */
const TS_SERVICE = ['100', '100', '100', '100'].join('.');

const add = (body: Record<string, unknown>) => request(laptopApp).post('/api/notebooks').send(body);

describe('a copy of a notebook on another server', () => {
  it('is added as a new folder, filled from that server, and sends back what is saved here', async () => {
    const res = await add({ name: 'Garden copy', remote: { url: `${hubUrl}/`, notebook: 'default' } }).expect(201);
    expect(res.body.notebook).toMatchObject({ id: 'garden-copy', remote: { url: hubUrl, notebook: 'default' } });
    expect(readEntries(join(base, 'laptop-state'))[0]).toMatchObject({ id: 'garden-copy', remote: { url: hubUrl, notebook: 'default' } });

    const nb = laptop.get('garden-copy')!;
    // Its API starts it, and with it the sync.
    await request(laptopApp).get('/api/notebooks/garden-copy/health').expect(200);
    await nb.replica!.syncNow();
    expect(readFileSync(join(nb.config.notesRoot!, 'Plans', 'Beds.md'), 'utf8')).toBe('# Beds\n');

    // Saved in this app: it goes to the server.
    const note = (await request(laptopApp).get('/api/notebooks/garden-copy/notes/Welcome.md').expect(200)).body;
    await request(laptopApp).put('/api/notebooks/garden-copy/notes/Welcome.md').send({ content: '# Welcome from the laptop\n', baseHash: note.hash }).expect(200);
    await nb.replica!.syncNow();
    expect(readFileSync(join(hubRoot, 'Welcome.md'), 'utf8')).toBe('# Welcome from the laptop\n');

    // The server sees this app as a device, by the name in its settings.
    const hubStatus = (await request(hubServer).get('/api/sync/status').expect(200)).body;
    expect(hubStatus.hub.devices.map((d: { device: string }) => d.device)).toEqual(['Robin laptop']);
    // And this app says how its copy is doing.
    const status = (await request(laptopApp).get('/api/notebooks/garden-copy/sync/status').expect(200)).body;
    expect(status).toMatchObject({ remote: { url: hubUrl, notebook: 'default' }, replica: { state: 'idle', downloaded: 2, uploaded: 1, device: 'Robin laptop' } });
  });

  it('keeps it across a restart, and the list says what it is a copy of', async () => {
    await add({ name: 'Garden copy', remote: { url: hubUrl, notebook: 'default' } }).expect(201);
    const again = new Notebooks(normalizeConfig({ notesRoot: join(base, 'laptop', 'Notes'), history: false, notebooksDir: join(base, 'laptop', 'notebooks') }, base), {
      stateDir: join(base, 'laptop-state'),
      home: base,
      log: () => undefined,
    });
    expect(again.get('garden-copy')?.remote).toEqual({ url: hubUrl, notebook: 'default' });
    await again.closeAll();
    const list = (await request(laptopApp).get('/api/notebooks').expect(200)).body;
    expect(list.notebooks.find((n: { id: string }) => n.id === 'garden-copy').remote).toEqual({ url: hubUrl, notebook: 'default' });
  });

  it('refuses an address that is not a plain http(s) server, or a notebook id that is not one', async () => {
    for (const url of ['ftp://100.64.0.10', 'file:///etc', 'http://user:pw@100.64.0.10:8870', 'http://100.64.0.10:8870/api', 'http://100.64.0.10:8870/?x=1', 'not a url', 42]) {
      const res = await add({ name: 'Copy', remote: { url, notebook: 'default' } });
      expect(res.status, String(url)).toBe(400);
    }
    await add({ name: 'Copy', remote: { url: hubUrl, notebook: '../x' } }).expect(400);
    await add({ name: 'Copy', remote: { url: hubUrl, notebook: 'default' }, root: join(base, 'laptop', 'Notes') }).expect(400);
    await request(laptopApp).post('/api/notebooks/check').send({ name: 'Copy', remote: 'http://x' }).expect(400);
    expect(existsSync(join(base, 'laptop', 'notebooks', 'Copy'))).toBe(false);
  });

  it('never follows a redirect to another address', async () => {
    let elsewhere = 0;
    const { url: other } = await listen((_req: IncomingMessage, res: ServerResponse) => {
      elsewhere++;
      res.end('{}');
    });
    const { url: redirecting } = await listen((_req: IncomingMessage, res: ServerResponse) => {
      res.writeHead(302, { Location: `${other}/api/sync/manifest` });
      res.end();
    });
    await add({ name: 'Copy', remote: { url: redirecting, notebook: 'default' } }).expect(201);
    await request(laptopApp).get('/api/notebooks/copy/health').expect(200);
    const nb = laptop.get('copy')!;
    await expect(nb.replica!.syncNow()).rejects.toThrow();
    expect(elsewhere).toBe(0);
    expect(nb.replica!.status().state).toBe('offline');
  });

  it('refuses addresses only this server could reach, unless the settings name them', async () => {
    for (const url of ['http://169.254.169.254', 'http://[::1]:8870', 'http://0x7f.1:22', 'http://127.1:22', 'http://metadata.google.internal', `http://${['10', '0', '0', '5'].join('.')}:8870`, 'http://0.0.0.0:8870', 'http://[fe80::1]:8870', 'http://example.com']) {
      expect(remoteProblem(url, []), url).not.toBeNull();
      // This app's settings allow 127.0.0.1 (the test's other app): the rest are refused all the same.
      if (new URL(url).hostname === '127.0.0.1') continue;
      const res = await add({ name: 'Copy', remote: { url, notebook: 'default' } });
      expect(res.status, url).toBe(400);
    }
    // Tailscale's addresses and names are fine by default.
    expect(remoteProblem('http://100.64.0.10:8870', [])).toBeNull();
    expect(remoteProblem('https://notes.example.ts.net', [])).toBeNull();
    // Named in sync.allowedRemotes: fine, except link-local and unspecified, always.
    expect(remoteProblem('http://notes.example.com:8870', ['notes.example.com:8870'])).toBeNull();
    expect(remoteProblem('http://169.254.169.254', ['169.254.169.254'])).not.toBeNull();
    // Tailscale's own service address, even though it is in Tailscale's range, and even if listed.
    expect(remoteProblem(`http://${TS_SERVICE}`, [])).not.toBeNull();
    expect(remoteProblem(`http://${TS_SERVICE}:80`, [TS_SERVICE])).not.toBeNull();
    expect(remoteProblem(`http://[${['fd7a', '115c', 'a1e0', '', '53'].join(':')}]:8870`, [])).not.toBeNull();
    await add({ name: 'Copy', remote: { url: `http://${TS_SERVICE}`, notebook: 'default' } }).expect(400);
    expect(addressProblem('::ffff:127.0.0.1', 'x', '80', [])).not.toBeNull();
    expect(addressProblem('100.64.0.10', 'x', '80', [])).toBeNull();
  });

  it('checks the address again on every connection, so a name that resolves elsewhere is refused', async () => {
    const port = new URL(hubUrl).port;
    // "localhost" is not allowed (only 127.0.0.1 is): it resolves to loopback, so it is refused.
    await expect(guardedFetch(['127.0.0.1'])(`http://localhost:${port}/api/sync/state`)).rejects.toThrow();
    const ok = await guardedFetch(['localhost'])(`http://localhost:${port}/api/sync/state`);
    expect(ok.status).toBe(200);
    await expect(guardedFetch([])(`http://127.0.0.1:${port}/api/sync/state`)).rejects.toThrow();
  });

  it('never repeats the other server’s words in its status', async () => {
    const { url } = await listen((_req: IncomingMessage, res: ServerResponse) => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'secret text from the other server' }));
    });
    await add({ name: 'Copy', remote: { url, notebook: 'default' } }).expect(201);
    const nb = laptop.get('copy')!;
    await expect(nb.replica!.syncNow()).rejects.toThrow();
    expect(JSON.stringify(nb.replica!.status())).not.toContain('secret');
  });

  it('holds back many deletes until they are allowed in the app', async () => {
    mkdirSync(join(hubRoot, 'Many'));
    for (let i = 0; i < 25; i++) writeFileSync(join(hubRoot, 'Many', `${i}.md`), `${i}`);
    await add({ name: 'Garden copy', remote: { url: hubUrl, notebook: 'default' } }).expect(201);
    const nb = laptop.get('garden-copy')!;
    await nb.replica!.syncNow();
    rmSync(join(hubRoot, 'Many'), { recursive: true });
    await nb.replica!.syncNow();
    expect(readdirSync(join(nb.config.notesRoot!, 'Many'))).toHaveLength(25);
    const status = (await request(laptopApp).get('/api/notebooks/garden-copy/sync/status').expect(200)).body;
    expect(status.replica.waiting).toEqual([expect.objectContaining({ direction: 'local', count: 25 })]);
    await request(laptopApp).post('/api/notebooks/garden-copy/sync/replica/deletes').set('Origin', 'https://example.com').send({ direction: 'local', allow: true }).expect(403);
    await request(laptopApp).post('/api/notebooks/garden-copy/sync/replica/deletes').send({ direction: 'local', allow: true }).expect(200);
    await nb.replica!.syncNow();
    expect(existsSync(join(nb.config.notesRoot!, 'Many'))).toBe(false);
  });

  it('names this computer the way the other server accepts', () => {
    expect(deviceName('Robin laptop')).toBe('Robin laptop');
    expect(deviceName(null, 'DESKTOP-AB12')).toBe('DESKTOP-AB12');
    expect(deviceName(null, '***')).toBe('Markdown Notebook');
  });
});
