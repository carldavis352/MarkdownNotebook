import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig, type Config } from '../src/config.js';
import { Exclusions } from '../src/drive/local.js';
import { checkExcludes, readEntries } from '../src/notebooks/registry.js';
import { Notebooks, type Notebook } from '../src/notebooks/runtime.js';

let base: string;
let home: string;
let state: string;
let defaultRoot: string;
/** Histories started and not yet closed. */
const live = new Set<string>();

beforeEach(() => {
  live.clear();
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'notebook-settings-')));
  home = join(base, 'home');
  state = join(base, 'state');
  defaultRoot = join(home, 'Notes');
  for (const dir of [state, defaultRoot, join(home, 'Garden Journal')]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(defaultRoot, 'Welcome.md'), '# Welcome\n');
});

afterEach(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

const config = (raw: Record<string, unknown> = {}): Config => normalizeConfig({ notesRoot: defaultRoot, notebookRoots: [home], history: false, ...raw }, base);

function setup(cfg = config(), historyStarts: string[] = []) {
  const nbs = new Notebooks(cfg, {
    stateDir: state,
    home,
    log: () => undefined,
    services: {
      history: (nb: Notebook) => {
        historyStarts.push(nb.id);
        live.add(nb.id + historyStarts.length);
        const key = nb.id + historyStarts.length;
        return {
          close: async () => {
            await new Promise((r) => setTimeout(r, 5));
            live.delete(key);
          },
          record: () => undefined,
          status: () => ({ state: 'ready', message: null, lastCommit: null, lastBackup: null, backupError: null, warning: null }),
          available: true,
        } as never;
      },
    },
  });
  if (!nbs.get('garden-journal')) nbs.add({ name: 'Garden Journal', root: join(home, 'Garden Journal') });
  return { nbs, app: createApp(cfg, '1', { notebooks: nbs }) };
}

const post = (app: ReturnType<typeof createApp>, id: string, body: unknown) =>
  request(app).post(`/api/notebooks/${id}/config`).set('Content-Type', 'application/json').send(JSON.stringify(body));

describe('notebook settings', () => {
  it("show each notebook's settings and config.json's", async () => {
    const { app } = setup(config({ dailyFolder: 'Journal' }));
    const res = await request(app).get('/api/notebooks/garden-journal/config').expect(200);
    expect(res.body).toEqual({
      settings: { history: false, dailyFolder: 'Journal', templatesFolder: 'Templates', attachmentsDir: 'attachments', syncExclude: [], ai: null },
      defaults: { history: false, dailyFolder: 'Journal', templatesFolder: 'Templates', attachmentsDir: 'attachments', syncExclude: [], ai: null },
      editable: true,
    });
    await request(app).get('/api/notebooks/nope/config').expect(404);
  });

  it('are saved in notebooks.json and used at once', async () => {
    const { app } = setup();
    const res = await post(app, 'garden-journal', { dailyFolder: 'Journal/Daily', templatesFolder: 'Stencils', attachmentsDir: 'files', syncExclude: ['Private/**', ' *.tmp ', '', 'Private/**'] }).expect(200);
    expect(res.body.settings).toMatchObject({ dailyFolder: 'Journal/Daily', templatesFolder: 'Stencils', attachmentsDir: 'files', syncExclude: ['Private/**', '*.tmp'] });
    expect(readEntries(state).find((e) => e.id === 'garden-journal')).toMatchObject({ dailyFolder: 'Journal/Daily', syncExclude: ['Private/**', '*.tmp'] });
    const live = await request(app).get('/api/notebooks/garden-journal/settings').expect(200);
    expect(live.body).toMatchObject({ dailyFolder: 'Journal/Daily', templatesFolder: 'Stencils', attachmentsDir: 'files' });
    // Another notebook is not changed.
    expect((await request(app).get('/api/settings').expect(200)).body.dailyFolder).toBe('Daily');
    await post(app, 'garden-journal', { attachmentsDir: 'files' }).expect(200);
  });

  it("can be config.json's notebook's own too, kept only where they differ", async () => {
    const { app, nbs } = setup();
    await post(app, 'default', { dailyFolder: 'Days' }).expect(200);
    expect((await request(app).get('/api/settings').expect(200)).body.dailyFolder).toBe('Days');
    expect(readEntries(state).find((e) => e.id === 'default')).toMatchObject({ id: 'default', dailyFolder: 'Days' });
    await post(app, 'default', { dailyFolder: 'Daily' }).expect(200);
    expect(readEntries(state).find((e) => e.id === 'default')).toBeUndefined();
    // A restart reads them back.
    await post(app, 'default', { templatesFolder: 'Forms' }).expect(200);
    await nbs.closeAll();
    const again = setup();
    expect(again.nbs.default.config.templatesFolder).toBe('Forms');
  });

  it('turn history on and off with the same per-computer switch as the History panel', async () => {
    const starts: string[] = [];
    const { app } = setup(config(), starts);
    await request(app).get('/api/notebooks/garden-journal/tree').expect(200);
    expect(starts).toEqual([]);
    await post(app, 'garden-journal', { history: true }).expect(200);
    expect(starts).toEqual(['garden-journal']);
    // One setting: the panel's switch sees it, and its file holds it (not notebooks.json).
    expect((await request(app).get('/api/notebooks/garden-journal/history').expect(200)).body.enabled).toBe(true);
    expect(JSON.parse(readFileSync(join(state, 'notebook-state', 'garden-journal', 'history-enabled.json'), 'utf8'))).toEqual({ enabled: true });
    expect(readEntries(state).find((e) => e.id === 'garden-journal')?.history).toBeUndefined();
    await request(app).put('/api/notebooks/garden-journal/history').set('Content-Type', 'application/json').send('{"enabled":false}').expect(200);
    expect((await request(app).get('/api/notebooks/garden-journal/config').expect(200)).body.settings.history).toBe(false);
  });

  it('turn history on and off one at a time when asked at once', async () => {
    const starts: string[] = [];
    const { app } = setup(config(), starts);
    await request(app).get('/api/notebooks/garden-journal/tree').expect(200);
    const asks = [false, true, false, true, false, true].map((history) => post(app, 'garden-journal', { history }).then((r) => r.status));
    expect(await Promise.all(asks)).toEqual([200, 200, 200, 200, 200, 200]);
    // Started once per real change to on, and never two at once.
    expect(starts.length).toBe(3);
    expect(live.size).toBe(1);
    expect((await request(app).get('/api/notebooks/garden-journal/config').expect(200)).body.settings.history).toBe(true);
  });

  it('end as the last request said, with the History panel switching at the same time', async () => {
    const { app, nbs } = setup(config(), []);
    await request(app).get('/api/notebooks/garden-journal/tree').expect(200);
    const nb = nbs.get('garden-journal')!;
    // In the order the requests arrive: dialog saves and History panel switches, none awaited.
    for (const last of [false, true, false, true]) {
      const asks = [
        nbs.updateSettings('garden-journal', { history: !last, dailyFolder: 'Journal' }),
        nb.setHistoryEnabled(last),
        nbs.updateSettings('garden-journal', { history: !last }),
        nb.setHistoryEnabled(!last),
        nbs.updateSettings('garden-journal', { history: last }),
      ];
      await Promise.all(asks);
      expect(nb.historyEnabled).toBe(last);
      expect(live.size).toBe(last ? 1 : 0);
      expect((await request(app).get('/api/notebooks/garden-journal/config').expect(200)).body.settings.history).toBe(last);
    }
  });

  it('are checked as config.json is, and nothing is saved when one is wrong', async () => {
    const { app } = setup();
    for (const bad of [
      { dailyFolder: '../outside' },
      { dailyFolder: 'C:\\Notes' },
      { dailyFolder: '.git' },
      { templatesFolder: 'con' },
      { attachmentsDir: '' },
      { attachmentsDir: 'a//b' },
      { history: 'yes' },
      { syncExclude: 'Private' },
      { syncExclude: ['../x'] },
      { syncExclude: Array.from({ length: 101 }, (_, i) => `f${i}`) },
      { colour: 'blue' },
      { dailyFolder: 'Fine', templatesFolder: 'nul' },
    ]) {
      await post(app, 'garden-journal', bad).expect(400);
    }
    expect((await request(app).get('/api/notebooks/garden-journal/config').expect(200)).body.settings.dailyFolder).toBe('Daily');
    await request(app).post('/api/notebooks/garden-journal/config').set('Content-Type', 'text/plain').send('{}').expect(415);
    await request(app).post('/api/notebooks/garden-journal/config').set('Origin', 'https://example.com').set('Content-Type', 'application/json').send('{"dailyFolder":"x"}').expect(403);
  });

  it('take a not-synced list in config.json too, and leave those files out of Google Drive sync', () => {
    expect(config({ syncExclude: ['Private/**'] }).syncExclude).toEqual(['Private/**']);
    expect(() => config({ syncExclude: 'Private' })).toThrow(/syncExclude/);
    let list = ['Private/**'];
    const ex = new Exclusions([], defaultRoot, [], () => list);
    expect(ex.excluded('Private/diary.md')).toBe(true);
    expect(ex.excluded('Public/diary.md')).toBe(false);
    list = [];
    expect(ex.excluded('Private/diary.md')).toBe(false);
    expect(checkExcludes(['a\u0000b']).list).toBeNull();
  });
});
