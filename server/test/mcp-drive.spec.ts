import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FOLDER_FILE, TOKEN_FILE, VaultHost } from '../src/mcp/host.js';
import { createMcpServer } from '../src/mcp/server.js';
import { FakeDrive } from './fake-drive.js';
import { FAKE, secretsJson } from './fake-google.js';

let base: string;
let state: string;
let drive: FakeDrive;
let outputs: string[];

function settings(scope?: 'file' | 'full'): string {
  const config = join(base, 'config.json');
  writeFileSync(config, JSON.stringify({ drive: { secretsPath: join(base, 'secrets.json'), ...(scope ? { scope } : {}) } }));
  return config;
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'notebook-mcp-drive-'));
  state = join(base, 'state');
  writeFileSync(join(base, 'secrets.json'), secretsJson());
  drive = new FakeDrive();
  outputs = [];
  drive.remoteWrite('Welcome.md', '# Welcome\nTomatoes after the frost.\n');
  drive.remoteWrite('Recipes/Tomato soup.md', 'Tomatoes, basil.');
  drive.remoteWrite('private/Diary.md', 'Secret tomato plans');
  drive.remoteWrite('Private./Letters/To Kit.md', 'Dear Kit, tomato');
  drive.remoteWrite('.layout/private/Diary.md.json', '{"tomato":"layout of Secret Diary"}');
  drive.remoteWrite('.layout/Welcome.md', 'layout tomato');
  drive.remoteWrite('photo.png', Buffer.from([0x89, 0x50]), 'image/png');
});

afterEach(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

async function connect(extra: NodeJS.ProcessEnv = {}, scope?: 'file' | 'full') {
  const env = { MCP_MODE: 'drive', MARKDOWN_NOTEBOOK_CONFIG: settings(scope), MARKDOWN_NOTEBOOK_STATE_DIR: state, ...extra };
  const host = new VaultHost({ env, fetcher: drive.fetch, endpoints: FAKE });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createMcpServer(host, 'test').connect(a);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(b);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    const text = res.content.map((c) => c.text).join('\n');
    outputs.push(text);
    return { text, error: res.isError === true };
  };
  return { host, call };
}

/** Sign in and choose the app's folder, as a person and an assistant would. */
async function ready(extra: NodeJS.ProcessEnv = {}, scope?: 'file' | 'full') {
  const c = await connect(extra, scope);
  const start = await c.call('drive_login_start');
  const url = /https:\/\/\S+/.exec(start.text)![0];
  const finished = await c.call('drive_login_finish', { redirectUrl: drive.consent(url) });
  expect(finished.text).toContain('Signed in as robin.vale@example.com');
  const folders = await c.call('drive_list_folders');
  const id = /^(\S+)\s+Markdown Notebook/m.exec(folders.text)![1]!;
  expect((await c.call('drive_set_folder', { id })).text).toBe('Now serving "Markdown Notebook".');
  return c;
}

