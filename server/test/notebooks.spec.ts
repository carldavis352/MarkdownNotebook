import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse, sep } from 'node:path';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { isLoopback, normalizeConfig, type Config } from '../src/config.js';
import { MAX_NOTEBOOKS, readEntries, slugify } from '../src/notebooks/registry.js';
import { checkNotebookRoot, parseRootInput, type RootRules } from '../src/notebooks/roots.js';
import { Notebooks, type NotebookServices } from '../src/notebooks/runtime.js';
import { locate } from '../src/notes/paths.js';

let base: string;
let home: string;
let state: string;
let defaultRoot: string;

beforeEach(() => {
  // The real path: Windows' temp folder is often reached by a short name (RUNNER~1).
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'notebooks-')));
  home = join(base, 'home');
  state = join(base, 'state');
  defaultRoot = join(home, 'Notes');
  for (const dir of [home, state, defaultRoot, join(home, 'Garden Journal'), join(home, 'Acme Co')]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(defaultRoot, 'Welcome.md'), '# Welcome\n');
  writeFileSync(join(home, 'Garden Journal', 'Spring planting.md'), '# Spring planting\nTomatoes and beans.\n');
  writeFileSync(join(home, 'Acme Co', 'Secret plans.md'), '# Secret plans\nquarterly-roadmap\n');
});

const config = (raw: Record<string, unknown> = {}): Config => normalizeConfig({ notesRoot: defaultRoot, notebookRoots: [home], history: false, ...raw }, base);

const notebooks = (cfg = config(), services: NotebookServices = {}) => new Notebooks(cfg, { stateDir: state, home, protectedDirs: [join(base, 'app')], services, log: () => undefined });

const server = (nbs = notebooks()) => createApp(config(), '1.2.3', { notebooks: nbs });

const rules = (extra: Partial<RootRules> = {}): RootRules => ({
  allowed: [home],
  stateDir: state,
  notebooksDir: join(state, 'notebooks'),
  protectedDirs: [],
  notebooks: [{ name: 'Notes', root: defaultRoot }],
  home: join(base, 'elsewhere'),
  ...extra,
});

const post = (app: ReturnType<typeof server>, path: string, body: unknown) => request(app).post(path).set('Content-Type', 'application/json').send(JSON.stringify(body));

