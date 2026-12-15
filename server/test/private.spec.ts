import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import { isPrivate } from '../src/notes/private.js';
import { bestTime, timeLimit } from './timing.js';

let base: string;
let root: string;
let server: ReturnType<typeof createApp>;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'notebook-private-'));
  root = join(base, 'Garden Journal');
  mkdirSync(join(root, 'Recipes', 'Soups'), { recursive: true });
  writeFileSync(join(root, 'Recipes', 'Tomato soup.md'), '# Tomato soup\n');
  writeFileSync(join(root, 'Recipes', 'Soups', 'Leek.md'), '# Leek\n');
  writeFileSync(join(root, 'Welcome.md'), 'See [the soup](Recipes/Tomato%20soup.md).\n');
  server = createApp(normalizeConfig({ notesRoot: root, history: false }, base), '1');
});

afterEach(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

const post = (body: unknown) => request(server).post('/api/private').set('Content-Type', 'application/json').send(JSON.stringify(body));

describe('isPrivate', () => {
  it('is the top folder named private, in any case, with either slash', () => {
    for (const yes of ['private', 'private/a.md', 'Private/a.md', 'PRIVATE/x/y.md', 'private./a.md', 'private /a.md', '/private/a.md', './private/a.md', 'private\\a.md']) {
      expect(isPrivate(yes), yes).toBe(true);
    }
    for (const no of ['', 'privates/a.md', 'a/private/b.md', 'Recipes/private.md', 'private.md', 'my private/a.md', '.private/a.md']) {
      expect(isPrivate(no), no).toBe(false);
    }
  });

  it('is quick on a long path', () => {
    const long = `${'.'.repeat(200_000)}x/${'private/'.repeat(10_000)}`;
    expect(isPrivate(long)).toBe(false);
    expect(isPrivate(`private${'.'.repeat(200_000)}`)).toBe(true);
    expect(bestTime(() => isPrivate(long) || isPrivate(`private${' .'.repeat(100_000)}`))).toBeLessThan(timeLimit());
  });
});

describe('making a note or folder private', () => {
  it('moves a note to private/ and its own path, making the folders on the way', async () => {
    const res = await post({ path: 'Recipes/Tomato soup.md', kind: 'note' }).expect(200);
    expect(res.body).toEqual({ from: 'Recipes/Tomato soup.md', to: 'private/Recipes/Tomato soup.md', updatedLinks: [] });
    expect(existsSync(join(root, 'Recipes', 'Tomato soup.md'))).toBe(false);
    expect(readFileSync(join(root, 'private', 'Recipes', 'Tomato soup.md'), 'utf8')).toBe('# Tomato soup\n');
    // Still the person's own: the app reads it like any other note.
    await request(server).get('/api/notes/private/Recipes/Tomato%20soup.md').expect(200);
  });

  it('moves a folder with everything in it, and keeps links right when asked', async () => {
    const res = await post({ path: 'Recipes', kind: 'folder', updateLinks: true }).expect(200);
    expect(res.body.to).toBe('private/Recipes');
    expect(res.body.updatedLinks).toEqual(['Welcome.md']);
    expect(existsSync(join(root, 'private', 'Recipes', 'Soups', 'Leek.md'))).toBe(true);
    expect(readFileSync(join(root, 'Welcome.md'), 'utf8')).toContain('(private/Recipes/Tomato%20soup.md)');
  });

  it('uses a private folder already there, whatever its case', async () => {
    mkdirSync(join(root, 'Private'));
    const res = await post({ path: 'Welcome.md', kind: 'note' }).expect(200);
    expect(res.body.to).toBe('Private/Welcome.md');
    expect(readdirSync(root).filter((n) => n.toLowerCase() === 'private')).toEqual(['Private']);
  });

  it('refuses what is already private, missing, taken, or outside the notebook', async () => {
    await post({ path: 'Recipes/Tomato soup.md', kind: 'note' }).expect(200);
    await post({ path: 'private/Recipes/Tomato soup.md', kind: 'note' }).expect(400);
    await post({ path: 'Recipes/Tomato soup.md', kind: 'note' }).expect(404);
    writeFileSync(join(root, 'Recipes', 'Tomato soup.md'), 'again');
    await post({ path: 'Recipes/Tomato soup.md', kind: 'note' }).expect(409);
    for (const path of ['../outside.md', '/etc/passwd', 'C:\\Windows\\win.ini', '', 'Recipes/../../x.md']) await post({ path, kind: 'note' }).expect(400);
    await post({ path: 'Welcome.md' }).expect(400);
    await post({ path: 'Welcome.md', kind: 'file' }).expect(400);
    expect(existsSync(join(base, 'private'))).toBe(false);
  });

  it('is refused from another website', async () => {
    await request(server).post('/api/private').set('Origin', 'https://example.com').set('Content-Type', 'application/json').send('{"path":"Welcome.md","kind":"note"}').expect(403);
    expect(existsSync(join(root, 'Welcome.md'))).toBe(true);
  });
});
