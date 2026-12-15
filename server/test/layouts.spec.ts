import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import { blockCount } from '../src/notes/blocks.js';
import { normalizeLayout, readLayout } from '../src/notes/layouts.js';
import { layoutFileOf, locateLayout } from '../src/notes/paths.js';
import { bestTime, timeLimit } from './timing.js';

const BOARD = '---\ntitle: Bed board\n---\n# Bed board\n\n<!-- block 2 -->\n\n## North\n\n<!-- block 3 -->\n\n## South\n';
const BOXES = { '0': { x: 24, y: 24, w: 400, h: 200, fontSize: 16 }, '1': { x: 480, y: 40, w: 520, h: 320, fontSize: 18 } };

let root: string;
let server: ReturnType<typeof createApp>;

beforeEach(() => {
  const base = mkdtempSync(join(tmpdir(), 'notebook-layouts-'));
  root = join(base, 'Garden Journal');
  mkdirSync(join(root, 'Plans', 'Beds'), { recursive: true });
  writeFileSync(join(root, 'Plans', 'Bed board.md'), BOARD);
  writeFileSync(join(root, 'Plans', 'Beds', 'North.md'), 'One\n\n<!-- block 2 -->\n\nTwo\n');
  writeFileSync(join(root, 'Welcome.md'), '# Welcome\n');
  server = createApp(normalizeConfig({ notesRoot: root }, base), '1.2.3');
});

const url = (path: string) => `/api/layout/${path.split('/').map(encodeURIComponent).join('/')}`;
const layoutOnDisk = (note: string) => join(root, '.layout', ...layoutFileOf(note).split('/'));
const put = (note: string, layout: unknown) => request(server).put(url(note)).send(layout as object);

describe('counting blocks on the server', () => {
  it('counts as the Blocks view does', () => {
    expect(blockCount(BOARD)).toBe(3);
    expect(blockCount('')).toBe(1);
    expect(blockCount('```\n<!-- block 2 -->\n```\n<!-- block 2 -->')).toBe(2);
    expect(blockCount('---\n<!-- block 2 -->\n---\nx')).toBe(1);
    expect(blockCount(' <!-- block 2 -->\nA <!-- block 2 -->')).toBe(1);
    expect(blockCount('a\n<!-- block 2 -->  \nb\n<!-- block 9 -->')).toBe(3);
    expect(blockCount(BOARD.replace(/\n/g, '\r\n'))).toBe(3);
    expect(blockCount('---\r\n<!-- block 2 -->\r\n---\r\nx\r\n<!-- block 2 -->\r\n')).toBe(2);
  });

  it('counts 100 KB+ notes built to be slow in linear time', () => {
    for (const text of ['<!-- block 2 -->\n'.repeat(20_000), '<!-- block '.repeat(20_000), '```\n'.repeat(40_000), `---\n${'a\n'.repeat(80_000)}`, `<!-- block ${'9'.repeat(150_000)} -->${' '.repeat(50_000)}x`]) {
      expect(bestTime(() => blockCount(text))).toBeLessThan(timeLimit());
    }
  });
});