describe('checking a folder to add as a notebook', () => {
  it('accepts a folder under the allowed folders and gives its real full path', () => {
    expect(checkNotebookRoot(join(home, 'Garden Journal'), rules())).toBe(join(home, 'Garden Journal'));
    expect(checkNotebookRoot(`  "${join(home, 'Garden Journal')}"  `, rules())).toBe(join(home, 'Garden Journal'));
  });

  it('refuses relative paths, control characters and non-text', () => {
    expect(() => checkNotebookRoot('Garden Journal', rules())).toThrow(/full path/);
    expect(() => checkNotebookRoot('../Garden Journal', rules())).toThrow(/full path/);
    expect(() => checkNotebookRoot(`${home}\u0000x`, rules())).toThrow(/control/);
    expect(() => checkNotebookRoot(42, rules())).toThrow(/text/);
    expect(() => checkNotebookRoot('', rules())).toThrow(/full path/);
  });

  it('refuses network and device paths on Windows, before touching the disk', () => {
    expect(() => parseRootInput('\\\\attacker.example.com\\share\\notes', 'win32')).toThrow(/Network/);
    expect(() => parseRootInput('//attacker.example.com/share', 'win32')).toThrow(/Network/);
    expect(() => parseRootInput('\\\\?\\C:\\Windows', 'win32')).toThrow(/Network/);
    expect(() => parseRootInput('C:notes', 'win32')).toThrow(/drive/);
    expect(parseRootInput('/home/you/../you/Notes', 'linux')).toBe('/home/you/Notes');
    expect(parseRootInput('C:/Users/you/Notes', 'win32')).toBe('C:\\Users\\you\\Notes');
  });

  it('refuses folders outside the allowed ones, also through ..', () => {
    mkdirSync(join(base, 'outside'));
    expect(() => checkNotebookRoot(join(base, 'outside'), rules())).toThrow(/notebookRoots/);
    expect(() => checkNotebookRoot(`${home}/../outside`, rules())).toThrow(/notebookRoots/);
    expect(() => checkNotebookRoot(join(home, '..'), rules())).toThrow(/notebookRoots/);
  });

  it('refuses a missing folder and a file', () => {
    expect(() => checkNotebookRoot(join(home, 'Nowhere'), rules())).toThrow(/no folder/);
    expect(() => checkNotebookRoot(join(home, 'Garden Journal', 'Spring planting.md'), rules())).toThrow(/a file/);
  });

  it('refuses a link or junction, and a folder reached through one, even to an allowed place', () => {
    mkdirSync(join(base, 'outside', 'deep'), { recursive: true });
    symlinkSync(join(base, 'outside'), join(home, 'Link out'), 'junction');
    symlinkSync(join(home, 'Garden Journal'), join(home, 'Link in'), 'junction');
    expect(() => checkNotebookRoot(join(home, 'Link out'), rules())).toThrow(/link/);
    expect(() => checkNotebookRoot(join(home, 'Link in'), rules())).toThrow(/link/);
    expect(() => checkNotebookRoot(join(home, 'Link out', 'deep'), rules())).toThrow(/link|outside/);
  });

  it('refuses notebooks inside one another, either way round', () => {
    mkdirSync(join(defaultRoot, 'Inner'));
    expect(() => checkNotebookRoot(join(defaultRoot, 'Inner'), rules())).toThrow(/Notebooks cannot be inside one another/);
    expect(() => checkNotebookRoot(defaultRoot, rules())).toThrow(/Notebooks cannot be inside one another/);
    expect(() => checkNotebookRoot(home, rules())).toThrow(/Notebooks cannot be inside one another/);
  });

  it("refuses the app's own folders: inside the state folder, or holding it or the settings", () => {
    const r = rules({ allowed: [base], notebooks: [] });
    mkdirSync(join(state, 'notebook-state', 'acme'), { recursive: true });
    expect(() => checkNotebookRoot(join(state, 'notebook-state'), r)).toThrow(/state folder/);
    expect(() => checkNotebookRoot(join(state, 'notebook-state', 'acme'), r)).toThrow(/state folder/);
    mkdirSync(join(base, 'holder', 'settings'), { recursive: true });
    expect(() => checkNotebookRoot(join(base, 'holder'), { ...r, protectedDirs: [join(base, 'holder', 'settings')] })).toThrow(/own files/);
    expect(() => checkNotebookRoot(base, r)).toThrow(/own files/);
    // A folder the app made for a notebook can be added back.
    mkdirSync(join(state, 'notebooks', 'Old one'), { recursive: true });
    expect(checkNotebookRoot(join(state, 'notebooks', 'Old one'), r)).toBe(join(state, 'notebooks', 'Old one'));
    expect(() => checkNotebookRoot(join(state, 'notebooks'), r)).toThrow(/state folder/);
  });

  it('refuses a whole Documents, Downloads or OneDrive folder, unless notebookRoots lists it', () => {
    for (const name of ['Documents', 'Downloads', 'OneDrive', 'OneDrive - Acme Co', 'Desktop']) {
      mkdirSync(join(home, name, 'Notes'), { recursive: true });
      expect(() => checkNotebookRoot(join(home, name), rules({ home })), name).toThrow(/far more than notes/);
      expect(checkNotebookRoot(join(home, name, 'Notes'), rules({ home }))).toBe(join(home, name, 'Notes'));
    }
    expect(checkNotebookRoot(join(home, 'Documents'), rules({ home, allowed: [home, join(home, 'Documents')] }))).toBe(join(home, 'Documents'));
  });

  // macOS paths: checked as a Mac would, on Linux and macOS (Windows paths do not start with /).
  it.skipIf(process.platform === 'win32')('on a Mac, takes a folder inside iCloud Drive, Dropbox, OneDrive or Google Drive, though they are in ~/Library', () => {
    const library = join(home, 'Library');
    const icloud = join(library, 'Mobile Documents', 'com~apple~CloudDocs');
    const storage = join(library, 'CloudStorage');
    const google = join(storage, 'GoogleDrive-robin@example.com', 'My Drive');
    for (const dir of [join(icloud, 'Notes'), join(storage, 'Dropbox', 'Notes'), join(storage, 'OneDrive-Personal', 'Garden Journal'), join(google, 'Notes'), join(library, 'Preferences')]) mkdirSync(dir, { recursive: true });
    const r = rules({ home });
    for (const inside of [join(icloud, 'Notes'), join(storage, 'Dropbox', 'Notes'), join(storage, 'OneDrive-Personal', 'Garden Journal'), join(google, 'Notes')]) {
      expect(checkNotebookRoot(inside, r, 'darwin')).toBe(inside);
    }
    for (const whole of [icloud, storage, join(storage, 'Dropbox'), google]) {
      expect(() => checkNotebookRoot(whole, r, 'darwin'), whole).toThrow(/whole synced folder/);
    }
    expect(checkNotebookRoot(google, rules({ home, allowed: [home, google] }), 'darwin')).toBe(google);
    for (const other of [library, join(library, 'Preferences'), join(library, 'Mobile Documents')]) {
      expect(() => checkNotebookRoot(other, r, 'darwin'), other).toThrow(/Library/);
    }
    // Elsewhere, ~/Library is only a folder name.
    expect(() => checkNotebookRoot(join(storage, 'Dropbox', 'Notes'), r, 'linux')).toThrow(/Library/);
  });

  it('refuses system folders, the top of a drive, the home folder and dot-folders', () => {
    const top = parse(base).root;
    expect(() => checkNotebookRoot(top, rules({ allowed: [top], stateDir: null, notebooks: [] }))).toThrow(/top of a drive/);
    expect(() => checkNotebookRoot(home, rules({ notebooks: [], home }))).toThrow(/home folder/);
    mkdirSync(join(home, '.ssh'));
    expect(() => checkNotebookRoot(join(home, '.ssh'), rules())).toThrow(/dot/);
    if (process.platform === 'win32') {
      const windows = process.env.SystemRoot ?? 'C:\\Windows';
      expect(() => checkNotebookRoot(windows, rules({ allowed: [parse(windows).root], stateDir: null, notebooks: [] }))).toThrow(/system/);
    } else {
      expect(() => checkNotebookRoot('/etc', rules({ allowed: ['/'], stateDir: null, notebooks: [] }))).toThrow(/system/);
      expect(() => checkNotebookRoot('/usr/lib', rules({ allowed: ['/'], stateDir: null, notebooks: [] }))).toThrow(/system/);
    }
  });
});

