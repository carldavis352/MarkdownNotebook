import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';

let server: ReturnType<typeof createApp>;

beforeEach(() => {
  const base = mkdtempSync(join(tmpdir(), 'notebook-search-api-'));
  const root = join(base, 'Garden Journal');
  mkdirSync(root);
  writeFileSync(join(root, 'Welcome.md'), '---\ntags: [start]\n---\n# Welcome\n\nThe tomato beds are ready.\n');
  server = createApp(normalizeConfig({ notesRoot: root }, base), '1.2.3');
});

describe('search over the API', () => {
  it('finds notes by text, name and tag, and sees notes made through the app at once', async () => {
    let result = (await request(server).get('/api/search').query({ q: 'tomato' }).expect(200)).body;
    expect(result).toMatchObject({ total: 1, hits: [{ path: 'Welcome.md', match: 'text', tags: ['start'] }] });
    await request(server).post('/api/notes').send({ path: 'Tomato plan.md', content: '---\ntags: [garden]\n---\nRows.\n' }).expect(201);
    result = (await request(server).get('/api/search').query({ q: 'tomato' }).expect(200)).body;
    expect(result.hits.map((h: { path: string }) => h.path)).toEqual(['Tomato plan.md', 'Welcome.md']);
    result = (await request(server).get('/api/search').query({ q: 'tag:garden' }).expect(200)).body;
    expect(result.hits.map((h: { path: string }) => h.path)).toEqual(['Tomato plan.md']);
    expect((await request(server).get('/api/tags').expect(200)).body).toEqual(
      expect.arrayContaining([
        { tag: 'garden', count: 1 },
        { tag: 'start', count: 1 },
      ]),
    );
  });

  it('answers an empty search with nothing, and refuses a huge one', async () => {
    expect((await request(server).get('/api/search').expect(200)).body).toEqual({ hits: [], total: 0 });
    await request(server).get('/api/search').query({ q: 'x'.repeat(501) }).expect(400);
  });

  it('matches its paths exactly, like the rest of the API', async () => {
    await request(server).get('/api/SEARCH').query({ q: 'tomato' }).expect(404);
    await request(server).get('/api/search/').query({ q: 'tomato' }).expect(404);
    await request(server).get('/api/Tags').expect(404);
  });
});
