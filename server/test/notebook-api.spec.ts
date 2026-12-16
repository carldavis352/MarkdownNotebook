import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import type { TreeFolder } from '../src/notes/folders.js';

const SPRING = '---\ntitle: Spring planting\ntags: [garden]\n---\r\n\r\n# Spring planting\r\n\r\n- [ ] Sow peas\r\n';

let root: string;
let server: ReturnType<typeof createApp>;

beforeEach(() => {
  const base = mkdtempSync(join(tmpdir(), 'notebook-notes-'));
  root = join(base, 'Garden Journal');
  mkdirSync(join(root, 'Plans'), { recursive: true });
  mkdirSync(join(root, 'attachments'));
  mkdirSync(join(root, '.obsidian'));
  writeFileSync(join(root, 'Plans', 'Spring planting.md'), SPRING);
  writeFileSync(join(root, 'Plans', 'seed-tray.svg'), '<svg/>');
  writeFileSync(join(root, 'Welcome.md'), '# Welcome\n');
  writeFileSync(join(root, '.obsidian', 'app.md'), 'tool settings');
  server = createApp(normalizeConfig({ notesRoot: root }, base), '1.2.3');
});

const url = (path: string) => `/api/notes/${path.split('/').map(encodeURIComponent).join('/')}`;
const read = (path: string) => readFileSync(join(root, path), 'utf8');

describe('the tree', () => {
  it('lists folders first, then notes, and leaves out tool folders', async () => {
    const tree = (await request(server).get('/api/tree').expect(200)).body as TreeFolder;
    expect(tree).toMatchObject({ type: 'folder', path: '', name: 'Garden Journal' });
    // The attachments folder is listed like any other, as in the original; its files come from /api/files.
    expect(tree.children.map((n) => n.path)).toEqual(['attachments', 'Plans', 'Welcome.md']);
    const plans = tree.children[1] as TreeFolder;
    expect(plans.otherFiles).toBe(1);
    expect(plans.children[0]).toMatchObject({ type: 'note', path: 'Plans/Spring planting.md', name: 'Spring planting' });
    expect(JSON.stringify(tree)).not.toContain(tmpdir());
  });

  it('gives each note its title and star from its properties, and sees them change', async () => {
    writeFileSync(join(root, 'Starred.md'), '---\ntitle: "A starred note"\nstarred: true\n---\nText\n');
    let tree = (await request(server).get('/api/tree').expect(200)).body as TreeFolder;
    const plans = tree.children[1] as TreeFolder;
    expect(plans.children[0]).toMatchObject({ title: 'Spring planting' });
    expect(plans.children[0]).not.toHaveProperty('starred');
    expect(tree.children.find((n) => n.path === 'Starred.md')).toMatchObject({ title: 'A starred note', starred: true });
    expect(tree.children.find((n) => n.path === 'Welcome.md')).not.toHaveProperty('title');
    writeFileSync(join(root, 'Starred.md'), '---\nstarred: false\n---\nShorter now\n');
    tree = (await request(server).get('/api/tree').expect(200)).body as TreeFolder;
    const note = tree.children.find((n) => n.path === 'Starred.md');
    expect(note).not.toHaveProperty('title');
    expect(note).not.toHaveProperty('starred');
  });

  it('gives each note its theme, as text, cut to one line’s worth', async () => {
    writeFileSync(join(root, 'Themed.md'), '---\ntheme: "Patience <b>& seeds</b>"\n---\nText\n');
    writeFileSync(join(root, 'Long theme.md'), `---\ntheme: ${'ab'.repeat(300)}\n---\n`);
    writeFileSync(join(root, 'Blank theme.md'), '---\ntheme: "  "\n---\n');
    let tree = (await request(server).get('/api/tree').expect(200)).body as TreeFolder;
    expect(tree.children.find((n) => n.path === 'Themed.md')).toMatchObject({ theme: 'Patience <b>& seeds</b>' });
    expect((tree.children.find((n) => n.path === 'Long theme.md') as { theme: string }).theme).toBe('ab'.repeat(100));
    expect(tree.children.find((n) => n.path === 'Blank theme.md')).not.toHaveProperty('theme');
    expect(tree.children.find((n) => n.path === 'Welcome.md')).not.toHaveProperty('theme');
    writeFileSync(join(root, 'Themed.md'), '---\ntitle: Changed\n---\nNo theme now\n');
    tree = (await request(server).get('/api/tree').expect(200)).body as TreeFolder;
    expect(tree.children.find((n) => n.path === 'Themed.md')).not.toHaveProperty('theme');
  });

  it('reads a title from frontmatter longer than the first look, and stops at the frontmatter', async () => {
    const long = Array.from({ length: 300 }, (_, i) => `key${i}: ${'x'.repeat(20)}`).join('\n');
    writeFileSync(join(root, 'Long.md'), `---\n${long}\ntitle: Found late\nstarred: true\n---\nBody\n`);
    writeFileSync(join(root, 'Big.md'), `---\ntitle: Early\n---\n${'body text\n'.repeat(20_000)}`);
    const tree = (await request(server).get('/api/tree').expect(200)).body as TreeFolder;
    expect(tree.children.find((n) => n.path === 'Long.md')).toMatchObject({ title: 'Found late', starred: true });
    expect(tree.children.find((n) => n.path === 'Big.md')).toMatchObject({ title: 'Early' });
  });

  it('answers 503 when the notes folder is missing', async () => {
    const lost = createApp(normalizeConfig({ notesRoot: join(root, 'gone') }, root));
    expect((await request(lost).get('/api/tree').expect(503)).body.code).toBe('NO_NOTEBOOK');
  });
});

