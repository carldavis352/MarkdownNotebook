import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { CONTENT_SECURITY_POLICY, hostAllowed, hostName, needsSameOrigin } from '../src/platform/guard.js';
import { normalizeConfig } from '../src/config.js';

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'notebook-api-'));
});

const app = (raw: Record<string, unknown> = {}) => createApp(normalizeConfig(raw, folder), '1.2.3');

describe('GET /api/health', () => {
  it('says the version, and that a notes folder is ready', async () => {
    mkdirSync(join(folder, 'Garden Journal'));
    const res = await request(app({ notesRoot: 'Garden Journal' })).get('/api/health').expect(200);
    expect(res.body).toEqual({ ok: true, app: 'markdown-notebook', version: '1.2.3', configured: true, notes: 'ready', notebook: 'Garden Journal', drive: 'off', history: { state: 'off', message: null, warning: null } });
  });

  it('says when no notes folder is set, or it is missing, and never shows the whole path', async () => {
    let res = await request(app()).get('/api/health').expect(200);
    expect(res.body).toMatchObject({ configured: false, notes: 'not-set', notebook: null });
    res = await request(app({ notesRoot: 'Elsewhere' })).get('/api/health').expect(200);
    expect(res.body).toMatchObject({ configured: false, notes: 'missing', notebook: 'Elsewhere' });
    expect(JSON.stringify(res.body)).not.toContain(folder);
  });

  it('notices a notes folder that appears later', async () => {
    const server = app({ notesRoot: 'Later' });
    expect((await request(server).get('/api/health')).body.configured).toBe(false);
    mkdirSync(join(folder, 'Later'));
    expect((await request(server).get('/api/health')).body.configured).toBe(true);
  });
});

describe('where requests may come from', () => {
  it('refuses unknown host names, such as a rebound domain', async () => {
    const res = await request(app()).get('/api/health').set('Host', 'attacker.example.com').expect(403);
    expect(res.body.code).toBe('HOST');
    await request(app({ allowedHosts: ['notes.example.com'] })).get('/api/health').set('Host', 'notes.example.com:8870').expect(200);
    await request(app()).get('/api/health').set('Host', 'localhost:8870').expect(200);
  });

  it('refuses other websites, and allows its own pages and programs', async () => {
    const server = app();
    let res = await request(server).get('/api/health').set('Host', '127.0.0.1:8870').set('Origin', 'https://example.com').expect(403);
    expect(res.body.code).toBe('ORIGIN');
    res = await request(server).get('/api/health').set('Host', '127.0.0.1:8870').set('Sec-Fetch-Site', 'cross-site').expect(403);
    await request(server).get('/api/health').set('Host', '127.0.0.1:8870').set('Origin', 'http://127.0.0.1:9999').expect(403);
    await request(server).get('/api/health').set('Host', '127.0.0.1:8870').set('Origin', 'null').expect(403);
    await request(server).get('/api/health').set('Host', '127.0.0.1:8870').set('Origin', 'http://127.0.0.1:8870').set('Sec-Fetch-Site', 'same-origin').expect(200);
    await request(server).get('/api/health').set('Host', '127.0.0.1:8870').expect(200);
  });

  it('refuses other websites on the API whatever the case of its path', async () => {
    mkdirSync(join(folder, 'Garden Journal'));
    const server = app({ notesRoot: 'Garden Journal' });
    const foreign = { Host: '127.0.0.1:8870', Origin: 'https://example.com' };
    for (const path of ['/API/folders', '/Api/folders', '/api/FOLDERS', '/aPi/notes']) {
      const res = await request(server).post(path).set(foreign).send({ path: 'Planted' }).expect(403);
      expect(res.body.code).toBe('ORIGIN');
      await request(server).post(path).set('Host', '127.0.0.1:8870').set('Sec-Fetch-Site', 'cross-site').send({ path: 'Planted' }).expect(403);
    }
    for (const path of ['/API/tree', '/Api/health', '/api/']) {
      await request(server).get(path).set(foreign).expect(403);
    }
  });

  it('refuses changes from other websites on every path, not only the API', async () => {
    const server = app();
    for (const method of ['post', 'put', 'delete', 'patch'] as const) {
      const res = await request(server)[method]('/anything').set('Host', '127.0.0.1:8870').set('Origin', 'https://example.com').expect(403);
      expect(res.body.code).toBe('ORIGIN');
    }
    expect(needsSameOrigin({ method: 'GET', path: '/notes/Garden' })).toBe(false);
    expect(needsSameOrigin({ method: 'get', path: '/API' })).toBe(true);
    expect(needsSameOrigin({ method: 'OPTIONS', path: '/' })).toBe(false);
    expect(needsSameOrigin({ method: 'POST', path: '/' })).toBe(true);
  });

  it('matches API paths exactly, so another spelling is not the same route', async () => {
    mkdirSync(join(folder, 'Garden Journal'));
    const server = app({ notesRoot: 'Garden Journal' });
    await request(server).get('/api/tree').expect(200);
    expect((await request(server).get('/API/tree').expect(404)).body.code).toBeUndefined();
    expect((await request(server).get('/api/TREE').expect(404)).body.code).toBe('NOT_FOUND');
    expect((await request(server).get('/api/tree/').expect(404)).body.code).toBe('NOT_FOUND');
    await request(server).post('/API/folders').send({ path: 'Planted' }).expect(404);
  });

  it('sends a Content-Security-Policy that allows only the app itself', async () => {
    const res = await request(app()).get('/api/health').expect(200);
    expect(res.headers['content-security-policy']).toBe(CONTENT_SECURITY_POLICY);
    expect(CONTENT_SECURITY_POLICY).toContain("script-src 'self'");
    expect(CONTENT_SECURITY_POLICY).toContain("img-src 'self' data: blob:");
    expect(CONTENT_SECURITY_POLICY).toContain("frame-ancestors 'none'");
    expect(CONTENT_SECURITY_POLICY).toContain("object-src 'none'");
    // Frames: the app's own, and YouTube's privacy-enhanced player (made only when ▶ is clicked).
    expect(CONTENT_SECURITY_POLICY).toContain("frame-src 'self' https://www.youtube-nocookie.com;");
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/img-src[^;]*https:/);
  });

  it('reads host names', () => {
    expect(hostName('[::1]:8870')).toBe('::1');
    expect(hostName('LocalHost:1')).toBe('localhost');
    expect(hostAllowed('100.64.0.10:8870', [])).toBe(true);
    expect(hostAllowed(undefined, [])).toBe(false);
  });
});

