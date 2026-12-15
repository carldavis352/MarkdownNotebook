import { describe, expect, it } from 'vitest';
import { ApiError, encodePath, NotebookApi } from './notebook-api';

describe('the notebook API client', () => {
  it('encodes each part of a path', () => {
    expect(encodePath('Garden Journal/Kit’s #1 plan?.md')).toBe('Garden%20Journal/Kit%E2%80%99s%20%231%20plan%3F.md');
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
});