describe('the notebook list', () => {
  it("lists config.json's notebook as default, and adds, renames and removes others", async () => {
    const app = server();
    let res = await request(app).get('/api/notebooks').expect(200);
    expect(res.body.notebooks).toEqual([{ id: 'default', name: 'Notes', isDefault: true, root: `~${sep}Notes`, notes: 'ready', history: false, usage: expect.anything() }]);
    expect(res.body.canAdd).toBe(true);

    res = await post(app, '/api/notebooks/check', { name: 'Garden Journal', root: join(home, 'Garden Journal') }).expect(200);
    expect(res.body).toEqual({ id: 'garden-journal', name: 'Garden Journal', root: join(home, 'Garden Journal'), create: false, empty: false });
    expect(readEntries(state)).toEqual([]); // checking changes nothing

    res = await post(app, '/api/notebooks', { name: 'Garden Journal', root: join(home, 'Garden Journal') }).expect(201);
    expect(res.body.notebook).toMatchObject({ id: 'garden-journal', name: 'Garden Journal', root: `~${sep}Garden Journal`, notes: 'ready' });
    expect(readEntries(state)).toEqual([{ id: 'garden-journal', name: 'Garden Journal', root: join(home, 'Garden Journal') }]);

    await post(app, '/api/notebooks', { name: 'garden journal' }).expect(409);
    res = await request(app).patch('/api/notebooks/garden-journal').set('Content-Type', 'application/json').send({ name: 'Allotment' }).expect(200);
    expect(res.body.notebook.name).toBe('Allotment');
    await request(app).patch('/api/notebooks/default').set('Content-Type', 'application/json').send({ name: 'Home notes' }).expect(200);
    expect(readEntries(state).map((e) => e.name)).toEqual(['Home notes', 'Allotment']);
    // A new start reads the same list.
    expect(notebooks().all().map((nb) => [nb.id, nb.name])).toEqual([['default', 'Home notes'], ['garden-journal', 'Allotment']]);

    await request(app).delete('/api/notebooks/default').expect(400);
    await request(app).delete('/api/notebooks/garden-journal').expect(204);
    expect(existsSync(join(home, 'Garden Journal', 'Spring planting.md'))).toBe(true); // never deletes files
    await request(app).get('/api/notebooks/garden-journal/tree').expect(404);
    expect(readEntries(state).map((e) => e.id)).toEqual(['default']);
  });

  it('makes a new folder for a notebook without one, in the folder for new notebooks', async () => {
    const app = server();
    let res = await post(app, '/api/notebooks/check', { name: 'Acme: Co?' }).expect(200);
    expect(res.body).toEqual({ id: 'acme-co', name: 'Acme: Co?', root: join(state, 'notebooks', 'Acme Co'), create: true, empty: true });
    res = await post(app, '/api/notebooks', { name: 'Acme: Co?' }).expect(201);
    expect(existsSync(join(state, 'notebooks', 'Acme Co'))).toBe(true);
    await post(app, '/api/notebooks/acme-co/notes', { path: 'Kickoff.md', content: '# Kickoff\n' }).expect(201);
    expect(readFileSync(join(state, 'notebooks', 'Acme Co', 'Kickoff.md'), 'utf8')).toBe('# Kickoff\n');
    // The same name again (after a rename) gets its own folder and id.
    await request(app).patch('/api/notebooks/acme-co').set('Content-Type', 'application/json').send({ name: 'Acme old' }).expect(200);
    res = await post(app, '/api/notebooks', { name: 'Acme Co' }).expect(201);
    expect(res.body.notebook).toMatchObject({ id: 'acme-co-2', root: 'Acme Co 2' });
    expect(readEntries(state).map((e) => e.root)).toContain(join(state, 'notebooks', 'Acme Co 2'));
  });

  it('refuses what is not JSON, and other websites', async () => {
    const app = server();
    await request(app).post('/api/notebooks').set('Content-Type', 'text/plain').send(JSON.stringify({ name: 'Acme Co' })).expect(415);
    await request(app).post('/api/notebooks').type('form').send({ name: 'Acme Co' }).expect(415);
    await post(app, '/api/notebooks', { name: 'Acme Co' }).set('Host', '127.0.0.1:8870').set('Origin', 'https://example.com').expect(403);
    await post(app, '/api/notebooks', ['Acme Co']).expect(400);
    await post(app, '/api/notebooks', { name: '' }).expect(400);
    await post(app, '/api/notebooks', { name: 'x'.repeat(81) }).expect(400);
    await post(app, '/api/notebooks', { name: 'Acme', root: join(base, 'outside') }).expect(400);
    expect(readEntries(state)).toEqual([]);
  });

  // Twenty notebooks' folder checks take a while on a slow Windows runner.
  it(`stops at ${MAX_NOTEBOOKS} notebooks`, { timeout: 30_000 }, async () => {
    const nbs = notebooks();
    for (let i = 1; i < MAX_NOTEBOOKS; i++) nbs.add({ name: `Book ${i}` });
    const app = server(nbs);
    expect((await request(app).get('/api/notebooks')).body.canAdd).toBe(false);
    const res = await post(app, '/api/notebooks', { name: 'One too many' }).expect(400);
    expect(res.body.error).toMatch(/at most/);
  });

  it('skips broken or overlapping entries in notebooks.json instead of failing', () => {
    writeFileSync(
      join(state, 'notebooks.json'),
      JSON.stringify({
        notebooks: [
          { id: 'Bad Id', name: 'x', root: join(home, 'Acme Co') },
          { id: 'inner', name: 'Inner', root: join(defaultRoot, 'Inner') },
          { id: 'relative', name: 'Relative', root: 'Acme Co' },
          { id: 'acme', name: 'Acme Co', root: join(home, 'Acme Co'), dailyFolder: '../up' },
          { id: 'garden', name: 'Garden Journal', root: join(home, 'Garden Journal'), dailyFolder: 'Journal/Days' },
          { id: 'outside', name: 'Outside', root: join(base, 'outside') },
          { id: 'linked', name: 'Linked', root: join(home, 'Linked') },
          { id: 'unplugged', name: 'Unplugged', root: join(home, 'Not here now') },
        ],
      }),
    );
    mkdirSync(join(base, 'outside'));
    symlinkSync(join(base, 'outside'), join(home, 'Linked'), 'junction');
    const nbs = notebooks();
    expect(nbs.all().map((nb) => nb.id)).toEqual(['default', 'garden', 'unplugged']);
    expect(nbs.get('unplugged')!.info().notes).toBe('missing');
    expect(nbs.get('garden')!.config.dailyFolder).toBe('Journal/Days');
    expect(nbs.get('garden')!.config.historyGitDir).toBe(join(state, 'notebook-state', 'garden', 'history.git'));
  });

  it('makes ids from names', () => {
    expect(slugify('Garden Journal')).toBe('garden-journal');
    expect(slugify('Café Notes!')).toBe('cafe-notes');
    expect(slugify('日本')).toBe('notebook');
    expect(slugify('Default')).toBe('notebook');
    expect(slugify('a'.repeat(80))).toHaveLength(32);
  });
});