describe('a note’s layout', () => {
  it('is a plain column until one is saved', async () => {
    const res = await request(server).get(url('Plans/Bed board.md')).expect(200);
    expect(res.body).toEqual({ view: 'column', blocks: {} });
    await request(server).get(url('Plans/Missing.md')).expect(404);
  });

  it('is saved beside the notes in .layout, as documented in docs/note-format.md', async () => {
    const res = await put('Plans/Bed board.md', { view: 'freeform', blocks: BOXES }).expect(200);
    expect(res.body).toEqual({ view: 'freeform', blocks: BOXES });
    expect(readFileSync(layoutOnDisk('Plans/Bed board.md'), 'utf8')).toBe(`${JSON.stringify({ view: 'freeform', blocks: BOXES }, null, 2)}\n`);
    expect(layoutOnDisk('Plans/Bed board.md')).toBe(join(root, '.layout', 'Plans', 'Bed board.json'));
    expect((await request(server).get(url('Plans/Bed board.md')).expect(200)).body).toEqual({ view: 'freeform', blocks: BOXES });
    // The note is untouched, and the layout is not a note in the tree.
    expect(readFileSync(join(root, 'Plans', 'Bed board.md'), 'utf8')).toBe(BOARD);
    expect(JSON.stringify((await request(server).get('/api/tree').expect(200)).body)).not.toContain('.layout');
  });

  it('keeps boxes only for blocks the note has, and tidies what it is sent', async () => {
    const res = await put('Plans/Bed board.md', {
      view: 'freeform',
      extra: true,
      blocks: { '2': { x: -5, y: 1e9, w: 1, h: 'tall', fontSize: 500 }, '7': BOXES['0'], '01': BOXES['0'], x: BOXES['0'], '0': null },
    }).expect(200);
    expect(res.body).toEqual({ view: 'freeform', blocks: { '2': { x: 0, y: 100_000, w: 80, h: 200, fontSize: 96 } } });
  });

  it('removes the file when there is nothing to keep', async () => {
    await put('Plans/Bed board.md', { view: 'freeform', blocks: {} }).expect(200);
    expect(existsSync(layoutOnDisk('Plans/Bed board.md'))).toBe(true);
    await put('Plans/Bed board.md', { view: 'column', blocks: {} }).expect(200);
    expect(existsSync(layoutOnDisk('Plans/Bed board.md'))).toBe(false);
  });

  it('reads a broken or odd file as the plain column, never failing the note', () => {
    mkdirSync(join(root, '.layout', 'Plans'), { recursive: true });
    writeFileSync(layoutOnDisk('Plans/Bed board.md'), '{ not json');
    expect(readLayout(root, 'Plans/Bed board.md')).toEqual({ view: 'column', blocks: {} });
    writeFileSync(layoutOnDisk('Plans/Bed board.md'), '[1, 2]');
    expect(readLayout(root, 'Plans/Bed board.md')).toEqual({ view: 'column', blocks: {} });
    expect(normalizeLayout('x')).toEqual({ view: 'column', blocks: {} });
  });

  it('refuses paths that are not notes or lead outside', async () => {
    await put('../Bed board.md', { view: 'freeform', blocks: {} }).expect(400);
    await put('Plans/seed.svg', { view: 'freeform', blocks: {} }).expect(400);
    await request(server).put('/api/layout/.layout/Plans/Bed%20board.md').send({}).expect(400);
    expect(() => locateLayout(root, '../Welcome.md', 'file')).toThrow(/outside|relative/);
    expect(() => locateLayout(root, '.git/config', 'file')).toThrow(/dot/);
  });

  it('refuses a .layout folder that is a link to somewhere else', () => {
    const elsewhere = mkdtempSync(join(tmpdir(), 'notebook-elsewhere-'));
    try {
      symlinkSync(elsewhere, join(root, '.layout'), 'junction');
    } catch {
      return; // links can't be made here
    }
    expect(() => locateLayout(root, 'Plans/Bed board.json', 'file')).toThrow(/another name|outside/);
    expect(readLayout(root, 'Plans/Bed board.md')).toEqual({ view: 'column', blocks: {} });
  });
});

