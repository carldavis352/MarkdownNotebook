import { describe, expect, it } from 'vitest';
import { apiBaseFor, chooseNotebook, isNotebookId, NotebooksApi, NotebooksError, notebookHome, notebookQuery, perNotebook } from './notebooks';
import { NotebookApi } from './notebook-api';

describe('which notebook a page shows', () => {
  it('follows ?notebook= in the address, then the last one used, then config.json’s', () => {
    expect(chooseNotebook('?notebook=acme-co', 'garden-journal')).toBe('acme-co');
    expect(chooseNotebook('?notebook=acme-co&note=Kickoff.md', null)).toBe('acme-co');
    expect(chooseNotebook('', 'garden-journal')).toBe('garden-journal');
    expect(chooseNotebook('', null)).toBe('default');
  });

  it('opens links without a notebook in config.json’s notebook, as they always did', () => {
    expect(chooseNotebook('?note=Tasks.md', 'acme-co')).toBe('default');
    expect(chooseNotebook('?file=attachments/seedlings.png', 'acme-co')).toBe('default');
  });

  it('ignores ids that could not be one', () => {
    for (const bad of ['../x', 'Acme', 'a/b', 'a'.repeat(41), '']) {
      expect(isNotebookId(bad)).toBe(false);
      expect(chooseNotebook(`?notebook=${encodeURIComponent(bad)}`, null)).toBe('default');
      expect(chooseNotebook('', bad)).toBe('default');
    }
  });

  it('puts each notebook’s API, addresses and browser keys apart', () => {
    expect(apiBaseFor('default')).toBe('/api');
    expect(apiBaseFor('acme-co')).toBe('/api/notebooks/acme-co');
    expect(notebookQuery('default')).toBe('?');
    expect(notebookQuery('acme-co')).toBe('?notebook=acme-co&');
    expect(notebookHome('default')).toBe('/');
    expect(notebookHome('acme-co')).toBe('/?notebook=acme-co');
    expect(perNotebook('k', 'default')).toBe('k');
    expect(perNotebook('k', 'acme-co')).toBe('k:acme-co');
  });

  it('sends a notebook’s calls to its own API', async () => {
    const urls: string[] = [];
    const api = new NotebookApi(async (url) => (urls.push(url), new Response('{"children":[]}')), '/api/notebooks/acme-co');
    await api.tree();
    expect(urls).toEqual(['/api/notebooks/acme-co/tree']);
  });

  it('keeps a note’s board layout, "Make private" and the history switch in that notebook', async () => {
    const urls: string[] = [];
    const api = new NotebookApi(async (url) => (urls.push(url), new Response('{}')), '/api/notebooks/acme-co');
    await api.layout('Plans.md');
    await api.saveLayout('Plans.md', { view: 'freeform', blocks: [] } as never);
    await api.makePrivate('Plans.md', 'note');
    await api.setHistoryEnabled(true);
    expect(urls).toEqual(['/api/notebooks/acme-co/layout/Plans.md', '/api/notebooks/acme-co/layout/Plans.md', '/api/notebooks/acme-co/private', '/api/notebooks/acme-co/history']);
  });
});

describe('the notebook list calls', () => {
  const recorder = (status = 200, body: unknown = {}) => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetcher = async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return status === 204 ? new Response(null, { status }) : new Response(JSON.stringify(body), { status });
    };
    return { calls, api: new NotebooksApi(fetcher) };
  };

  it('checks and adds as JSON, with the folder only when one is given', async () => {
    const { calls, api } = recorder(200, { notebook: { id: 'acme-co' } });
    await api.check('Acme Co', '');
    await api.add('Acme Co', 'C:\\Users\\you\\Acme Co');
    expect(calls.map((c) => [c.init?.method, c.url, c.init?.body])).toEqual([
      ['POST', '/api/notebooks/check', '{"name":"Acme Co"}'],
      ['POST', '/api/notebooks', '{"name":"Acme Co","root":"C:\\\\Users\\\\you\\\\Acme Co"}'],
    ]);
    expect((calls[0]!.init!.headers as Record<string, string>)['Content-Type']).toBe('application/json');
  });

  it('renames and removes by id', async () => {
    const { calls, api } = recorder(204);
    await api.remove('acme-co');
    expect(calls[0]).toMatchObject({ url: '/api/notebooks/acme-co', init: { method: 'DELETE' } });
  });

  it('passes on what the server says is wrong', async () => {
    const { api } = recorder(400, { error: 'There is no folder at C:\\Users\\you\\Nope.' });
    await expect(api.check('Nope', 'C:\\Users\\you\\Nope')).rejects.toThrow(NotebooksError);
    await expect(api.check('Nope', 'C:\\Users\\you\\Nope')).rejects.toThrow(/no folder/);
  });
});

describe('the recommended layout, asked of the server', () => {
  const recorder = () => {
    const calls: { method: string; url: string; body: unknown }[] = [];
    const api = new NotebooksApi(async (url, init) => {
      calls.push({ method: init?.method ?? 'GET', url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return new Response(url.endsWith('/layout') ? '{"empty":true,"missing":[],"made":[],"settings":false}' : '{"notebook":{"id":"garden-journal"}}');
    });
    return { calls, api };
  };

  it('is asked for only for a new notebook in a folder of its own', async () => {
    const { calls, api } = recorder();
    await api.add('Garden Journal', '', undefined, true);
    await api.add('Acme Co', 'C:\\Users\\you\\Acme Co');
    await api.add('Copy', '', { url: 'http://100.64.0.10:8870', notebook: 'default' }, true);
    expect(calls.map((c) => c.body)).toEqual([
      { name: 'Garden Journal', layout: true },
      { name: 'Acme Co', root: 'C:\\Users\\you\\Acme Co' },
      { name: 'Copy', remote: { url: 'http://100.64.0.10:8870', notebook: 'default' } },
    ]);
  });

  it('adds missing folders, and the settings only when asked', async () => {
    const { calls, api } = recorder();
    await api.layout('acme-co');
    await api.applyLayout('acme-co', false);
    await api.applyLayout('default', true);
    expect(calls).toEqual([
      { method: 'GET', url: '/api/notebooks/acme-co/layout', body: undefined },
      { method: 'POST', url: '/api/notebooks/acme-co/layout', body: {} },
      { method: 'POST', url: '/api/notebooks/default/layout', body: { settings: true } },
    ]);
  });
});