describe("each notebook's API", () => {
  const twoBooks = async () => {
    const nbs = notebooks();
    nbs.add({ name: 'Garden Journal', root: join(home, 'Garden Journal') });
    nbs.add({ name: 'Acme Co', root: join(home, 'Acme Co') });
    return { nbs, app: server(nbs) };
  };

  it('serves every notebook at /api/notebooks/<id>/ and config.json’s at /api/ as before', async () => {
    const { app } = await twoBooks();
    expect((await request(app).get('/api/tree').expect(200)).body.children.map((c: { name: string }) => c.name)).toEqual(['Welcome']);
    expect((await request(app).get('/api/notebooks/default/tree').expect(200)).body.children.map((c: { name: string }) => c.name)).toEqual(['Welcome']);
    expect((await request(app).get('/api/notebooks/garden-journal/tree').expect(200)).body.name).toBe('Garden Journal');
    const health = await request(app).get('/api/notebooks/acme-co/health').expect(200);
    expect(health.body).toMatchObject({ ok: true, version: '1.2.3', notebook: 'Acme Co', notes: 'ready' });
    await request(app).get('/api/notebooks/acme-co/nothing-here').expect(404);
  });

  it("never reads another notebook's files", async () => {
    const { app } = await twoBooks();
    await request(app).get('/api/notebooks/garden-journal/notes/Secret%20plans.md').expect(404);
    await request(app).get('/api/notebooks/garden-journal/notes/..%2FAcme%20Co%2FSecret%20plans.md').expect(400);
    await request(app).get('/api/notebooks/garden-journal/notes/../Acme%20Co/Secret%20plans.md').expect(400);
    await request(app).get('/api/notebooks/garden-journal/files/..%2FAcme%20Co%2FSecret%20plans.md').expect(400);
    await request(app).get(`/api/notebooks/garden-journal/notes/${encodeURIComponent(join(home, 'Acme Co', 'Secret plans.md'))}`).expect(400);
    const search = await request(app).get('/api/notebooks/garden-journal/search?q=quarterly-roadmap').expect(200);
    expect(JSON.stringify(search.body)).not.toContain('Secret');
    const mine = await request(app).get('/api/notebooks/acme-co/search?q=quarterly-roadmap').expect(200);
    expect(JSON.stringify(mine.body)).toContain('Secret plans');
    // A write lands in its own notebook only.
    await post(app, '/api/notebooks/garden-journal/notes', { path: 'Beans.md', content: 'x' }).expect(201);
    expect(existsSync(join(home, 'Garden Journal', 'Beans.md'))).toBe(true);
    expect(existsSync(join(home, 'Acme Co', 'Beans.md'))).toBe(false);
    expect(existsSync(join(defaultRoot, 'Beans.md'))).toBe(false);
  });

  it('checks the id: only lowercase letters, digits and dashes, up to 40, and only listed ones', async () => {
    const { app } = await twoBooks();
    for (const bad of ['Garden-Journal', 'garden_journal', 'a'.repeat(41), '..', '%2e%2e', 'garden-journal%2F..', 'nope']) {
      const res = await request(app).get(`/api/notebooks/${bad}/tree`);
      expect(res.status, bad).toBe(404);
    }
    await request(app).patch('/api/notebooks/NOPE').set('Content-Type', 'application/json').send({ name: 'x' }).expect(404);
    await request(app).delete('/api/notebooks/..').expect(404);
  });

  it('starts a notebook (watcher, history) only when it is first used', async () => {
    const started: string[] = [];
    const nbs = notebooks(config(), { watch: (nb) => (started.push(nb.id), { close: () => undefined }) });
    nbs.add({ name: 'Acme Co', root: join(home, 'Acme Co') });
    const app = server(nbs);
    expect(started).toEqual(['default']);
    await request(app).get('/api/notebooks').expect(200);
    expect(started).toEqual(['default']);
    await request(app).get('/api/notebooks/acme-co/tree').expect(200);
    await request(app).get('/api/notebooks/acme-co/tree').expect(200);
    expect(started).toEqual(['default', 'acme-co']);
  });

  it('tells only that notebook’s listeners about a change', async () => {
    const { nbs, app } = await twoBooks();
    const heard: Record<string, string[][]> = { 'garden-journal': [], 'acme-co': [], default: [] };
    for (const nb of nbs.all()) nb.onChange((e) => heard[nb.id]!.push(e.paths));
    await post(app, '/api/notebooks/acme-co/notes', { path: 'Kickoff.md', content: '' }).expect(201);
    nbs.get('garden-journal')!.changedOutside(['Spring planting.md']);
    expect(heard).toEqual({ 'garden-journal': [['Spring planting.md']], 'acme-co': [['Kickoff.md']], default: [] });
  });

  it('is unavailable without a state folder: only config.json’s notebook', async () => {
    const app = createApp(config(), '1.2.3');
    const res = await request(app).get('/api/notebooks').expect(200);
    expect(res.body).toMatchObject({ canAdd: false, notebooks: [{ id: 'default' }] });
    await post(app, '/api/notebooks', { name: 'Acme Co' }).expect(400);
  });
});

