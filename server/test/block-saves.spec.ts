import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import { blockCount, parseBlocks } from '../src/notes/blocks.js';
import { hashOf } from '../src/notes/notes.js';
import { bestTime, timeLimit } from './timing.js';

const BOARD = '---\ntitle: Bed board\n---\n# Bed board\n\n<!-- block 2 -->\n\n## North\n\n<!-- block 3 -->\n\n## South\n';

let root: string;
let server: ReturnType<typeof createApp>;

beforeEach(() => {
  const base = mkdtempSync(join(tmpdir(), 'notebook-blocks-'));
  root = join(base, 'Garden Journal');
  mkdirSync(join(root, 'Plans'), { recursive: true });
  writeFileSync(join(root, 'Plans', 'Bed board.md'), BOARD);
  server = createApp(normalizeConfig({ notesRoot: root }, base), '1.2.3');
});

const url = (path: string) => `/api/blocks/${path.split('/').map(encodeURIComponent).join('/')}`;
const NOTE = 'Plans/Bed board.md';
const onDisk = () => readFileSync(join(root, 'Plans', 'Bed board.md'), 'utf8');
const save = (index: number, content: string, base: string) => request(server).put(url(NOTE)).send({ index, content, base });

describe('reading blocks on the server', () => {
  it('finds the same blocks as the Blocks view, without the blank lines around markers', () => {
    expect(parseBlocks(BOARD).map((b) => b.content)).toEqual(['# Bed board', '## North', '## South\n']);
    expect(parseBlocks('a\r\n\r\n<!-- block 2 -->\r\n\r\nb').map((b) => b.content)).toEqual(['a', 'b']);
    expect(parseBlocks('```\n<!-- block 2 -->\n```').length).toBe(1);
    expect(parseBlocks('').map((b) => b.content)).toEqual(['']);
    for (const b of parseBlocks(BOARD)) expect(BOARD.slice(b.start, b.end)).toBe(b.content);
  });

  it('reads 100 KB+ notes built to be slow in linear time', () => {
    const inputs = ['<!-- block 2 -->\n'.repeat(20_000), '<!-- block '.repeat(20_000), '```\n'.repeat(40_000), `---\n${'a: b\n'.repeat(40_000)}`, '\n'.repeat(200_000), `<!-- block ${'9'.repeat(150_000)} -->${' '.repeat(50_000)}x`];
    for (const text of inputs) expect(bestTime(() => blockCount(text))).toBeLessThan(timeLimit());
  });
});

