import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Something to do while a file is being hashed: an app save landing at that moment. */
const during: { run: (() => void) | null } = { run: null };

/**
 * A drive whose file details don't show a change (a coarse clock, no file IDs): while `freeze`
 * names a file, its bigint stats are the ones first seen, whatever happens to it.
 */
const frozen: { path: string | null; stats: unknown; ino0: boolean } = { path: null, stats: null, ino0: false };

vi.mock('node:fs', async (load) => {
  const real = await load<typeof import('node:fs')>();
  const statSync = ((path: string, options?: { bigint?: boolean }) => {
    const stats = real.statSync(path, options as never) as unknown as Record<string, unknown>;
    if (!options?.bigint || path !== frozen.path) return stats;
    if (!frozen.stats) frozen.stats = frozen.ino0 ? Object.assign(Object.create(Object.getPrototypeOf(stats)), stats, { ino: 0n }) : stats;
    return frozen.stats;
  }) as typeof real.statSync;
  return { ...real, default: { ...real, statSync }, statSync };
});

vi.mock('../src/remote/manifest.js', async (load) => {
  const real = await load<typeof import('../src/remote/manifest.js')>();
  return {
    ...real,
    hashFile: async (abs: string) => {
      const hash = await real.hashFile(abs);
      const run = during.run;
      during.run = null;
      run?.();
      return hash;
    },
  };
});

const { createApp } = await import('../src/app.js');
const { normalizeConfig } = await import('../src/config.js');
const { Notebooks } = await import('../src/notebooks/runtime.js');
const { readNote, saveNote } = await import('../src/notes/notes.js');
const { trustworthy, COARSE_CLOCK_MS } = await import('../src/routes/sync.js');
const { utimesSync, statSync } = await import('node:fs');

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const DEVICE = { 'X-Sync-Device': 'Robin laptop', 'X-Sync-Protocol': '2' };
const NOTE = 'Plans/Spring planting.md';

let root: string;
let server: ReturnType<typeof createApp>;

beforeEach(() => {
  Object.assign(frozen, { path: null, stats: null, ino0: false });
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sync-race-')));
  root = join(base, 'Garden Journal');
  mkdirSync(join(root, 'Plans'), { recursive: true });
  mkdirSync(join(base, 'state'));
  writeFileSync(join(root, NOTE), '# Spring planting\n');
  const config = normalizeConfig({ notesRoot: root, history: false }, base);
  server = createApp(config, '1.2.3', { notebooks: new Notebooks(config, { stateDir: join(base, 'state'), home: base, log: () => undefined }) });
});

const onDisk = () => readFileSync(join(root, NOTE), 'utf8');
/** An app save, as the note and block routes make it: synchronous, checked against the note's hash. */
const appSave = () => {
  const note = readNote(root, NOTE);
  saveNote(root, NOTE, '# Spring planting\nSaved in the app\n', note.hash);
};

describe('an app save landing while a sync is checking the file', () => {
  it('is not overwritten by the upload: the upload is a conflict', async () => {
    during.run = appSave;
    const body = '# Spring planting\nFrom the laptop\n';
    const res = await request(server)
      .put(`/api/sync/file?path=${encodeURIComponent(NOTE)}`)
      .set(DEVICE)
      .set('Content-Type', 'application/octet-stream')
      .set('X-Base-Hash', sha('# Spring planting\n'))
      .set('X-Content-Hash', sha(body))
      .send(Buffer.from(body));
    expect(res.status).toBe(409);
    expect(onDisk()).toBe('# Spring planting\nSaved in the app\n');
  });

  it('is not deleted by a sync delete', async () => {
    during.run = appSave;
    const res = await request(server).delete(`/api/sync/file?path=${encodeURIComponent(NOTE)}`).set(DEVICE).set('X-Base-Hash', sha('# Spring planting\n'));
    expect(res.status).toBe(409);
    expect(onDisk()).toBe('# Spring planting\nSaved in the app\n');
  });

  it('still lets an upload through when nothing landed meanwhile', async () => {
    const body = '# Spring planting\nFrom the laptop\n';
    await request(server)
      .put(`/api/sync/file?path=${encodeURIComponent(NOTE)}`)
      .set(DEVICE)
      .set('Content-Type', 'application/octet-stream')
      .set('X-Base-Hash', sha('# Spring planting\n'))
      .set('X-Content-Hash', sha(body))
      .send(Buffer.from(body))
      .expect(200);
    expect(onDisk()).toBe(body);
  });
});

describe('a drive whose file details may not show a change', () => {
  const upload = (body: string) =>
    request(server)
      .put(`/api/sync/file?path=${encodeURIComponent(NOTE)}`)
      .set(DEVICE)
      .set('Content-Type', 'application/octet-stream')
      .set('X-Base-Hash', sha('# Spring planting\n'))
      .set('X-Content-Hash', sha(body))
      .send(Buffer.from(body));
  /** A same-size app save that the drive's details don't show. */
  const sameSizeSave = () => {
    const note = readNote(root, NOTE);
    saveNote(root, NOTE, '# Spring PLANTING\n', note.hash);
  };

  it('hashes again when the file changed in the last few seconds', async () => {
    frozen.path = join(root, NOTE);
    during.run = sameSizeSave;
    expect((await upload('# Spring planting\nFrom the laptop\n')).status).toBe(409);
    expect(onDisk()).toBe('# Spring PLANTING\n');
  });

  it('hashes again when the drive has no file IDs, however old the file', async () => {
    const old = new Date(Date.now() - 60_000);
    utimesSync(join(root, NOTE), old, old);
    Object.assign(frozen, { path: join(root, NOTE), ino0: true });
    during.run = sameSizeSave;
    expect((await upload('# Spring planting\nFrom the laptop\n')).status).toBe(409);
    expect(onDisk()).toBe('# Spring PLANTING\n');
  });

  it('trusts the details of a file with an ID, unchanged for a while', () => {
    const stats = statSync(join(root, NOTE), { bigint: true });
    const now = Number(stats.mtimeMs > stats.ctimeMs ? stats.mtimeMs : stats.ctimeMs);
    expect(trustworthy(stats, now + COARSE_CLOCK_MS + 1)).toBe(stats.ino !== 0n);
    expect(trustworthy(stats, now + 500)).toBe(false);
    expect(trustworthy(Object.assign(Object.create(Object.getPrototypeOf(stats)), stats, { ino: 0n }), now + 60_000)).toBe(false);
    // A file ID too big for a plain number keeps every digit.
    expect(typeof stats.ino).toBe('bigint');
  });
});