describe('a notebook in use is checked again', () => {
  it('stops serving a folder swapped for a junction or link, and reads nothing through it', async () => {
    const nbs = notebooks();
    const acme = nbs.add({ name: 'Acme Co', root: join(home, 'Acme Co') });
    const app = server(nbs);
    await request(app).get('/api/notebooks/acme-co/notes/Secret%20plans.md').expect(200);
    // Swapped: the folder moved away, a junction to somewhere else in its place.
    mkdirSync(join(base, 'outside'));
    writeFileSync(join(base, 'outside', 'Private.md'), 'not for the browser');
    renameSync(join(home, 'Acme Co'), join(home, 'Acme Co moved'));
    symlinkSync(join(base, 'outside'), join(home, 'Acme Co'), 'junction');
    expect(acme.rootProblem(Date.now() + 5_000)).toMatch(/link/);
    await request(app).get('/api/notebooks/acme-co/notes/Private.md').expect(503);
    await request(app).get('/api/notebooks/acme-co/tree').expect(503);
    await post(app, '/api/notebooks/acme-co/notes', { path: 'x.md', content: 'x' }).expect(503);
    expect(existsSync(join(base, 'outside', 'x.md'))).toBe(false);
    expect((await request(app).get('/api/notebooks/acme-co/health').expect(200)).body.notes).toBe('missing');
    expect((await request(app).get('/api/notebooks')).body.notebooks.find((n: { id: string }) => n.id === 'acme-co').notes).toBe('missing');
    expect(acme.running).toBe(false);
  });

  it('refuses at once a folder swapped right after a request, with no time to read through it', async () => {
    const nbs = notebooks();
    nbs.add({ name: 'Acme Co', root: join(home, 'Acme Co') });
    const app = server(nbs);
    await request(app).get('/api/notebooks/acme-co/tree').expect(200);
    await request(app).get('/api/notebooks/acme-co/notes/Secret%20plans.md').expect(200);
    mkdirSync(join(base, 'outside'));
    writeFileSync(join(base, 'outside', 'Private.md'), 'not for the browser');
    renameSync(join(home, 'Acme Co'), join(home, 'Acme Co moved'));
    symlinkSync(join(base, 'outside'), join(home, 'Acme Co'), 'junction');
    // No waiting for the once-a-second check: the very next request is refused.
    await request(app).get('/api/notebooks/acme-co/notes/Private.md').expect(503);
    // And reading a path inside it is refused even by the path check itself.
    expect(() => locate(join(home, 'Acme Co'), 'Private.md', 'note')).toThrow(/not available/);
  });

  it('checks a folder that was missing at start in full once it appears', async () => {
    writeFileSync(
      join(state, 'notebooks.json'),
      JSON.stringify({
        notebooks: [
          { id: 'later', name: 'Later', root: join(home, 'Later') },
          { id: 'linked-later', name: 'Linked later', root: join(home, 'Linked later') },
          { id: 'outside-later', name: 'Outside later', root: join(base, 'Outside later') },
          { id: 'dotted', name: 'Dotted', root: join(home, '.secret') },
        ],
      }),
    );
    const nbs = notebooks();
    expect(nbs.all().map((nb) => nb.id)).toEqual(['default', 'later', 'linked-later']);
    const app = server(nbs);
    await request(app).get('/api/notebooks/later/tree').expect(503);
    mkdirSync(join(home, 'Later'));
    mkdirSync(join(base, 'outside'));
    symlinkSync(join(base, 'outside'), join(home, 'Linked later'), 'junction');
    for (const nb of nbs.all()) nb.rootProblem(Date.now() + 5_000);
    await request(app).get('/api/notebooks/later/tree').expect(200);
    await request(app).get('/api/notebooks/linked-later/tree').expect(503);
  });

  it('stops serving a notebook outside a narrowed notebookRoots', () => {
    notebooks().add({ name: 'Acme Co', root: join(home, 'Acme Co') });
    expect(notebooks(config({ notebookRoots: [join(home, 'Garden Journal')] })).all().map((nb) => nb.id)).toEqual(['default']);
  });
});

