import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { normalizeConfig } from '../src/config.js';
import { FULL_DRIVE_SCOPE } from '../src/drive/google.js';
import { loadClient } from '../src/drive/secrets.js';
import { olderPlaces } from '../src/mcp/host.js';
import { olderNotice, readOlderSettings } from '../src/older/settings.js';
import { importOlderState } from '../src/older/state.js';

let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'notebook-older-'));
});

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
const put = (path: string, data: unknown) => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data));
};

describe('settings from an older install', () => {
  it('read driveFolder and the other top-level Drive keys into the drive block', () => {
    const config = normalizeConfig(
      { notesRoot: 'Garden Journal', driveFolder: '/Garden Journal/', driveTokenPath: 'token.json', driveIntervalSeconds: 30, driveExclude: ['Private/**'] },
      base,
    );
    expect(config.drive).toMatchObject({ enabled: true, folderName: 'Garden Journal', scope: 'full', tokenPath: join(base, 'token.json'), intervalSeconds: 30, exclude: ['Private/**'] });
    expect(config.dailyFolder).toBe('Calendar');
    expect(config.older?.used).toEqual(['driveTokenPath', 'driveIntervalSeconds', 'driveExclude', 'driveFolder', '(daily notes in "Calendar", as the older app kept them)']);
  });

  it('let the new keys win, and say the old ones were not used', () => {
    const config = normalizeConfig({ driveFolder: 'Old', driveIntervalSeconds: 30, dailyFolder: 'Journal', drive: { enabled: false, intervalSeconds: 120 } }, base);
    expect(config.drive).toMatchObject({ enabled: false, intervalSeconds: 120 });
    expect(config.dailyFolder).toBe('Journal');
    expect(config.older?.used).toEqual(['driveIntervalSeconds (ignored: drive.intervalSeconds is set)', 'driveFolder (ignored: drive.enabled is set)']);
  });

  it('warn, and turn nothing on, when driveFolder can’t be used', () => {
    for (const driveFolder of ['', '/', 7, 'Notes/CON']) {
      const config = normalizeConfig({ driveFolder }, base);
      expect(config.drive.enabled).toBe(false);
      expect(config.older?.warnings).toHaveLength(1);
    }
    const slow = normalizeConfig({ driveIntervalSeconds: 5 }, base);
    expect(slow.drive.intervalSeconds).toBe(15);
    expect(slow.older?.warnings[0]).toMatch(/15 seconds/);
  });

  it('remember a folder inside another, and where the old sync records are', () => {
    const { older } = readOlderSettings({ driveFolder: 'Archive/Garden Journal', driveStatePath: 'state.json' }, base);
    expect(older).toMatchObject({ driveFolderNested: true, driveStatePath: join(base, 'state.json') });
  });

  it('are named once at start, never with their values', () => {
    const config = normalizeConfig({ driveFolder: 'Secret Garden', driveTokenPath: 'C:\\Users\\you\\token.json' }, base);
    const notice = olderNotice(config.older, ['the Google Drive sign-in'])!;
    expect(notice).toContain('driveFolder');
    expect(notice).toContain('driveTokenPath');
    expect(notice).toContain('the Google Drive sign-in');
    expect(notice).not.toContain('Secret Garden');
    expect(notice).not.toContain('token.json');
    expect(olderNotice(normalizeConfig({ notesRoot: 'x' }, base).older)).toBeNull();
  });
});

