import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig, type Config } from '../src/config.js';
import { applyLayout, checkAiRules, defaultTemplatesFolder, missingFromLayout, RECOMMENDED_AI } from '../src/notebooks/layout.js';
import { entriesFrom, readEntries } from '../src/notebooks/registry.js';
import { Notebooks } from '../src/notebooks/runtime.js';

let base: string;
let home: string;
let state: string;
let defaultRoot: string;

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'notebook-layout-')));
  home = join(base, 'home');
  state = join(base, 'state');
  defaultRoot = join(home, 'Notes');
  for (const dir of [state, defaultRoot]) mkdirSync(dir, { recursive: true });
});

afterEach(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

const config = (raw: Record<string, unknown> = {}): Config => normalizeConfig({ notesRoot: defaultRoot, notebookRoots: [home], history: false, ...raw }, base);

function setup(cfg = config()) {
  const nbs = new Notebooks(cfg, { stateDir: state, home, log: () => undefined, services: {} });
  return { nbs, app: createApp(cfg, '1', { notebooks: nbs }) };
}

const post = (app: ReturnType<typeof createApp>, url: string, body: unknown) => request(app).post(url).set('Content-Type', 'application/json').send(JSON.stringify(body));

describe('the recommended layout', () => {
  it('makes the five folders and two starter templates in an empty notebook', () => {
    const made = applyLayout(defaultRoot);
    expect(made).toEqual(['Atlas/', 'Calendar/', 'Efforts/', 'AIOS/', 'private/', 'AIOS/templates/Daily.md', 'AIOS/templates/Effort.md']);
    expect(readdirSync(defaultRoot).sort()).toEqual(['AIOS', 'Atlas', 'Calendar', 'Efforts', 'private']);
    expect(readFileSync(join(defaultRoot, 'AIOS/templates/Daily.md'), 'utf8')).toContain('{{date}}');
    expect(missingFromLayout(defaultRoot)).toEqual([]);
    expect(applyLayout(defaultRoot)).toEqual([]);
  });

  it('never changes what a notebook has, and uses its folders in their own letter case', () => {
    mkdirSync(join(defaultRoot, 'atlas'));
    mkdirSync(join(defaultRoot, 'Private'));
    mkdirSync(join(defaultRoot, 'AIOS', 'templates'), { recursive: true });
    writeFileSync(join(defaultRoot, 'AIOS', 'templates', 'Daily.md'), 'my own daily');
    writeFileSync(join(defaultRoot, 'Welcome.md'), 'hello');
    expect(missingFromLayout(defaultRoot)).toEqual(['Calendar/', 'Efforts/']);
    expect(applyLayout(defaultRoot)).toEqual(['Calendar/', 'Efforts/']);
    expect(readFileSync(join(defaultRoot, 'AIOS', 'templates', 'Daily.md'), 'utf8')).toBe('my own daily');
    expect(existsSync(join(defaultRoot, 'AIOS', 'templates', 'Effort.md'))).toBe(false);
    expect(readFileSync(join(defaultRoot, 'Welcome.md'), 'utf8')).toBe('hello');
    expect(readdirSync(defaultRoot).filter((n) => n.toLowerCase() === 'atlas')).toEqual(['atlas']);
  });

  it('takes AIOS/templates for templates only when no setting chooses and there is no Templates folder', () => {
    expect(defaultTemplatesFolder(defaultRoot, 'Templates', false)).toBe('Templates');
    mkdirSync(join(defaultRoot, 'AIOS', 'templates'), { recursive: true });
    expect(defaultTemplatesFolder(defaultRoot, 'Templates', false)).toBe('AIOS/templates');
    expect(defaultTemplatesFolder(defaultRoot, 'Templates', true)).toBe('Templates');
    mkdirSync(join(defaultRoot, 'Templates'));
    expect(defaultTemplatesFolder(defaultRoot, 'Templates', false)).toBe('Templates');
  });

  it('checks AI access rules, and refuses the private folder in them', () => {
    expect(checkAiRules({ read: ['/Atlas/', 'atlas', 'Calendar'], write: [] })).toEqual({ read: ['Atlas', 'Calendar'], write: [] });
    expect(() => checkAiRules({ read: ['../Atlas'] })).toThrow(/can't be used/);
    expect(() => checkAiRules({ write: ['Private'] })).toThrow(/private folder/);
    expect(() => checkAiRules({ read: 'Atlas' })).toThrow(/list of folders/);
    expect(() => checkAiRules({ read: [], more: [] })).toThrow(/no setting "more"/);
    expect(() => checkAiRules({ read: ['A\\B'] })).toThrow(/with \/ between/);
    // A notebook whose rules can't be read lets AI apps reach nothing, and is still served.
    const [entry] = entriesFrom({ notebooks: [{ id: 'default', name: 'Notes', ai: { read: 'all' } }] });
    expect(entry!.ai).toEqual({ read: [], write: [] });
  });
});

describe('the recommended layout in the app', () => {
  it('starts a new notebook with it: folders, templates, daily notes in Calendar, and the AI rules', async () => {
    const { app } = setup();
    const check = await post(app, '/api/notebooks/check', { name: 'Garden Journal' }).expect(200);
    expect(check.body).toMatchObject({ create: true, empty: true });
    await post(app, '/api/notebooks', { name: 'Garden Journal', layout: true }).expect(201);
    const root = join(state, 'notebooks', 'Garden Journal');
    expect(readdirSync(root).sort()).toEqual(['AIOS', 'Atlas', 'Calendar', 'Efforts', 'private']);
    const res = await request(app).get('/api/notebooks/garden-journal/config').expect(200);
    expect(res.body.settings).toMatchObject({ dailyFolder: 'Calendar', templatesFolder: 'AIOS/templates', ai: RECOMMENDED_AI });
    expect(readEntries(state).find((e) => e.id === 'garden-journal')).toMatchObject({ dailyFolder: 'Calendar', ai: RECOMMENDED_AI });
    // Today's note goes in Calendar, from the starter template.
    const today = await post(app, '/api/notebooks/garden-journal/daily', { date: '2026-03-14' }).expect(201);
    expect(today.body.note.path).toBe('Calendar/2026-03-14.md');
    expect(today.body.note.content).toContain('# 2026-03-14');
    const templates = await request(app).get('/api/notebooks/garden-journal/templates').expect(200);
    expect(JSON.stringify(templates.body)).toContain('Effort');
  });

  it('is refused for a folder that has notes, and leaves a notebook without it as before', async () => {
    mkdirSync(join(home, 'Acme Co'));
    writeFileSync(join(home, 'Acme Co', 'Plan.md'), 'plan');
    const { app } = setup();
    expect((await post(app, '/api/notebooks/check', { name: 'Acme Co', root: join(home, 'Acme Co') })).body.empty).toBe(false);
    const refused = await post(app, '/api/notebooks', { name: 'Acme Co', root: join(home, 'Acme Co'), layout: true }).expect(400);
    expect(refused.body.error).toContain('new, empty notebook');
    expect(readEntries(state)).toEqual([]);
    await post(app, '/api/notebooks', { name: 'Acme Co', root: join(home, 'Acme Co') }).expect(201);
    expect(readdirSync(join(home, 'Acme Co'))).toEqual(['Plan.md']);
    const res = await request(app).get('/api/notebooks/acme-co/config').expect(200);
    expect(res.body.settings).toMatchObject({ dailyFolder: 'Daily', templatesFolder: 'Templates', ai: null });
  });

  it('adds missing folders to an existing notebook without touching its files or settings', async () => {
    writeFileSync(join(defaultRoot, 'Welcome.md'), 'hello');
    mkdirSync(join(defaultRoot, 'Daily'));
    const { app } = setup();
    let res = await request(app).get('/api/notebooks/default/layout').expect(200);
    expect(res.body).toEqual({ empty: false, missing: ['Atlas/', 'Calendar/', 'Efforts/', 'AIOS/', 'private/', 'AIOS/templates/Daily.md', 'AIOS/templates/Effort.md'] });
    await post(app, '/api/notebooks/default/layout', { settings: true }).expect(400);
    res = await post(app, '/api/notebooks/default/layout', {}).expect(200);
    expect(res.body).toMatchObject({ settings: false, missing: [], empty: false });
    expect(res.body.made).toHaveLength(7);
    expect(readFileSync(join(defaultRoot, 'Welcome.md'), 'utf8')).toBe('hello');
    const settings = (await request(app).get('/api/notebooks/default/config').expect(200)).body.settings;
    // Daily notes stay where they were; templates now come from AIOS/templates, which it has and no Templates.
    expect(settings).toMatchObject({ dailyFolder: 'Daily', templatesFolder: 'AIOS/templates', ai: null });
    expect(readEntries(state)).toEqual([]);
    await post(app, '/api/notebooks/default/layout', { nope: 1 }).expect(400);
    await request(app).post('/api/notebooks/default/layout').set('Content-Type', 'text/plain').send('{}').expect(415);
  });

  it('sets up an empty notebook on first run, settings included', async () => {
    const { app } = setup();
    expect((await request(app).get('/api/notebooks/default/layout').expect(200)).body.empty).toBe(true);
    const res = await post(app, '/api/notebooks/default/layout', { settings: true }).expect(200);
    expect(res.body.settings).toBe(true);
    const settings = (await request(app).get('/api/notebooks/default/config').expect(200)).body.settings;
    expect(settings).toMatchObject({ dailyFolder: 'Calendar', templatesFolder: 'AIOS/templates', ai: RECOMMENDED_AI });
    expect(readEntries(state)[0]).toMatchObject({ id: 'default', ai: RECOMMENDED_AI });
  });

  it('lets a person change or remove the AI rules in the notebook settings', async () => {
    const { app } = setup();
    await post(app, '/api/notebooks/default/config', { ai: { read: ['Atlas'], write: ['AIOS'] } }).expect(200);
    expect(readEntries(state)[0]!.ai).toEqual({ read: ['Atlas'], write: ['AIOS'] });
    const bad = await post(app, '/api/notebooks/default/config', { ai: { read: ['private'] } }).expect(400);
    expect(bad.body.error).toContain('private folder');
    await post(app, '/api/notebooks/default/config', { ai: null }).expect(200);
    expect(readEntries(state)).toEqual([]);
  });

  it('keeps an older install’s templates folder when moving in', () => {
    mkdirSync(join(defaultRoot, 'AIOS', 'templates'), { recursive: true });
    mkdirSync(join(defaultRoot, 'Templates'));
    const { nbs } = setup(config({ templatesFolder: 'Templates' }));
    expect(nbs.default.config.templatesFolder).toBe('Templates');
    const { nbs: unset } = setup(config());
    expect(unset.default.config.templatesFolder).toBe('Templates');
    rmSync(join(defaultRoot, 'Templates'), { recursive: true });
    const { nbs: aios } = setup(config());
    expect(aios.default.config.templatesFolder).toBe('AIOS/templates');
  });
});
