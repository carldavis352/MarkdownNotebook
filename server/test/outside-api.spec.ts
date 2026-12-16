import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import { indexNotes, suggestNotes, wikilinkCandidates } from '../src/notes/links.js';
import { bestTime, timeLimit } from './timing.js';

const HOST = '127.0.0.1:8870';
let base: string;
let root: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'notebook-outside-'));
  root = join(base, 'Garden Journal');
  mkdirSync(root);
});

/** A file in the notebook, changed `minutesAgo` minutes ago. */
function put(path: string, text: string, minutesAgo = 0): void {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
  const when = new Date(Date.UTC(2026, 2, 14, 12) - minutesAgo * 60_000);
  utimesSync(full, when, when);
}

const app = () => createApp(normalizeConfig({ notesRoot: root }, base), '1.2.3');
const get = (url: string) => request(app()).get(url).set('Host', HOST);

describe('GET /api/resolve', () => {
  beforeEach(() => {
    put('Soup.md', '');
    put('Recipes/Soup.md', '');
    put('Recipes/Basil pesto.md', '');
    put('private/Diary.md', '');
  });

  it('names the note a link target finds, and the others it could have meant', async () => {
    const res = await get('/api/resolve?name=soup%23Method').expect(200);
    expect(res.body).toEqual({ target: 'soup', heading: 'Method', path: 'Soup.md', alternatives: ['Recipes/Soup.md'], resolved: true, ambiguous: true });
    expect((await get('/api/resolve?name=Recipes/Basil%20pesto.md').expect(200)).body).toMatchObject({ path: 'Recipes/Basil pesto.md', resolved: true, ambiguous: false });
    expect((await get('/api/resolve?name=Nothing').expect(200)).body).toEqual({ target: 'Nothing', heading: '', path: null, alternatives: [], resolved: false, ambiguous: false });
  });

  it('reads a private note as no note, and refuses a missing, repeated or huge name', async () => {
    expect((await get('/api/resolve?name=Diary').expect(200)).body).toMatchObject({ path: null, resolved: false });
    await get('/api/resolve').expect(400);
    await get('/api/resolve?name=%20').expect(400);
    await get('/api/resolve?name=a&name=b').expect(400);
    await get(`/api/resolve?name=${'a'.repeat(1001)}`).expect(400);
    await get('/api/Resolve?name=Soup').expect(404);
  });

  it('suggests notes, best first, at most 20', async () => {
    const res = await get('/api/resolve/suggest?q=so').expect(200);
    expect(res.body).toEqual([
      { name: 'Soup', path: 'Soup.md', unique: false },
      { name: 'Soup', path: 'Recipes/Soup.md', unique: false },
    ]);
    expect((await get('/api/resolve/suggest?q=pesto&limit=1').expect(200)).body).toEqual([{ name: 'Basil pesto', path: 'Recipes/Basil pesto.md', unique: true }]);
    for (let i = 0; i < 30; i++) put(`Beds/Bed ${i}.md`, '');
    expect((await get('/api/resolve/suggest?q=bed&limit=500').expect(200)).body).toHaveLength(20);
    expect((await get('/api/resolve/suggest?q=diary').expect(200)).body).toEqual([]);
  });

  it('resolves and suggests in time linear in the notes', () => {
    const paths = Array.from({ length: 50_000 }, (_, i) => `${'Deep/'.repeat(i % 20)}Note ${i}.md`);
    const index = indexNotes(paths);
    expect(bestTime(() => wikilinkCandidates(index, 'Deep/Deep/Note 12'))).toBeLessThan(timeLimit());
    expect(bestTime(() => suggestNotes(index, 'note 4', 20))).toBeLessThan(timeLimit());
  });
});