describe('the MCP server, Google Drive mode', () => {
  it('starts with nothing set up and says what a person must do', async () => {
    const { call } = await connect();
    expect((await call('vault_status')).text).toContain('Not signed in to Google Drive yet');
    expect((await call('list_notes', { path: '' })).error).toBe(true);
    rmSync(join(base, 'secrets.json'));
    const none = await connect();
    expect((await none.call('vault_status')).text).toContain('No Google OAuth client');
  });

  it('signs in with a pasted address, keeping the token to itself', async () => {
    const { call } = await ready();
    const tokenFile = join(state, TOKEN_FILE);
    expect(existsSync(tokenFile)).toBe(true);
    if (process.platform !== 'win32') expect(statSync(tokenFile).mode & 0o077).toBe(0);
    expect(JSON.parse(readFileSync(join(state, FOLDER_FILE), 'utf8')).name).toBe('Markdown Notebook');
    expect((await call('vault_status')).text).toContain('only the folders and files Markdown Notebook made');
    // No token, code, verifier or client secret ever reaches the assistant.
    expect(outputs.flatMap((o) => drive.leaks(o))).toEqual([]);
  });

  it('asks Google for the whole Drive only when the settings say so', async () => {
    const { call } = await connect({}, 'full');
    const start = await call('drive_login_start');
    expect(new URL(/https:\/\/\S+/.exec(start.text)![0]).searchParams.get('scope')).toBe('https://www.googleapis.com/auth/drive');
    const narrow = await connect();
    const url = new URL(/https:\/\/\S+/.exec((await narrow.call('drive_login_start')).text)![0]);
    expect(url.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/drive.file');
  });

  it('asks to sign in again when the permission setting changed', async () => {
    await ready();
    const { call } = await connect({}, 'full');
    expect((await call('vault_status')).text).toContain('different Google Drive permission');
  });

  it('refuses an address from another sign-in', async () => {
    const { call } = await connect();
    await call('drive_login_start');
    const res = await call('drive_login_finish', { redirectUrl: 'http://127.0.0.1:1234/?state=nope&code=4/abc' });
    expect(res.error).toBe(true);
    expect(existsSync(join(state, TOKEN_FILE))).toBe(false);
  });

  it('lists, reads and searches, never the private folder', async () => {
    const { call } = await ready();
    const top = await call('list_notes', { path: '' });
    expect(top.text).toContain('DIR   Recipes');
    expect(top.text).toContain('file  Welcome.md');
    expect(top.text).not.toMatch(/private/i);
    expect((await call('read_note', { path: 'Recipes/Tomato soup.md' })).text).toContain('Tomatoes, basil.');
    for (const p of ['private/Diary.md', 'Private/Diary.md', 'PRIVATE/Diary.md', 'Private./Letters/To Kit.md', '../Welcome.md', 'Recipes\\Tomato soup.md', 'photo.png']) {
      const res = await call('read_note', { path: p });
      expect(res.error, p).toBe(true);
      expect(res.text).not.toMatch(/Secret|Dear Kit/);
    }
    const hits = await call('search_notes', { query: 'tomato' });
    expect(hits.text).toContain('Recipes/Tomato soup.md');
    expect(hits.text).not.toMatch(/Diary|Kit/);
  });

  it('never shows the .layout folder or any other dot-folder', async () => {
    const { call } = await ready();
    expect((await call('list_notes', { path: '' })).text).not.toContain('.layout');
    for (const p of ['.layout/Welcome.md', '.layout/private/Diary.md.json', '.Layout/Welcome.md']) {
      const res = await call('read_note', { path: p });
      expect(res.error, p).toBe(true);
      expect(res.text).not.toMatch(/layout tomato|Secret/);
    }
    expect((await call('list_notes', { path: '.layout/private' })).error).toBe(true);
    expect((await call('search_notes', { query: 'tomato' })).text).not.toContain('.layout');
    expect((await call('write_note', { path: '.layout/Welcome.md', content: 'x' })).error).toBe(true);
    const allowed = await connect({ MCP_ALLOW_FOLDER_CHANGE: '1' });
    expect((await allowed.call('drive_set_folder', { id: drive.find('.layout')!.id })).text).toContain('not available');
  });

  it('will not serve the private folder itself', async () => {
    const { call } = await ready({ MCP_ALLOW_FOLDER_CHANGE: '1' });
    const priv = drive.find('private')!;
    expect((await call('drive_set_folder', { id: priv.id })).text).toContain('not available');
    const letters = drive.find('Private./Letters')!;
    expect((await call('drive_set_folder', { id: letters.id })).error).toBe(true);
  });

  it('appends, creates and replaces, and never makes folders on the way', async () => {
    const { call } = await ready();
    expect((await call('append_note', { path: 'Welcome.md', content: 'Water daily.' })).text).toBe('Added to Welcome.md');
    expect(drive.remoteRead('Welcome.md')).toBe('# Welcome\nTomatoes after the frost.\nWater daily.');
    expect((await call('create_note', { path: 'Recipes/Pesto.md', content: 'Basil' })).text).toBe('Created Recipes/Pesto.md');
    expect((await call('create_note', { path: 'Recipes/Pesto.md', content: 'x' })).text).toContain('already exists');
    expect((await call('write_note', { path: 'Recipes/Pesto.md', content: 'Basil, nuts' })).text).toBe('Replaced Recipes/Pesto.md');
    expect(drive.remoteRead('Recipes/Pesto.md')).toBe('Basil, nuts');
    expect((await call('create_note', { path: 'Nowhere/New.md', content: 'x' })).text).toContain('folders are not made automatically');
    expect((await call('write_note', { path: 'private/Diary.md', content: 'x' })).error).toBe(true);
    expect(drive.remoteRead('private/Diary.md')).toBe('Secret tomato plans');
  });

  it('writes only notes', async () => {
    const { call } = await ready();
    for (const p of ['Recipes/data.json', 'settings.yml', 'page.html', 'feed.xml', 'notes.txt']) {
      const res = await call('write_note', { path: p, content: 'x' });
      expect(res.error, p).toBe(true);
      expect(res.text).toMatch(/not a note|not a text file/);
    }
    expect((await call('list_notes', { path: '' })).text).toMatch(/photo\.png\s+\d+b\s+READ-ONLY/);
  });

  it('keeps the chosen folder unless a person allows a change', async () => {
    const { call } = await ready();
    const recipes = drive.find('Recipes')!;
    const res = await call('drive_set_folder', { id: recipes.id });
    expect(res.error).toBe(true);
    expect(res.text).toContain('already chosen');
    expect((await call('vault_status')).text).toContain('"Markdown Notebook"');
    const allowed = await connect({ MCP_ALLOW_FOLDER_CHANGE: '1' });
    expect((await allowed.call('drive_set_folder', { id: recipes.id })).text).toBe('Now serving "Recipes".');
  });

  it('limits writing to MCP_WRITE_PATHS', async () => {
    const { call } = await ready({ MCP_WRITE_PATHS: 'Recipes' });
    expect((await call('write_note', { path: 'Welcome.md', content: 'x' })).text).toContain('outside where this server may write');
    expect((await call('append_note', { path: 'Recipes/Tomato soup.md', content: 'Salt.' })).error).toBe(false);
  });
});