describe('the folder for new notebooks', () => {
  it('can not be a home folder, and does not widen what can be added', async () => {
    const nbs = notebooks(config({ notebooksDir: home, notebookRoots: [join(home, 'Garden Journal')] }));
    expect(() => nbs.plan({ name: 'Acme Co' })).toThrow(/notebooksDir/);
    mkdirSync(join(home, '.ssh'));
    mkdirSync(join(home, 'Documents'));
    for (const folder of ['.ssh', 'Documents', 'Acme Co']) expect(() => nbs.plan({ name: 'x', root: join(home, folder) })).toThrow(/notebookRoots/);
  });

  it('keeps the dot-folder and system rules inside the default one', () => {
    const nbs = notebooks();
    mkdirSync(join(state, 'notebooks', '.hidden'), { recursive: true });
    mkdirSync(join(state, 'notebooks', 'Old one'), { recursive: true });
    expect(() => nbs.plan({ name: 'x', root: join(state, 'notebooks', '.hidden') })).toThrow(/dot/);
    expect(nbs.plan({ name: 'x', root: join(state, 'notebooks', 'Old one') }).root).toBe(join(state, 'notebooks', 'Old one'));
  });

  it('refuses folders inside the app, its settings or its history, not only ones holding them', () => {
    mkdirSync(join(base, 'app', 'dist'), { recursive: true });
    const nbs = notebooks(config({ notebookRoots: [base] }));
    expect(() => nbs.plan({ name: 'x', root: join(base, 'app', 'dist') })).toThrow(/own files/);
    expect(() => nbs.plan({ name: 'x', root: join(base, 'app') })).toThrow(/own files/);
  });
});

