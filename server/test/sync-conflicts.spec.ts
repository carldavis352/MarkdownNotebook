import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';

let root: string;
let server: ReturnType<typeof createApp>;
const COPY = 'Plans/Spring planting (conflict 2026-10-29 1530 Robin laptop).md';

beforeEach(() => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sync-conflicts-')));
  root = join(base, 'Garden Journal');
  mkdirSync(join(root, 'Plans'), { recursive: true });
  writeFileSync(join(root, 'Plans', 'Spring planting.md'), '# Spring planting\nTomatoes\nBeans\n');
  writeFileSync(join(root, COPY), '# Spring planting\nCherry tomatoes\nBeans\n');
  writeFileSync(join(root, 'Orphan (conflict from Drive 2026-01-31 14-05).md'), 'left alone');
  writeFileSync(join(root, 'Welcome.md'), '# Welcome\n');
  server = createApp(normalizeConfig({ notesRoot: root, history: false }, base), '1.2.3');
});

/** Resolve as the screen does: with the hashes the compare gave. */
const resolve = async (copy: unknown, keep: unknown) => {
  let hashes = { copyHash: 'a'.repeat(64), originalHash: null as string | null };
  if (typeof copy === 'string') {
    const cmp = await request(server).get(`/api/sync/conflicts/compare?copy=${encodeURIComponent(copy)}`);
    if (cmp.status === 200) hashes = { copyHash: cmp.body.copyHash, originalHash: cmp.body.originalHash };
  }
  return request(server).post('/api/sync/conflicts/resolve').send({ copy, keep, ...hashes });
};

describe('the conflicts screen', () => {
  it('lists every conflict copy with its original', async () => {
    const list = (await request(server).get('/api/sync/conflicts').expect(200)).body;
    expect(list.map((c: { copy: string }) => c.copy).sort()).toEqual(['Orphan (conflict from Drive 2026-01-31 14-05).md', COPY]);
    expect(list.find((c: { copy: string }) => c.copy === COPY)).toMatchObject({ original: 'Plans/Spring planting.md', originalExists: true });
    expect(list.find((c: { copy: string }) => c.copy.startsWith('Orphan'))).toMatchObject({ original: 'Orphan.md', originalExists: false });
  });

  it('compares a copy with its original line by line', async () => {
    const cmp = (await request(server).get(`/api/sync/conflicts/compare?copy=${encodeURIComponent(COPY)}`).expect(200)).body;
    expect(cmp).toMatchObject({ original: 'Plans/Spring planting.md', originalExists: true, text: true });
    expect(cmp.blocks).toEqual([{ same: ['# Spring planting'] }, { original: ['Tomatoes'], copy: ['Cherry tomatoes'] }, { same: ['Beans', ''] }]);
  });

  it('describes files that are not text rather than comparing them', async () => {
    writeFileSync(join(root, 'Plan.pdf'), Buffer.from([0x25, 0x50, 0, 1]));
    writeFileSync(join(root, 'Plan (conflict 2026-10-29 1530 Kit).pdf'), Buffer.from([0x25, 0x50, 0, 2, 3]));
    const cmp = (await request(server).get('/api/sync/conflicts/compare?copy=Plan%20(conflict%202026-10-29%201530%20Kit).pdf').expect(200)).body;
    expect(cmp).toMatchObject({ text: false, copySize: 5, originalSize: 4, blocks: [] });
  });

  it('keeps the current note, deleting the copy', async () => {
    expect((await resolve(COPY, 'original')).status).toBe(200);
    expect(existsSync(join(root, COPY))).toBe(false);
    expect(readFileSync(join(root, 'Plans', 'Spring planting.md'), 'utf8')).toContain('Tomatoes');
  });

  it('keeps the copy, which replaces the note', async () => {
    expect((await resolve(COPY, 'copy')).status).toBe(200);
    expect(existsSync(join(root, COPY))).toBe(false);
    expect(readFileSync(join(root, 'Plans', 'Spring planting.md'), 'utf8')).toContain('Cherry tomatoes');
  });

  it('keeps an orphaned copy as the note', async () => {
    expect((await resolve('Orphan (conflict from Drive 2026-01-31 14-05).md', 'original')).status).toBe(404);
    expect((await resolve('Orphan (conflict from Drive 2026-01-31 14-05).md', 'copy')).status).toBe(200);
    expect(readFileSync(join(root, 'Orphan.md'), 'utf8')).toBe('left alone');
  });

  it('refuses when either changed since they were compared', async () => {
    const cmp = (await request(server).get(`/api/sync/conflicts/compare?copy=${encodeURIComponent(COPY)}`).expect(200)).body;
    writeFileSync(join(root, 'Plans', 'Spring planting.md'), 'edited meanwhile\n');
    await request(server).post('/api/sync/conflicts/resolve').send({ copy: COPY, keep: 'copy', copyHash: cmp.copyHash, originalHash: cmp.originalHash }).expect(409);
    expect(readFileSync(join(root, 'Plans', 'Spring planting.md'), 'utf8')).toBe('edited meanwhile\n');
    await request(server).post('/api/sync/conflicts/resolve').send({ copy: COPY, keep: 'copy' }).expect(400);
  });

  it('refuses copies of files that never sync', async () => {
    mkdirSync(join(root, '.obsidian', 'plugins', 'p'), { recursive: true });
    const copy = '.obsidian/plugins/p/main (conflict 2026-10-29 1530 Kit).js';
    writeFileSync(join(root, copy), 'x');
    await request(server).get(`/api/sync/conflicts/compare?copy=${encodeURIComponent(copy)}`).expect(403);
  });

  it('refuses anything but a conflict copy in the notebook', async () => {
    expect((await resolve('Welcome.md', 'copy')).status).toBe(400);
    expect((await resolve('../x (conflict 2026-10-29 1530).md', 'copy')).status).toBe(400);
    expect((await resolve(COPY, 'both')).status).toBe(400);
    expect((await resolve(42, 'copy')).status).toBe(400);
    await request(server).get('/api/sync/conflicts/compare?copy=..%2Fx%20(conflict%202026-10-29%201530).md').expect(400);
    await request(server).post('/api/sync/conflicts/resolve').set('Content-Type', 'text/plain').send('x').expect(415);
    // Another website's page can't settle one.
    await request(server).post('/api/sync/conflicts/resolve').set('Origin', 'https://example.com').send({ copy: COPY, keep: 'copy' }).expect(403);
    expect(existsSync(join(root, COPY))).toBe(true);
  });
});