describe('the layout follows its note', () => {
  beforeEach(async () => {
    await put('Plans/Bed board.md', { view: 'freeform', blocks: BOXES }).expect(200);
    await put('Plans/Beds/North.md', { view: 'freeform', blocks: { '1': BOXES['1'] } }).expect(200);
  });

  it('when the note is renamed or moved, with or without changing links', async () => {
    await request(server).post('/api/notes/move').send({ from: 'Plans/Bed board.md', to: 'Plans/Board.md' }).expect(200);
    expect(existsSync(layoutOnDisk('Plans/Bed board.md'))).toBe(false);
    expect((await request(server).get(url('Plans/Board.md'))).body.view).toBe('freeform');
    await request(server).post('/api/notes/move').send({ from: 'Plans/Board.md', to: 'Board.md', updateLinks: true }).expect(200);
    expect((await request(server).get(url('Board.md'))).body).toEqual({ view: 'freeform', blocks: BOXES });
  });

  it('replacing an old layout left at the new name', async () => {
    mkdirSync(join(root, '.layout'), { recursive: true });
    writeFileSync(layoutOnDisk('Moved.md'), JSON.stringify({ view: 'freeform', blocks: { '0': BOXES['1'] } }));
    await request(server).post('/api/notes/move').send({ from: 'Welcome.md', to: 'Moved.md' }).expect(200);
    expect(existsSync(layoutOnDisk('Moved.md'))).toBe(false);
  });

  it('never touching a folder of layouts that has the same name as a note’s layout', async () => {
    // The note `Plans/Rows.md` has the layout `.layout/Plans/Rows.json`; a folder named `Rows.json`
    // keeps its notes' layouts in `.layout/Plans/Rows.json/`.
    mkdirSync(join(root, '.layout', 'Plans', 'Rows.json'), { recursive: true });
    writeFileSync(join(root, '.layout', 'Plans', 'Rows.json', 'East.json'), '{}');
    await request(server).post('/api/notes/move').send({ from: 'Plans/Bed board.md', to: 'Plans/Rows.md' }).expect(200);
    expect(existsSync(join(root, '.layout', 'Plans', 'Rows.json', 'East.json'))).toBe(true);
    // The note's own layout stays behind rather than replace the folder, and saving one is refused.
    expect(existsSync(layoutOnDisk('Plans/Bed board.md'))).toBe(true);
    await put('Plans/Rows.md', { view: 'freeform', blocks: {} }).expect(409);
    expect(readLayout(root, 'Plans/Rows.md')).toEqual({ view: 'column', blocks: {} });
    await request(server).delete('/api/notes/Plans/Rows.md').expect(204);
    expect(existsSync(join(root, '.layout', 'Plans', 'Rows.json', 'East.json'))).toBe(true);
    // And the other way round: a folder deleted or moved never takes a note's layout file.
    mkdirSync(join(root, 'Plans', 'Bed board.json'));
    await request(server).delete('/api/folders/Plans/Bed%20board.json').expect(200);
    expect(existsSync(layoutOnDisk('Plans/Bed board.md'))).toBe(true);
    mkdirSync(join(root, 'Plans', 'Moving'));
    await request(server).post('/api/folders/move').send({ from: 'Plans/Moving', to: 'Plans/Bed board.json' }).expect(200);
    expect(existsSync(layoutOnDisk('Plans/Bed board.md'))).toBe(true);
  });

  it('when the note or its folder is made private', async () => {
    await request(server).post('/api/private').send({ path: 'Plans/Bed board.md', kind: 'note' }).expect(200);
    expect((await request(server).get(url('private/Plans/Bed board.md'))).body.view).toBe('freeform');
    await request(server).post('/api/private').send({ path: 'Plans/Beds', kind: 'folder' }).expect(200);
    expect((await request(server).get(url('private/Plans/Beds/North.md'))).body.blocks).toEqual({ '1': BOXES['1'] });
  });

  it('when the note is deleted', async () => {
    await request(server).delete('/api/notes/Plans/Bed%20board.md').expect(204);
    expect(existsSync(layoutOnDisk('Plans/Bed board.md'))).toBe(false);
  });

  it('when its folder is renamed, moved or deleted', async () => {
    await request(server).post('/api/folders/move').send({ from: 'Plans/Beds', to: 'Beds' }).expect(200);
    expect(existsSync(join(root, '.layout', 'Plans', 'Beds'))).toBe(false);
    expect((await request(server).get(url('Beds/North.md'))).body.blocks).toEqual({ '1': BOXES['1'] });
    await request(server).post('/api/folders/move').send({ from: 'Plans', to: 'Plans 2026', updateLinks: true }).expect(200);
    expect((await request(server).get(url('Plans 2026/Bed board.md'))).body.view).toBe('freeform');
    await request(server).delete('/api/folders/Plans%202026').expect(200);
    expect(existsSync(join(root, '.layout', 'Plans 2026'))).toBe(false);
    expect((await request(server).get(url('Beds/North.md'))).body.view).toBe('freeform');
  });
});