describe('an app reachable from other computers', () => {
  it('knows loopback addresses', () => {
    for (const a of ['127.0.0.1', '127.8.9.10', '::1', '[::1]', 'localhost']) expect(isLoopback(a), a).toBe(true);
    for (const a of ['0.0.0.0', '::', '100.64.0.10', '192.0.2.1', '::ffff:192.0.2.1']) expect(isLoopback(a), a).toBe(false);
  });

  it('counts notebookRoots as set only when it is a list', () => {
    expect(() => normalizeConfig({ bind: '0.0.0.0', notebookRoots: null }, base)).toThrow(/notebookRoots/);
    expect(() => normalizeConfig({ notebookRoots: 'C:\\Users\\you' }, base)).toThrow(/notebookRoots/);
    expect(normalizeConfig({ bind: '0.0.0.0' }, base).notebookRootsSet).toBe(false);
    expect(normalizeConfig({ bind: '0.0.0.0', notebookRoots: [] }, base)).toMatchObject({ notebookRootsSet: true, notebookRoots: [] });
  });

  it('adds existing folders only when notebookRoots is set in config.json', () => {
    const open = notebooks(normalizeConfig({ notesRoot: defaultRoot, bind: ['127.0.0.1', '100.64.0.10'], history: false }, base));
    expect(() => open.plan({ name: 'Acme Co', root: join(home, 'Acme Co') })).toThrow(/reached from other computers/);
    expect(open.plan({ name: 'Acme Co' }).create).toBe(true);
    const everywhere = notebooks(normalizeConfig({ notesRoot: defaultRoot, bind: '0.0.0.0', history: false }, base));
    expect(() => everywhere.plan({ name: 'Acme Co', root: join(home, 'Acme Co') })).toThrow(/reached from other computers/);
    const listed = notebooks(normalizeConfig({ notesRoot: defaultRoot, bind: ['100.64.0.10'], notebookRoots: [home], history: false }, base));
    expect(listed.plan({ name: 'Acme Co', root: join(home, 'Acme Co') }).root).toBe(join(home, 'Acme Co'));
  });

  it('never takes a route word as an id', async () => {
    expect(slugify('Check')).toBe('notebook');
    expect(notebooks().add({ name: 'Check' }).id).toBe('notebook');
  });
});