describe('notes', () => {
  it('reads a note exactly as it is on disk, with a hash', async () => {
    const note = (await request(server).get(url('Plans/Spring planting.md')).expect(200)).body;
    expect(note.content).toBe(SPRING);
    expect(note.hash).toMatch(/^[0-9a-f]{20}$/);
    expect(note.path).toBe('Plans/Spring planting.md');
  });

  it('refuses unsafe paths and things that are not notes', async () => {
    await request(server).get('/api/notes/..%2F..%2Fsecrets.md').expect(400);
    await request(server).get('/api/notes/%2E%2E/outside.md').expect(400);
    await request(server).get(url('.obsidian/app.md')).expect(400);
    await request(server).get(url('Plans/seed-tray.svg')).expect(400);
    await request(server).get(url('C:/Windows/win.md')).expect(400);
    await request(server).get(url('Plans/Nothing.md')).expect(404);
  });

  it('saves with the hash it was read with, keeping frontmatter and line endings', async () => {
    const note = (await request(server).get(url('Plans/Spring planting.md'))).body;
    const content = note.content.replace('- [ ] Sow peas', '- [x] Sow peas');
    const saved = (await request(server).put(url('Plans/Spring planting.md')).send({ content, baseHash: note.hash }).expect(200)).body;
    expect(read('Plans/Spring planting.md')).toBe(content);
    expect(read('Plans/Spring planting.md').startsWith('---\ntitle: Spring planting\ntags: [garden]\n---\r\n')).toBe(true);
    expect(saved.hash).not.toBe(note.hash);
    expect(readdirSync(join(root, 'Plans')).sort()).toEqual(['Spring planting.md', 'seed-tray.svg']);
  });

  it('refuses a save made from an older copy, rather than overwriting newer text', async () => {
    const note = (await request(server).get(url('Welcome.md'))).body;
    writeFileSync(join(root, 'Welcome.md'), '# Welcome\n\nEdited in another editor.\n');
    const res = await request(server).put(url('Welcome.md')).send({ content: '# Mine\n', baseHash: note.hash }).expect(409);
    expect(res.body.code).toBe('CONFLICT');
    expect(read('Welcome.md')).toContain('another editor');
    // With the current hash it goes through.
    await request(server).put(url('Welcome.md')).send({ content: '# Mine\n', baseHash: res.body.hash }).expect(200);
    expect(read('Welcome.md')).toBe('# Mine\n');
  });

  it('accepts a save that changes nothing, whatever its hash', async () => {
    await request(server).put(url('Welcome.md')).send({ content: '# Welcome\n', baseHash: 'old' }).expect(200);
    await request(server).put(url('Welcome.md')).send({ content: '# Welcome\n' }).expect(400);
  });

  it('creates notes, never over an existing one, and picks a free name when asked', async () => {
    const made = (await request(server).post('/api/notes').send({ path: 'Plans/Autumn.md', content: '# Autumn\n' }).expect(201)).body;
    expect(made.content).toBe('# Autumn\n');
    expect((await request(server).post('/api/notes').send({ path: 'Plans/Autumn.md' }).expect(409)).body.code).toBe('EXISTS');
    await request(server).post('/api/notes').send({ path: 'Nowhere/Autumn.md' }).expect(404);
    await request(server).post('/api/notes').send({ path: '.git/hooks.md' }).expect(400);
    expect((await request(server).post('/api/notes').send({ folder: 'Plans' }).expect(201)).body.path).toBe('Plans/Untitled.md');
    expect((await request(server).post('/api/notes').send({ folder: 'Plans' }).expect(201)).body.path).toBe('Plans/Untitled 2.md');
    expect((await request(server).post('/api/notes').send({ folder: '' }).expect(201)).body.path).toBe('Untitled.md');
  });

  it('renames and moves notes without touching their text', async () => {
    let res = await request(server).post('/api/notes/move').send({ from: 'Welcome.md', to: 'Start here.md' }).expect(200);
    expect(res.body.content).toBe('# Welcome\n');
    res = await request(server).post('/api/notes/move').send({ from: 'Start here.md', to: 'Plans/Start here.md' }).expect(200);
    expect(read('Plans/Start here.md')).toBe('# Welcome\n');
    expect(existsSync(join(root, 'Start here.md'))).toBe(false);
    await request(server).post('/api/notes/move').send({ from: 'Plans/Start here.md', to: 'Plans/Spring planting.md' }).expect(409);
    await request(server).post('/api/notes/move').send({ from: 'Plans/Start here.md', to: 'Missing/Start here.md' }).expect(404);
    await request(server).post('/api/notes/move').send({ from: 'Plans/Start here.md', to: '../Start here.md' }).expect(400);
    // Changing only the case is a rename too.
    await request(server).post('/api/notes/move').send({ from: 'Plans/Start here.md', to: 'Plans/START here.md' }).expect(200);
    expect(readdirSync(join(root, 'Plans'))).toContain('START here.md');
  });

  it('deletes notes', async () => {
    await request(server).delete(url('Welcome.md')).expect(204);
    expect(existsSync(join(root, 'Welcome.md'))).toBe(false);
    await request(server).delete(url('Welcome.md')).expect(404);
  });
});

