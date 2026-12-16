import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig, type Config } from '../src/config.js';
import { History } from '../src/history/history.js';
import { HISTORY_CHOICE_FILE, readHistoryChoice } from '../src/history/switch.js';
import { Notebooks, type Notebook } from '../src/notebooks/runtime.js';

const hasGit = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

let base: string;
let root: string;
let state: string;
let nbs: Notebooks | null = null;

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'history-switch-')));
  root = join(base, 'Garden Journal');
  state = join(base, 'state');
  mkdirSync(root, { recursive: true });
  mkdirSync(state);
  writeFileSync(join(root, 'Welcome.md'), '# Welcome\n');
});

afterEach(async () => {
  await nbs?.closeAll();
  nbs = null;
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
});

const config = (raw: Record<string, unknown> = {}): Config => normalizeConfig({ notesRoot: root, notebookRoots: [base], ...raw }, base);

function start(cfg = config(), stateDir: string | null = state) {
  const made: History[] = [];
  nbs = new Notebooks(cfg, {
    stateDir,
    log: () => undefined,
    services: {
      history: (nb: Notebook) => {
        const h = new History({ gitDir: join(state, 'history.git'), workTree: nb.config.notesRoot!, stateDir: state, backupPath: null, quietMs: 50, log: () => undefined });
        made.push(h);
        return h;
      },
    },
  });
  return { app: createApp(cfg, '1', { notebooks: nbs }), made };
}

const put = (app: ReturnType<typeof createApp>, body: unknown) => request(app).put('/api/history').set('Content-Type', 'application/json').send(JSON.stringify(body));

describe('the settings', () => {
  it('take historyBackupMinutes: whole minutes from 1 to a week, 60 by default', () => {
    expect(config().historyBackupMinutes).toBe(60);
    expect(config({ historyBackupMinutes: 5 }).historyBackupMinutes).toBe(5);
    for (const bad of [0, -1, 1.5, '5', 10_081]) expect(() => config({ historyBackupMinutes: bad }), String(bad)).toThrow(/historyBackupMinutes/);
  });
});

describe('the choice file', () => {
  it('is read as true, false, or no choice (missing or unreadable)', () => {
    expect(readHistoryChoice(null)).toBeNull();
    expect(readHistoryChoice(state)).toBeNull();
    writeFileSync(join(state, HISTORY_CHOICE_FILE), '﻿{ "enabled": false }');
    expect(readHistoryChoice(state)).toBe(false);
    writeFileSync(join(state, HISTORY_CHOICE_FILE), '{ "enabled": "no" }');
    expect(readHistoryChoice(state)).toBeNull();
    writeFileSync(join(state, HISTORY_CHOICE_FILE), 'not json');
    expect(readHistoryChoice(state)).toBeNull();
  });
});

describe.skipIf(!hasGit)('turning version history on or off on this computer', () => {
  it('stops saving versions, keeps the repository, and remembers the choice across a restart', async () => {
    const { app, made } = start();
    await made[0]!.ready;
    const on = await request(app).get('/api/history').expect(200);
    expect(on.body).toMatchObject({ state: 'ready', enabled: true, switchable: true });

    const off = await put(app, { enabled: false }).expect(200);
    expect(off.body).toMatchObject({ state: 'off', enabled: false, message: 'Version history is turned off on this computer.' });
    expect(JSON.parse(readFileSync(join(state, HISTORY_CHOICE_FILE), 'utf8'))).toEqual({ enabled: false });
    expect(existsSync(join(state, 'history.git', 'HEAD'))).toBe(true);
    await request(app).get('/api/history/deleted').expect(503);
    expect((await request(app).get('/api/health').expect(200)).body.history.state).toBe('off');
    expect((await request(app).get('/api/notebooks').expect(200)).body.notebooks[0].history).toBe(false);

    // A restart keeps it off, though config.json says on.
    await nbs!.closeAll();
    const again = start();
    expect(again.made).toHaveLength(0);
    expect((await request(again.app).get('/api/history').expect(200)).body).toMatchObject({ state: 'off', enabled: false });

    // On again: history carries on in the same repository.
    const back = await put(again.app, { enabled: true }).expect(200);
    expect(back.body.enabled).toBe(true);
    expect(again.made).toHaveLength(1);
    await again.made[0]!.ready;
    expect((await request(again.app).get('/api/history').expect(200)).body.state).toBe('ready');
    expect(readHistoryChoice(state)).toBe(true);
  });

  it('saves what is pending before it stops', async () => {
    const { app, made } = start();
    const h = made[0]!;
    await h.ready;
    const { hash } = (await request(app).get('/api/notes/Welcome.md').expect(200)).body as { hash: string };
    await request(app).put('/api/notes/Welcome.md').set('Content-Type', 'application/json').send({ content: '# Welcome back\n', baseHash: hash }).expect(200);
    await put(app, { enabled: false }).expect(200);
    const files = execFileSync('git', [`--git-dir=${join(state, 'history.git')}`, 'log', '--format=%s'], { encoding: 'utf8' });
    expect(files).toContain('Change Welcome.md');
  });

  it('can be turned on from the app though config.json says off', async () => {
    const { app, made } = start(config({ history: false }));
    expect((await request(app).get('/api/history').expect(200)).body).toMatchObject({ state: 'off', enabled: false });
    await put(app, { enabled: true }).expect(200);
    expect(made).toHaveLength(1);
  });
});

describe('the switch', () => {
  it('takes only JSON with true or false, and not from other websites', async () => {
    const { app } = start(config({ history: false }));
    await request(app).put('/api/history').set('Content-Type', 'text/plain').send('{"enabled":true}').expect(415);
    await put(app, { enabled: 'yes' }).expect(400);
    await put(app, {}).expect(400);
    await request(app).put('/api/history').set('Origin', 'https://example.com').set('Content-Type', 'application/json').send('{"enabled":true}').expect(403);
    expect(readHistoryChoice(state)).toBeNull();
  });

  it('is not offered without a state folder', async () => {
    const { app } = start(config({ history: false }), null);
    expect((await request(app).get('/api/history').expect(200)).body).toMatchObject({ enabled: false, switchable: false });
    await put(app, { enabled: true }).expect(400);
  });
});