describe('saving one block', () => {
  it('puts the block back in place and answers with the whole note', async () => {
    const res = await save(1, '## North bed\n\n- [ ] Sow peas', '## North').expect(200);
    const want = BOARD.replace('## North\n', '## North bed\n\n- [ ] Sow peas\n');
    expect(onDisk()).toBe(want);
    expect(res.body).toMatchObject({ path: NOTE, content: want, hash: hashOf(want) });
  });

  it('keeps a change made elsewhere to another block, or to the frontmatter', async () => {
    const outside = BOARD.replace('## South', '## South (sown)').replace('title: Bed board', 'title: Beds');
    writeFileSync(join(root, 'Plans', 'Bed board.md'), outside);
    const res = await save(1, '## North bed', '## North').expect(200);
    expect(onDisk()).toBe(outside.replace('## North\n', '## North bed\n'));
    expect(res.body.content).toBe(onDisk());
  });

  it('refuses when the same block changed elsewhere, with the file as it is', async () => {
    writeFileSync(join(root, 'Plans', 'Bed board.md'), BOARD.replace('## North', '## North (theirs)'));
    const res = await save(1, '## North (mine)', '## North').expect(409);
    expect(res.body).toMatchObject({ code: 'CONFLICT', hash: hashOf(onDisk()) });
    expect(onDisk()).toContain('## North (theirs)');
  });

  it('refuses a block that is gone, and accepts a save that changes nothing whatever its base', async () => {
    expect((await save(5, 'x', '').expect(409)).body.code).toBe('CONFLICT');
    await save(1, '## North', 'something else').expect(200);
    expect(onDisk()).toBe(BOARD);
  });

  it('checks what it is sent, and the path', async () => {
    await request(server).put(url(NOTE)).send({ index: '1', content: 'x', base: '## North' }).expect(400);
    await request(server).put(url(NOTE)).send({ index: -1, content: 'x', base: '## North' }).expect(400);
    await request(server).put(url(NOTE)).send({ index: 1.5, content: 'x', base: '## North' }).expect(400);
    await request(server).put(url(NOTE)).send({ index: 1, base: '## North' }).expect(400);
    await request(server).put(url(NOTE)).send({ index: 1, content: 'x' }).expect(400);
    await request(server).put(url('Plans/Missing.md')).send({ index: 0, content: 'x', base: '' }).expect(404);
    await request(server).put('/api/blocks/..%2Foutside.md').send({ index: 0, content: 'x', base: '' }).expect(400);
    await request(server).put(url('Plans/../../outside.md')).send({ index: 0, content: 'x', base: '' }).expect((r) => expect(r.status).toBeGreaterThanOrEqual(400));
  });

  it('loses nothing when edits to different blocks arrive together', async () => {
    const results = await Promise.all([save(0, '# Beds', '# Bed board'), save(1, '## North bed', '## North'), save(2, '## South bed\n', '## South\n')]);
    for (const r of results) expect(r.status).toBe(200);
    expect(onDisk()).toBe('---\ntitle: Bed board\n---\n# Beds\n\n<!-- block 2 -->\n\n## North bed\n\n<!-- block 3 -->\n\n## South bed\n');
  });

  it('lets only one of two edits to the same block through', async () => {
    const results = await Promise.all([save(1, '## North (one)', '## North'), save(1, '## North (two)', '## North')]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = results.find((r) => r.status === 200)!.body.content as string;
    expect(onDisk()).toBe(winner);
    expect(onDisk().match(/## North \((one|two)\)/g)).toHaveLength(1);
  });

  it('keeps Windows line endings around the block', async () => {
    const crlf = 'One\r\n\r\n<!-- block 2 -->\r\n\r\nTwo\r\n';
    writeFileSync(join(root, 'Plans', 'Bed board.md'), crlf);
    await save(1, 'Two\r\nand more\r\n', 'Two\r\n').expect(200);
    expect(onDisk()).toBe('One\r\n\r\n<!-- block 2 -->\r\n\r\nTwo\r\nand more\r\n');
  });

  it('is refused cross-site like every other change', async () => {
    await request(server).put(url(NOTE)).set('Origin', 'https://example.com').send({ index: 1, content: 'x', base: '## North' }).expect(403);
    expect(onDisk()).toBe(BOARD);
  });
});

describe('a block save changes only its block', () => {
  it('refuses text that would add a marker, or reach past its block', async () => {
    const evil = await save(0, '# Beds\n\n<!-- block 9 -->\n\nEVIL\n```', '# Bed board').expect(400);
    expect(evil.body.code).toBe('BAD_REQUEST');
    await save(1, '## North\n\n<!-- block 3 -->\n\nmore', '## North').expect(400);
    expect(onDisk()).toBe(BOARD);
  });

  it('refuses block 1 text that would make frontmatter', async () => {
    writeFileSync(join(root, 'Plans', 'Bed board.md'), 'Top\n\n<!-- block 2 -->\n\nTwo\n');
    await save(0, '---\ntitle: Sneaky\n---\nTop', 'Top').expect(400);
    expect(onDisk()).toBe('Top\n\n<!-- block 2 -->\n\nTwo\n');
  });

  it('puts text in an empty block next to a marker without running into it', async () => {
    writeFileSync(join(root, 'Plans', 'Bed board.md'), 'One\n\n<!-- block 2 -->\n<!-- block 3 -->\n\nThree');
    await save(1, 'X', '').expect(200);
    expect(parseBlocks(onDisk()).map((b) => b.content)).toEqual(['One', 'X', 'Three']);
    expect(onDisk()).toBe('One\n\n<!-- block 2 -->\nX\n\n<!-- block 3 -->\n\nThree');
    // A note ending in a marker.
    writeFileSync(join(root, 'Plans', 'Bed board.md'), 'One\r\n\r\n<!-- block 2 -->');
    await save(1, 'Two', '').expect(200);
    expect(onDisk()).toBe('One\r\n\r\n<!-- block 2 -->\r\n\r\nTwo');
    // Frontmatter with nothing after it.
    writeFileSync(join(root, 'Plans', 'Bed board.md'), '---\ntitle: T\n---');
    await save(0, 'Body', '').expect(200);
    expect(onDisk()).toBe('---\ntitle: T\n---\nBody');
  });
});