describe('the web app', () => {
  it('is served, with index.html for its own routes, and unknown API calls are JSON 404s', async () => {
    const client = join(folder, 'client');
    mkdirSync(client);
    writeFileSync(join(client, 'index.html'), '<app-root></app-root>');
    writeFileSync(join(client, 'main.js'), 'console.log(1)');
    const server = app({ clientDir: client });
    expect((await request(server).get('/').expect(200)).text).toContain('<app-root>');
    expect((await request(server).get('/notes/Garden').expect(200)).text).toContain('<app-root>');
    expect((await request(server).get('/main.js').expect(200)).text).toContain('console.log');
    // A built file that isn't there is not found, not the page (a service worker would keep it as the script).
    await request(server).get('/main-OLDHASH1.js').expect(404);
    await request(server).get('/icons/missing.png').expect(404);
    expect((await request(server).get('/?note=Garden/Beans.md').expect(200)).text).toContain('<app-root>');
    // An older install's note links, even for a note whose name looks like a file's.
    for (const old of ['/n/Garden/Beans', '/n/Meetings/Plan%20v1.2', '/n/Garden/../../etc/passwd.txt']) {
      const page = await request(server).get(old).expect(200);
      expect(page.text).toContain('<app-root>');
      expect(page.headers['content-security-policy']).toBe(CONTENT_SECURITY_POLICY);
    }
    expect((await request(server).get('/api/nothing').expect(404)).body.code).toBe('NOT_FOUND');
    const page = await request(server).get('/').expect(200);
    expect(page.headers['content-security-policy']).toBe(CONTENT_SECURITY_POLICY);
  });

  it('is served from a folder whose path has dots in it, and still refuses dot files inside it', async () => {
    const client = join(folder, 'a.b', '.hidden', 'Markdown Notebook', 'client');
    mkdirSync(join(client, '.secret'), { recursive: true });
    writeFileSync(join(client, 'index.html'), '<app-root></app-root>');
    writeFileSync(join(client, '.env'), 'NOT-SERVED');
    writeFileSync(join(client, '.secret', 'x.txt'), 'NOT-SERVED');
    const server = app({ clientDir: client });
    for (const page of ['/', '/notes/Garden', '/n/Folder/Note', '/?note=Garden/Beans.md']) {
      const res = await request(server).get(page).expect(200);
      expect(res.text).toContain('<app-root>');
      expect(res.headers['content-security-policy']).toBe(CONTENT_SECURITY_POLICY);
    }
    for (const hidden of ['/.env', '/.secret/x.txt', '/.secret/']) {
      expect((await request(server).get(hidden)).text).not.toContain('NOT-SERVED');
    }
  });

  it('answers bad JSON with 400', async () => {
    await request(app()).post('/api/health').set('Content-Type', 'application/json').send('{ nope').expect(400);
  });
});
