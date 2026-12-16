import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import { MAX_AGE_MS, UsageMeter } from '../src/notebooks/usage.js';
import { Notebooks } from '../src/notebooks/runtime.js';

let base: string;
let root: string;
let history: string;

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'notebook-usage-')));
  root = join(base, 'Garden Journal');
  history = join(base, 'state', 'history.git');
  mkdirSync(join(root, 'Recipes'), { recursive: true });
  mkdirSync(join(root, 'attachments'));
  mkdirSync(history, { recursive: true });
  writeFileSync(join(root, 'Welcome.md'), 'x'.repeat(100));
  writeFileSync(join(root, 'Recipes', 'Tomato soup.md'), 'y'.repeat(50));
  writeFileSync(join(root, 'attachments', 'photo.jpg'), Buffer.alloc(1000));
  writeFileSync(join(history, 'pack'), Buffer.alloc(300));
});

afterEach(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

describe('measuring a notebook', () => {
  it('counts every file in its folder, and its history apart', async () => {
    const meter = new UsageMeter({ root: () => root, history: () => [history, null, join(base, 'nowhere')] });
    const u = await meter.measure();
    expect(u).toMatchObject({ files: 3, bytes: 1150, historyBytes: 300, elsewhere: [], partial: false });
  });

  it('stops at its budget of entries, counting folders as well as files', async () => {
    // Only folders at the top, and the files below them: a budget spent on folders reads no file.
    const top = join(base, 'Folders only');
    for (let i = 0; i < 30; i++) mkdirSync(join(top, `f${i}`), { recursive: true });
    writeFileSync(join(top, 'f0', 'note.md'), 'x');
    const u = await new UsageMeter({ root: () => top, history: () => [] }, Date.now, 10).measure();
    expect(u.partial).toBe(true);
    expect(u.files).toBe(0);
  });

  it('does not follow links out of the folder', async () => {
    try {
      symlinkSync(history, join(root, 'link'), 'junction');
    } catch {
      return;
    }
    const u = await new UsageMeter({ root: () => root, history: () => [] }).measure();
    expect(u.bytes).toBe(1150);
  });

  it('answers from the last measurement at once, and measures again in the background when it is a minute old', async () => {
    let now = 1_000_000;
    const meter = new UsageMeter({ root: () => root, history: () => [] }, () => now);
    expect(meter.latest()).toBeNull(); // the first starts now
    expect((await meter.settle(5000))?.files).toBe(3);
    writeFileSync(join(root, 'New.md'), 'z');
    expect(meter.latest()?.files).toBe(3);
    now += MAX_AGE_MS;
    expect(meter.latest()?.files).toBe(3); // still the old one, while the new one runs
    expect((await meter.settle(5000))?.files).toBe(4);
    // A change makes the next ask measure again at once.
    writeFileSync(join(root, 'Newer.md'), 'z');
    meter.changed();
    expect(meter.latest()?.files).toBe(4);
    expect((await meter.settle(5000))?.files).toBe(5);
  });

  it('is in the notebook list', async () => {
    const config = normalizeConfig({ notesRoot: root, history: false, historyGitDir: history }, base);
    const nbs = new Notebooks(config, { stateDir: join(base, 'state'), log: () => undefined });
    const app = createApp(config, '1', { notebooks: nbs });
    let res = await request(app).get('/api/notebooks').expect(200);
    // Measured in the background: on a slow machine the first answer may come without it.
    for (let i = 0; i < 50 && !res.body.notebooks[0].usage; i++) res = await request(app).get('/api/notebooks').expect(200);
    expect(res.body.notebooks[0].usage).toMatchObject({ files: 3, bytes: 1150, historyBytes: 300 });
    expect(JSON.stringify(res.body)).not.toContain(base);
    await nbs.closeAll();
  });
});