describe('folders', () => {
  it('creates folders inside existing ones', async () => {
    await request(server).post('/api/folders').send({ path: 'Plans/2027' }).expect(201);
    expect(existsSync(join(root, 'Plans', '2027'))).toBe(true);
    await request(server).post('/api/folders').send({ path: 'Plans/2027' }).expect(409);
    await request(server).post('/api/folders').send({ path: 'Missing/2027' }).expect(404);
    await request(server).post('/api/folders').send({ path: '.notebook' }).expect(400);
  });

  it('renames and moves folders with everything in them, but not into themselves', async () => {
    await request(server).post('/api/folders').send({ path: 'Archive' }).expect(201);
    await request(server).post('/api/folders/move').send({ from: 'Plans', to: 'Archive/Plans 2026' }).expect(200);
    expect(read('Archive/Plans 2026/Spring planting.md')).toBe(SPRING);
    await request(server).post('/api/folders/move').send({ from: 'Archive', to: 'Archive/Plans 2026/Inner' }).expect(400);
    await request(server).post('/api/folders/move').send({ from: 'Archive', to: 'attachments' }).expect(409);
    await request(server).post('/api/folders/move').send({ from: '', to: 'Elsewhere' }).expect(400);
  });

  it('deletes a folder and says what went with it, and never the notebook itself', async () => {
    const res = await request(server).delete('/api/folders/Plans').expect(200);
    expect(res.body).toEqual({ path: 'Plans', notes: 1, files: 1 });
    expect(existsSync(join(root, 'Plans'))).toBe(false);
    await request(server).delete('/api/folders/').expect(404);
    await request(server).delete('/api/folders/..').expect(400);
    expect(existsSync(root)).toBe(true);
  });
});

describe('the full path, for Copy path', () => {
  const full = (path: string, kind: string) => request(server).get(`/api/full-path?${new URLSearchParams({ path, kind }).toString()}`);

  it('gives where a note, a folder, a file and the notebook are on disk', async () => {
    expect((await full('Plans/Spring planting.md', 'note').expect(200)).body.path).toBe(join(root, 'Plans', 'Spring planting.md'));
    expect((await full('Plans', 'folder').expect(200)).body.path).toBe(join(root, 'Plans'));
    expect((await full('', 'folder').expect(200)).body.path).toBe(root);
    expect((await full('Plans/seed-tray.svg', 'file').expect(200)).body.path).toBe(join(root, 'Plans', 'seed-tray.svg'));
  });

  it('refuses paths outside the notebook, tool folders, the wrong kind and what is not there', async () => {
    await full('../outside.md', 'note').expect(400);
    await full('.obsidian/app.md', 'note').expect(400);
    await full('C:/Windows', 'folder').expect(400);
    await full('Plans', 'note').expect(400);
    await full('Plans', 'file').expect(404);
    await full('Plans/Missing.md', 'note').expect(404);
    await full('Welcome.md', 'everything').expect(400);
    await full('', 'note').expect(400);
  });

  it('answers only the app itself, never another website', async () => {
    await full('Welcome.md', 'note').set('Host', '127.0.0.1:8870').set('Sec-Fetch-Site', 'cross-site').expect(403);
    await full('Welcome.md', 'note').set('Host', '127.0.0.1:8870').set('Origin', 'https://example.com').expect(403);
  });
});
