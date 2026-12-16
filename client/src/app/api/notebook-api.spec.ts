import { describe, expect, it } from 'vitest';
import { ApiError, encodePath, NotebookApi } from './notebook-api';

describe('the notebook API client', () => {
  it('encodes each part of a path', () => {
    expect(encodePath('Garden Journal/Kit’s #1 plan?.md')).toBe('Garden%20Journal/Kit%E2%80%99s%20%231%20plan%3F.md');
    for (const bad of ['', '../settings', 'a/../b.md', 'a/./b.md', 'a//b.md', '/a.md', 'a/']) expect(() => encodePath(bad)).toThrow();
  });

  it('sends JSON and turns refusals into ApiErrors with their code', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const api = new NotebookApi(async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ error: 'Changed.', code: 'CONFLICT', hash: 'abc' }), { status: 409 });
    });
    const err = await api.save('Recipes/Soup.md', 'text', 'old').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, code: 'CONFLICT', message: 'Changed.', body: { hash: 'abc' } });
    expect(calls[0]!.url).toBe('/api/notes/Recipes/Soup.md');
    expect(calls[0]!.init?.method).toBe('PUT');
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ content: 'text', baseHash: 'old' });
  });

  it('says so when the server does not answer', async () => {
    const api = new NotebookApi(async () => {
      throw new TypeError('fetch failed');
    });
    await expect(api.tree()).rejects.toMatchObject({ code: 'OFFLINE' });
  });

  it('changes Google Drive only by POST, and sends the pasted address in the body', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const api = new NotebookApi(async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ state: 'connected', detail: null, account: 'robin.vale@example.com', folderName: 'Markdown Notebook' }));
    });
    await api.driveStatus();
    await api.driveConnect();
    await api.driveFinish('http://127.0.0.1:50123/?state=s&code=c');
    await api.driveCancel();
    await api.driveDisconnect();
    expect(calls.map((c) => `${c.init?.method} ${c.url}`)).toEqual([
      'GET /api/drive',
      'POST /api/drive/connect',
      'POST /api/drive/finish',
      'POST /api/drive/cancel',
      'POST /api/drive/disconnect',
    ]);
    // Another notebook's page asks about that notebook's sync.
    const other = new NotebookApi(async (url, init) => {
      calls.push({ url, init });
      return new Response('{}');
    }, '/api/notebooks/acme-co');
    await other.driveSync();
    expect(calls.at(-1)!.url).toBe('/api/notebooks/acme-co/drive/sync');
    // The folder chooser: reading by GET, choosing and the access by POST, with ids in the body.
    await other.driveFolders();
    await other.driveFolders({ parent: 'f0001ab' });
    await other.driveFolders({ q: "Kit's notes & more" });
    await other.driveChooseFolder('f0001ab');
    await other.driveScope('full');
    expect(calls.slice(-5).map((c) => `${c.init?.method} ${c.url}`)).toEqual([
      'GET /api/notebooks/acme-co/drive/folders',
      'GET /api/notebooks/acme-co/drive/folders?parent=f0001ab',
      "GET /api/notebooks/acme-co/drive/folders?q=Kit%27s+notes+%26+more",
      'POST /api/notebooks/acme-co/drive/folder',
      'POST /api/notebooks/acme-co/drive/scope',
    ]);
    expect(JSON.parse(String(calls.at(-2)!.init?.body))).toEqual({ id: 'f0001ab' });
    expect(calls[2]!.url).not.toContain('code');
    expect(JSON.parse(String(calls[2]!.init?.body))).toEqual({ url: 'http://127.0.0.1:50123/?state=s&code=c' });
  });
});