describe('the OAuth client file in an older shape', () => {
  const file = () => join(base, 'secrets.json');
  const quiet = { log: () => undefined, env: {} };

  it('reads a Web application client for a saved sign-in, but not to sign in', () => {
    put(file(), { web: { client_id: 'web-id', client_secret: 'FAKE-WEB-SECRET' } });
    expect(loadClient(file(), quiet)).toEqual({ clientId: 'web-id', clientSecret: 'FAKE-WEB-SECRET' });
    expect(() => loadClient(file(), { ...quiet, forSignIn: true })).toThrow(/Desktop app/);
  });

  it('reads flat keys, and the Desktop client wins over them', () => {
    put(file(), { googleClientId: 'flat-id', googleClientSecret: 'FAKE-FLAT' });
    expect(loadClient(file(), quiet).clientId).toBe('flat-id');
    put(file(), { client_id: 'snake-id', client_secret: 'FAKE-SNAKE' });
    expect(loadClient(file(), quiet).clientId).toBe('snake-id');
    put(file(), { installed: { client_id: 'desktop-id', client_secret: 'FAKE-DESKTOP' }, googleClientId: 'flat-id', googleClientSecret: 'FAKE-FLAT' });
    expect(loadClient(file(), quiet).clientId).toBe('desktop-id');
  });

  it('falls back to the environment, and says which shape without its values', () => {
    const lines: string[] = [];
    const env = { GOOGLE_CLIENT_ID: 'env-id', GOOGLE_CLIENT_SECRET: 'FAKE-ENV-SECRET' };
    expect(loadClient(join(base, 'none.json'), { env, log: (m) => lines.push(m) }).clientId).toBe('env-id');
    put(file(), { googleClientId: 'flat-id-2', googleClientSecret: 'FAKE-FLAT-2' });
    loadClient(file(), { env: {}, log: (m) => lines.push(m) });
    expect(lines).toHaveLength(2);
    expect(lines.join('\n')).toMatch(/GOOGLE_CLIENT_ID/);
    expect(lines.join('\n')).not.toMatch(/env-id|FAKE-ENV-SECRET|flat-id-2|FAKE-FLAT-2/);
    expect(() => loadClient(join(base, 'none.json'), { env: {}, log: () => undefined })).toThrow(/^There is no OAuth client file \(none\.json, /);
    expect(() => loadClient(join(base, 'none.json'), { env: {}, log: () => undefined })).not.toThrow(/no the/);
  });
});

describe('the MCP server’s older variables', () => {
  it('put its sign-in, folder choice and client where they were', () => {
    const data = join(base, 'mcp');
    expect(olderPlaces({ MCP_DATA_DIR: data })).toMatchObject({ dataDir: data, tokenPath: join(data, 'mcp-drive-token.json'), secretsPath: join(data, 'secrets.json'), used: ['MCP_DATA_DIR'] });
    expect(olderPlaces({ MCP_TOKEN_PATH: join(base, 't.json'), MCP_SECRETS_DIR: base })).toMatchObject({ dataDir: null, tokenPath: join(base, 't.json'), secretsPath: join(base, 'secrets.json') });
    expect(olderPlaces({ MCP_DATA_DIR: 'relative' })).toMatchObject({ dataDir: null, used: [] });
    // Never in a notebook folder.
    const notes = join(base, 'Garden Journal');
    expect(olderPlaces({ MCP_DATA_DIR: join(notes, 'mcp'), MCP_TOKEN_PATH: join(notes, 't.json') }, [notes])).toMatchObject({ dataDir: null, tokenPath: null, used: [] });
  });
});

describe('records from an older install', () => {
  let settings: string;
  let state: string;
  let notes: string;
  const md5 = 'a'.repeat(32);

  beforeEach(() => {
    settings = join(base, 'old-app');
    state = join(base, 'state');
    notes = join(base, 'Garden Journal');
    mkdirSync(join(notes, 'Calendar'), { recursive: true });
    mkdirSync(join(notes, 'Plans'));
    writeFileSync(join(notes, 'Plans', 'a.md'), 'abc');
    writeFileSync(join(notes, 'Plans', 'b.md'), 'abc');
    mkdirSync(state, { recursive: true });
    put(join(settings, 'drive-token.json'), { refreshToken: 'FAKE-REFRESH', obtainedAt: '2026-01-02T03:04:05Z' });
    put(join(settings, 'drive-sync-state.json'), {
      folderId: 'folder-1',
      changeToken: '42',
      folders: { '': 'folder-1', Plans: 'folder-2', '../up': 'folder-3', 'a\\b': 'folder-4', 'C:': 'folder-5' },
      entries: {
        'Plans/a.md': { fileId: 'file-a', remoteMd5: md5, localMd5: md5, size: 3, mtimeMs: 5 },
        'Plans/b.md': { fileId: 'file-b', remoteMd5: md5, localMd5: 'b'.repeat(32), size: 3, mtimeMs: 5 },
        '../c.md': { fileId: 'file-c', remoteMd5: md5, localMd5: md5, size: 3, mtimeMs: 5 },
        '..\\..\\evil.md': { fileId: 'file-d', remoteMd5: md5, localMd5: md5, size: 3, mtimeMs: 5 },
        'C:/x.md': { fileId: 'file-e', remoteMd5: md5, localMd5: md5, size: 3, mtimeMs: 5 },
        'Plans/gone.md': { fileId: 'file-f', remoteMd5: md5, localMd5: md5, size: 3, mtimeMs: 5 },
      },
    });
    put(join(settings, 'history-enabled.json'), { enabled: false });
    put(join(settings, 'sync-hub-hashes.json'), { 'Plans/a.md': { size: 3, mtimeMs: 5, hash: 'abc' }, bad: { size: 'x' } });
    put(join(settings, 'notebooks.json'), { notebooks: [{ id: 'default', name: 'Garden' }, { id: 'acme-co', name: 'Acme Co', root: 'Acme', history: true }] });
    put(join(settings, 'notebook-state', 'acme-co', 'history-enabled.json'), { enabled: true });
    put(join(settings, 'notebook-state', 'acme-co', 'replica', 'replica-state.json'), { version: 1 });
    put(join(settings, 'notebook-state', 'acme-co', 'replica', 'base', 'x.md'), 'x');
  });

  const config = (extra: Record<string, unknown> = {}) =>
    normalizeConfig({ notesRoot: notes, driveFolder: 'Garden Journal', drive: { tokenPath: join(state, 'drive-token.json') }, ...extra }, settings);

  it('are brought in once, in today’s shape, and the old files left', () => {
    const c = config();
    const brought = importOlderState(c, { settingsDir: settings, stateDir: state, log: () => undefined });
    expect(brought).toEqual([
      'the list of notebooks',
      'the Google Drive sign-in',
      'the last Google Drive sync',
      'the Google Drive folder',
      'the version history switch',
      "peer sync's records",
      'the version history switch of "acme-co"',
      'the copy of "acme-co" on another server',
    ]);
    expect(json(join(state, 'drive-token.json'))).toMatchObject({ refreshToken: 'FAKE-REFRESH', scope: FULL_DRIVE_SCOPE });
    const sync = json(join(state, 'notebook-state', 'default', 'drive', 'sync.json'));
    expect(sync).toMatchObject({ version: 1, notesRoot: notes, folderName: 'Garden Journal', folderId: 'folder-1', pageToken: null, folders: { '': 'folder-1', Plans: 'folder-2' } });
    // Only what both sides agreed on, at paths inside the notebook, of files that are here (one that
    // isn't would read as deleted here, and be trashed in Drive).
    expect(Object.keys(sync['files'] as object)).toEqual(['Plans/a.md']);
    expect(sync['folders']).toEqual({ '': 'folder-1', Plans: 'folder-2' });
    expect(json(join(state, 'notebook-state', 'default', 'drive', 'folder.json'))).toEqual({ chosen: { id: 'folder-1', name: 'Garden Journal', location: '' } });
    expect(json(join(state, 'history-enabled.json'))).toEqual({ enabled: false });
    expect(Object.keys(json(join(state, 'sync', 'hub-hashes.json')))).toEqual(['Plans/a.md']);
    expect(json(join(state, 'notebooks.json'))).toEqual({
      notebooks: [
        { id: 'default', name: 'Garden', dailyFolder: 'Calendar' },
        { id: 'acme-co', name: 'Acme Co', root: join(settings, 'Acme'), history: true, dailyFolder: 'Calendar' },
      ],
    });
    expect(existsSync(join(state, 'notebook-state', 'acme-co', 'replica', 'base', 'x.md'))).toBe(true);
    expect(existsSync(join(settings, 'drive-token.json'))).toBe(true);

    // A second start brings in nothing, and nothing the app has is replaced.
    put(join(state, 'history-enabled.json'), { enabled: true });
    expect(importOlderState(config(), { settingsDir: settings, stateDir: state, log: () => undefined })).toEqual([]);
    expect(json(join(state, 'history-enabled.json'))).toEqual({ enabled: true });
  });

  it('never reads a record from inside the notebook folder', () => {
    put(join(notes, 'drive-sync-state.json'), { folderId: 'planted', entries: {} });
    const lines: string[] = [];
    const c = config({ driveStatePath: join(notes, 'drive-sync-state.json'), driveFolder: 'Archive/Garden Journal' });
    importOlderState(c, { settingsDir: notes, stateDir: state, log: (m) => lines.push(m) });
    expect(lines.some((l) => l.includes('inside a notebook folder'))).toBe(true);
    expect(existsSync(join(state, 'notebook-state', 'default', 'drive', 'sync.json'))).toBe(false);
    // With no record of which folder "Archive/Garden Journal" is, sync is left off, and said so.
    expect(c.drive.enabled).toBe(false);
    expect(lines.some((l) => /WARNING/.test(l))).toBe(true);
  });

  it('refuse a sync record that says it is another folder’s, or that is only in the state folder', () => {
    const record = json(join(settings, 'drive-sync-state.json'));
    put(join(settings, 'drive-sync-state.json'), { ...record, notesRoot: join(base, 'Another Notebook') });
    importOlderState(config(), { settingsDir: settings, stateDir: state, log: () => undefined });
    expect(existsSync(join(state, 'notebook-state', 'default', 'drive', 'sync.json'))).toBe(false);

    const fresh = join(base, 'state-3');
    mkdirSync(fresh);
    put(join(fresh, 'drive-sync-state.json'), record);
    rmSync(join(settings, 'drive-sync-state.json'));
    const c = normalizeConfig({ notesRoot: notes, driveFolder: 'Garden Journal', drive: { tokenPath: join(fresh, 'drive-token.json') } }, settings);
    importOlderState(c, { settingsDir: settings, stateDir: fresh, log: () => undefined });
    expect(existsSync(join(fresh, 'notebook-state', 'default', 'drive', 'sync.json'))).toBe(false);

    // The same record, saying this notebook in another letter case, is used.
    put(join(settings, 'drive-sync-state.json'), { ...record, notesRoot: process.platform === 'linux' ? notes : notes.toUpperCase() });
    importOlderState(config(), { settingsDir: settings, stateDir: state, log: () => undefined });
    expect(existsSync(join(state, 'notebook-state', 'default', 'drive', 'sync.json'))).toBe(true);
  });

  it('skip a broken or empty record and say so, never stopping', () => {
    put(join(settings, 'drive-token.json'), '{ broken');
    put(join(settings, 'drive-sync-state.json'), { entries: 'nope' });
    const lines: string[] = [];
    const brought = importOlderState(config(), { settingsDir: settings, stateDir: state, log: (m) => lines.push(m) });
    expect(brought).not.toContain('the Google Drive sign-in');
    expect(brought).not.toContain('the last Google Drive sync');
    expect(lines.join('\n')).not.toContain('FAKE');
  });

  it('use the older daily notes folder for a notebook that still has it', () => {
    const c = normalizeConfig({ notesRoot: notes }, settings);
    importOlderState(c, { settingsDir: settings, stateDir: state, log: () => undefined });
    expect(c.dailyFolder).toBe('Calendar');
    const own = normalizeConfig({ notesRoot: notes, dailyFolder: 'Daily' }, settings);
    importOlderState(own, { settingsDir: settings, stateDir: join(base, 'state-2'), log: () => undefined });
    expect(own.dailyFolder).toBe('Daily');
  });

  it('use the older templates folder for a notebook that has it', () => {
    // Not from an older install (no old keys, nothing brought in): Templates, as always.
    const plain = normalizeConfig({ notesRoot: notes }, settings);
    mkdirSync(join(notes, 'Planning', 'templates'), { recursive: true });
    importOlderState(plain, { settingsDir: join(base, 'elsewhere'), stateDir: join(base, 'state-0'), log: () => undefined });
    expect(plain.templatesFolder).toBe('Templates');

    const c = config();
    const brought = importOlderState(c, { settingsDir: settings, stateDir: state, log: () => undefined });
    expect(c.templatesFolder).toBe('Planning/templates');
    expect(brought).toContain('templates in "Planning/templates"');
    // Started again, with everything brought in already: still there.
    const again = config();
    importOlderState(again, { settingsDir: settings, stateDir: state, log: () => undefined });
    expect(again.templatesFolder).toBe('Planning/templates');
    // A setting of its own wins, as does a Templates folder the notebook has.
    const own = config({ templatesFolder: 'Patterns' });
    importOlderState(own, { settingsDir: settings, stateDir: join(base, 'state-2'), log: () => undefined });
    expect(own.templatesFolder).toBe('Patterns');
    // Not in the private folder: that one is never counted.
    mkdirSync(join(notes, 'Private', 'templates'), { recursive: true });
    const withPrivate = config();
    importOlderState(withPrivate, { settingsDir: settings, stateDir: join(base, 'state-5'), log: () => undefined });
    expect(withPrivate.templatesFolder).toBe('Planning/templates');
    rmSync(join(notes, 'Private'), { recursive: true });
    // Several such folders: none is used, and the log says to choose.
    mkdirSync(join(notes, 'Archive', 'TEMPLATES'), { recursive: true });
    const lines: string[] = [];
    const several = config();
    importOlderState(several, { settingsDir: settings, stateDir: join(base, 'state-4'), log: (m) => lines.push(m) });
    expect(several.templatesFolder).toBe('Templates');
    expect(lines.join('\n')).toMatch(/2 folders named "templates".*templatesFolder/);
    rmSync(join(notes, 'Archive'), { recursive: true });
    mkdirSync(join(notes, 'Templates'));
    const both = config();
    importOlderState(both, { settingsDir: settings, stateDir: join(base, 'state-3'), log: () => undefined });
    expect(both.templatesFolder).toBe('Templates');
  });

  it('give an older notebook in the list its templates folder when it has one', () => {
    mkdirSync(join(settings, 'Acme', 'Planning', 'Templates'), { recursive: true });
    importOlderState(config(), { settingsDir: settings, stateDir: state, log: () => undefined });
    const list = json(join(state, 'notebooks.json'))['notebooks'] as Record<string, unknown>[];
    expect(list.find((n) => n['id'] === 'acme-co')).toMatchObject({ templatesFolder: 'Planning/Templates' });
    expect(list.find((n) => n['id'] === 'default')?.['templatesFolder']).toBeUndefined();
  });
});
