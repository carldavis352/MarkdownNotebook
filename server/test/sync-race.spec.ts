import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Something to do while a file is being hashed: an app save landing at that moment. */
const during: { run: (() => void) | null } = { run: null };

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

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const DEVICE = { 'X-Sync-Device': 'Robin laptop', 'X-Sync-Protocol': '2' };
const NOTE = 'Plans/Spring planting.md';

let root: string;
let server: ReturnType<typeof createApp>;

beforeEach(() => {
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
