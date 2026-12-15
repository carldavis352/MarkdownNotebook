import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { configPath, ConfigError, DEFAULT_PORT, historyGitDir, loadConfig, normalizeConfig, notesState, portFromEnv, stateDir, userConfigPath } from '../src/config.js';
import { setNotesRoot } from '../src/setup.js';

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'notebook-config-'));
});

describe('the settings', () => {
  it('have defaults for everything', () => {
    const config = normalizeConfig({}, folder);
    expect(config).toMatchObject({ notesRoot: null, port: DEFAULT_PORT, bind: ['127.0.0.1'], allowedHosts: [], history: true, historyGitDir: null });
    expect(config.port).toBe(8870);
  });

  it('allow notebooks from the home folder unless told otherwise', () => {
    expect(normalizeConfig({}, folder)).toMatchObject({ notebookRoots: [homedir()], notebooksDir: null });
    expect(normalizeConfig({ notebookRoots: ['Notebooks', '~/Work'], notebooksDir: 'New' }, folder)).toMatchObject({
      notebookRoots: [join(folder, 'Notebooks'), join(homedir(), 'Work')],
      notebooksDir: join(folder, 'New'),
    });
  });

  it('read the example file', () => {
    const example = JSON.parse(readFileSync(join(import.meta.dirname, '../../config.example.json'), 'utf8'));
    const config = normalizeConfig(example, folder);
    expect(config.port).toBe(8870);
    expect(config.bind).toEqual(['127.0.0.1']);
    expect(config.attachmentsDir).toBe('attachments');
  });

  it('make relative paths absolute, from the settings file', () => {
    const config = normalizeConfig({ notesRoot: 'Garden Journal', historyGitDir: 'history.git' }, folder);
    expect(config.notesRoot).toBe(join(folder, 'Garden Journal'));
    expect(config.historyGitDir).toBe(join(folder, 'history.git'));
  });

  it('refuse wrong values with a message that names the setting', () => {
    for (const [raw, word] of [
      [{ port: 0 }, 'port'],
      [{ port: '8870' }, 'port'],
      [{ bind: [] }, 'bind'],
      [{ notesRoot: 5 }, 'notesRoot'],
      [{ history: 'yes' }, 'history'],
      [{ attachmentsDir: '../x' }, 'attachmentsDir'],
      [{ allowedHosts: ['a b'] }, 'allowedHosts'],
      [{ notebookRoots: 'C:\\Users\\you' }, 'notebookRoots'],
      [{ notebookRoots: [''] }, 'notebookRoots'],
      [{ notebooksDir: 5 }, 'notebooksDir'],
    ] as const) {
      expect(() => normalizeConfig(raw, folder)).toThrow(ConfigError);
      expect(() => normalizeConfig(raw, folder)).toThrow(word);
    }
    expect(() => normalizeConfig([], folder)).toThrow(ConfigError);
  });

  it('keep the history outside the notes folder', () => {
    expect(() => normalizeConfig({ notesRoot: 'Notes', historyGitDir: 'Notes/history.git' }, folder)).toThrow(/historyGitDir/);
    expect(() => normalizeConfig({ notesRoot: 'Notes', historyGitDir: 'Notes' }, folder)).toThrow(/historyGitDir/);
    expect(() => normalizeConfig({ notesRoot: 'state/history.git/Notes', historyGitDir: 'state/history.git' }, folder)).toThrow(/historyGitDir/);
    expect(() => normalizeConfig({ historyGitDir: 'h.git', historyBackupPath: 'h.git/backup.bundle' }, folder)).toThrow(/historyBackupPath/);
    expect(normalizeConfig({ notesRoot: 'Notes', historyGitDir: 'Notes-history.git', historyBackupPath: 'Notes/history.bundle' }, folder).historyBackupPath).toBe(
      join(folder, 'Notes', 'history.bundle'),
    );
  });

  it('put the history in the app\u2019s state folder by default', () => {
    expect(historyGitDir({ historyGitDir: null }, { LOCALAPPDATA: 'C:\\Users\\you\\AppData\\Local' }, 'win32')).toMatch(/Markdown Notebook[\\/]history\.git$/);
    expect(stateDir({ XDG_STATE_HOME: '/srv/state' }, 'linux')).toBe(join('/srv/state', 'markdown-notebook'));
    expect(stateDir({}, 'linux')).toMatch(/\.local[\\/]state[\\/]markdown-notebook$/);
    expect(stateDir({ MARKDOWN_NOTEBOOK_STATE_DIR: join(folder, 'state'), LOCALAPPDATA: 'C:\\x' }, 'win32')).toBe(join(folder, 'state'));
    expect(historyGitDir({ historyGitDir: join(folder, 'mine.git') })).toBe(join(folder, 'mine.git'));
  });

  it('take only folder names the notebook can use for daily notes, templates and attachments', () => {
    for (const key of ['dailyFolder', 'templatesFolder', 'attachmentsDir']) {
      for (const bad of ['.git', '.obsidian', 'con', 'NUL.txt', 'Daily ', 'Daily.', ' Daily', 'Journal/.git', 'Journal//Daily', '../Daily', '/Daily', 'C:\\Daily', 'a:b', '', 7]) {
        expect(() => normalizeConfig({ [key]: bad }, folder), `${key}: ${String(bad)}`).toThrow(ConfigError);
        expect(() => normalizeConfig({ [key]: bad }, folder)).toThrow(key);
      }
    }
    expect(() => normalizeConfig({ dailyFolder: '.git' }, folder)).toThrow(/names starting with a dot/);
    const config = normalizeConfig({ dailyFolder: 'Journal/Daily', templatesFolder: 'Garden Journal Templates' }, folder);
    expect(config.dailyFolder).toBe('Journal/Daily');
    expect(config.templatesFolder).toBe('Garden Journal Templates');
  });

  it('are read from a file, with or without a byte-order mark, and a missing file is fine', () => {
    const file = join(folder, 'config.json');
    expect(loadConfig(file).notesRoot).toBeNull();
    writeFileSync(file, '﻿{ "port": 9000 }');
    expect(loadConfig(file).port).toBe(9000);
    writeFileSync(file, '{ nope');
    expect(() => loadConfig(file)).toThrow(/not valid JSON/);
  });

  it('come from the environment, the user settings, then beside the app', () => {
    const env = { LOCALAPPDATA: join(folder, 'local'), XDG_CONFIG_HOME: join(folder, 'xdg') };
    expect(userConfigPath(env, 'win32')).toBe(join(folder, 'local', 'Markdown Notebook', 'config.json'));
    expect(userConfigPath(env, 'linux')).toBe(join(folder, 'xdg', 'markdown-notebook', 'config.json'));
    const app = join(folder, 'app');
    mkdirSync(app);
    expect(configPath(app, env, 'linux')).toBe(userConfigPath(env, 'linux')); // nothing exists yet
    writeFileSync(join(app, 'config.json'), '{}');
    expect(configPath(app, env, 'linux')).toBe(join(app, 'config.json'));
    mkdirSync(join(folder, 'xdg', 'markdown-notebook'), { recursive: true });
    writeFileSync(userConfigPath(env, 'linux'), '{}');
    expect(configPath(app, env, 'linux')).toBe(userConfigPath(env, 'linux'));
    expect(configPath(app, { ...env, MARKDOWN_NOTEBOOK_CONFIG: join(folder, 'other.json') }, 'linux')).toBe(join(folder, 'other.json'));
  });

  it('take the port from MARKDOWN_NOTEBOOK_PORT when it is one', () => {
    expect(portFromEnv({ MARKDOWN_NOTEBOOK_PORT: '8871' })).toBe(8871);
    expect(portFromEnv({ MARKDOWN_NOTEBOOK_PORT: 'x' })).toBeUndefined();
    expect(portFromEnv({ MARKDOWN_NOTEBOOK_PORT: '70000' })).toBeUndefined();
    expect(portFromEnv({})).toBeUndefined();
  });

  it('say whether the notes folder is there', () => {
    expect(notesState({ notesRoot: null })).toBe('not-set');
    expect(notesState({ notesRoot: join(folder, 'gone') })).toBe('missing');
    writeFileSync(join(folder, 'file'), '');
    expect(notesState({ notesRoot: join(folder, 'file') })).toBe('missing');
    expect(notesState({ notesRoot: folder })).toBe('ready');
  });
});

describe('setup, as the installer runs it', () => {
  it('makes the notes folder and keeps the history outside it', () => {
    const file = join(folder, 'settings', 'config.json');
    const notes = join(folder, 'Garden Journal');
    setNotesRoot(notes, file);
    const config = loadConfig(file);
    expect(config.notesRoot).toBe(notes);
    expect(config.historyGitDir).toBe(join(folder, 'settings', 'history.git'));
    expect(notesState(config)).toBe('ready');
  });

  it('keeps the other settings', () => {
    const file = join(folder, 'config.json');
    writeFileSync(file, JSON.stringify({ port: 9001, historyGitDir: join(folder, 'mine.git') }));
    setNotesRoot(join(folder, 'n'), file);
    expect(loadConfig(file)).toMatchObject({ port: 9001, historyGitDir: join(folder, 'mine.git') });
    expect(() => setNotesRoot('relative', file)).toThrow();
  });
});