describe('GET /api/stats/recent', () => {
  it('lists the notes changed last with their properties, without private ones', async () => {
    put('Old.md', '# Old\n', 60);
    put('Seed swap.md', '---\ntitle: The seed swap\ndate: 2026-03-10\ntheme: Sharing seeds\ntags: [garden, seeds]\nstarred: true\n---\n', 5);
    put('Daily/2026-03-14.md', '# Today\n', 1);
    put('private/Diary.md', '', 0);
    put('attachments/notes.md', '', 0);
    const res = await get('/api/stats/recent').expect(200);
    expect(res.body).toEqual([
      { path: 'Daily/2026-03-14.md', name: '2026-03-14', meta: { title: null, date: '2026-03-14', theme: null, tags: [], starred: false }, mtime: expect.any(Number) },
      { path: 'Seed swap.md', name: 'Seed swap', meta: { title: 'The seed swap', date: '2026-03-10', theme: 'Sharing seeds', tags: ['garden', 'seeds'], starred: true }, mtime: expect.any(Number) },
      { path: 'Old.md', name: 'Old', meta: { title: null, date: null, theme: null, tags: [], starred: false }, mtime: expect.any(Number) },
    ]);
    expect((await get('/api/stats/recent?limit=1').expect(200)).body.map((n: { path: string }) => n.path)).toEqual(['Daily/2026-03-14.md']);
    expect((await get('/api/stats/recent?limit=0').expect(200)).body).toEqual([]);
    expect((await get('/api/stats/recent?limit=-3').expect(200)).body).toHaveLength(3);
  });

  it('gives at most 200, and reads only the top of each', async () => {
    for (let i = 0; i < 210; i++) put(`Notes/${i}.md`, '', i + 1);
    // Frontmatter that never closes: read no further than 64 KB, so its title is never seen.
    put('Huge.md', `---\n${'x: y\n'.repeat(300_000)}title: Never read\n`, 0);
    const res = await get('/api/stats/recent?limit=999999').expect(200);
    expect(res.body).toHaveLength(200);
    expect(res.body[0]).toMatchObject({ path: 'Huge.md', meta: { title: null } });
  });
});

describe('GET /api/attachments', () => {
  it('lists every attachment with the notes that use it', async () => {
    put('attachments/seed-tray.svg', '<svg/>');
    put('attachments/2026/bed plan.png', 'png');
    put('attachments/unused.pdf', '%PDF-1.4');
    put('Spring planting.md', '![](attachments/seed-tray.svg) and ![[bed plan.png]]');
    put('Garden/Seedlings.md', '![tray](../attachments/seed%2Dtray.svg)');
    put('Board.canvas', '{"nodes":[{"type":"file","file":"attachments/2026/bed plan.png"}]}');
    const res = await get('/api/attachments').expect(200);
    expect(res.body).toEqual({
      files: [
        { file: '2026/bed plan.png', path: 'attachments/2026/bed plan.png', size: 3, referencedBy: ['Board.canvas', 'Spring planting.md'], privateRefs: 0 },
        { file: 'seed-tray.svg', path: 'attachments/seed-tray.svg', size: 6, referencedBy: ['Garden/Seedlings.md', 'Spring planting.md'], privateRefs: 0 },
        { file: 'unused.pdf', path: 'attachments/unused.pdf', size: 8, referencedBy: [], privateRefs: 0 },
      ],
      scanned: 3,
      skipped: [],
      privateSkipped: 0,
    });
  });

  it('counts private notes that use an attachment without naming them', async () => {
    put('attachments/diary.png', 'png');
    put('attachments/both.png', 'png');
    put('private/Secret/Diary.md', '![[diary.png]] ![[both.png]]');
    put('Private/Other.md', '![](../attachments/both.png)');
    put('Public.md', '![[both.png]]');
    put('private/Huge.md', 'x'.repeat(4 * 1024 * 1024 + 1));
    const res = await get('/api/attachments').expect(200);
    expect(res.body.files).toEqual([
      { file: 'both.png', path: 'attachments/both.png', size: 3, referencedBy: ['Public.md'], privateRefs: 2 },
      { file: 'diary.png', path: 'attachments/diary.png', size: 3, referencedBy: [], privateRefs: 1 },
    ]);
    expect(res.body).toMatchObject({ scanned: 3, skipped: [], privateSkipped: 1 });
    expect(JSON.stringify(res.body)).not.toMatch(/Secret|Diary|Other|Huge/);
  });

  it('names notes too large to read instead of guessing, and answers with no attachments folder', async () => {
    expect((await get('/api/attachments').expect(200)).body).toEqual({ files: [], scanned: 0, skipped: [], privateSkipped: 0 });
    put('attachments/a.png', 'png');
    // One byte over the limit: never read, whatever it says.
    put('Huge.md', `${'x'.repeat(4 * 1024 * 1024 - 4)}a.png`);
    put('Just fits.md', `${'x'.repeat(4 * 1024 * 1024 - 5)}a.png`);
    const res = await get('/api/attachments').expect(200);
    expect(res.body.skipped).toEqual(['Huge.md']);
    expect(res.body.files[0].referencedBy).toEqual(['Just fits.md']);
  });

  it('is refused from another website, like every route', async () => {
    await request(app()).get('/api/attachments').set('Host', HOST).set('Origin', 'https://example.com').expect(403);
    await request(app()).get('/api/stats/recent').set('Host', 'example.com').expect(403);
  });
});
