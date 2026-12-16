import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FOLDER_FILE, VaultHost } from '../src/mcp/host.js';
import { createMcpServer } from '../src/mcp/server.js';
import { VaultRules } from '../src/mcp/vault.js';
import { RECOMMENDED_AI, type AiRules } from '../src/notebooks/layout.js';
import { FakeDrive } from './fake-drive.js';
import { FAKE, secretsJson } from './fake-google.js';

/**
 * A notebook's AI access rules (its `ai` setting), as the MCP server keeps to them in both modes:
 * read Atlas, Calendar, Efforts and AIOS; change AIOS only; never private; and a notebook without
 * the setting exactly as before.
 */

let base: string;
let state: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'notebook-ai-access-'));
  state = join(base, 'state');
  mkdirSync(state, { recursive: true });
});

afterEach(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

/** The app's list of notebooks, with `ai` on config.json's notebook (and another's). */
function rules(ai: AiRules | null | unknown, others: object[] = []): void {
  const own = ai === null ? [] : [{ id: 'default', name: 'Garden Journal', ai }];
  writeFileSync(join(state, 'notebooks.json'), JSON.stringify({ notebooks: [...own, ...others] }));
}

const FILES: Record<string, string> = {
  'Welcome.md': '# Welcome\ntomato',
  'Atlas/Garden/Soil.md': 'tomato soil',
  'Calendar/2026-03-14.md': 'tomato day',
  'Efforts/Shed.md': 'tomato shed',
  'AIOS/Brief.md': 'tomato brief',
  'AIOS/templates/Daily.md': '# {{date}}',
  'AIOS-old/Notes.md': 'tomato old',
  'Recipes/Soup.md': 'tomato soup',
  'private/Diary.md': 'tomato secret',
};

async function client(host: VaultHost) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createMcpServer(host, 'test').connect(a);
  const c = new Client({ name: 'test', version: '1' });
  await c.connect(b);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await c.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    return { text: res.content.map((x) => x.text).join('\n'), error: res.isError === true };
  };
}

type Call = Awaited<ReturnType<typeof client>>;

/** What both modes must do with the recommended rules. */
async function keepsToTheRules(call: Call): Promise<void> {
  const top = (await call('list_notes', { path: '' })).text;
  for (const shown of ['Atlas', 'Calendar', 'Efforts', 'AIOS', 'Welcome.md']) expect(top).toContain(shown);
  for (const hidden of ['Recipes', 'AIOS-old', 'private']) expect(top).not.toContain(hidden);
  expect(top).toMatch(/Welcome\.md.*READ-ONLY/);

  // Reading: the four folders and the notes at the top; nothing else, by any spelling.
  for (const path of ['Atlas/Garden/Soil.md', 'Calendar/2026-03-14.md', 'Efforts/Shed.md', 'AIOS/Brief.md', 'Welcome.md']) {
    expect((await call('read_note', { path })).error, path).toBe(false);
  }
  for (const path of ['Recipes/Soup.md', 'AIOS-old/Notes.md', 'private/Diary.md', 'Private/Diary.md']) {
    const res = await call('read_note', { path });
    expect(res.error, path).toBe(true);
    expect(res.text).not.toContain('tomato');
  }
  expect((await call('read_note', { path: 'Recipes/Soup.md' })).text).toContain('outside the folders AI apps may read');
  expect((await call('list_notes', { path: 'Recipes' })).error).toBe(true);
  expect((await call('read_note', { path: 'AIOS/../Recipes/Soup.md' })).text).toContain('tries to leave the notebook');
  // Look-alike letters are other folders: fullwidth A, Greek capital iota.
  expect((await call('read_note', { path: 'ＡIOS/Brief.md' })).error).toBe(true);
  expect((await call('create_note', { path: 'AΙOS/x.md', content: 'x' })).error).toBe(true);

  // Search leaves out what can't be read.
  expect((await call('search_notes', { query: 'Soil' })).text).toContain('Atlas/Garden/Soil.md');
  expect((await call('search_notes', { query: 'Brief' })).text).toContain('AIOS/Brief.md');
  for (const query of ['Soup', 'Notes', 'Diary']) expect((await call('search_notes', { query })).text, query).toContain('Nothing matched');

  // Writing: AIOS only.
  expect((await call('create_note', { path: 'AIOS/Daily brief.md', content: 'Plan the week' })).error).toBe(false);
  expect((await call('append_note', { path: 'AIOS/Brief.md', content: 'more' })).error).toBe(false);
  for (const path of ['Atlas/Garden/Soil.md', 'Calendar/2026-03-15.md', 'Welcome.md', 'Top.md', 'AIOS-old/Notes.md', 'AIOS-evil/x.md', 'Recipes/Soup.md']) {
    const res = await call('write_note', { path, content: 'overwritten' });
    expect(res.error, path).toBe(true);
  }
  expect((await call('write_note', { path: 'Atlas/Garden/Soil.md', content: 'x' })).text).toContain('Writing is limited to: AIOS');
  expect((await call('create_note', { path: 'private/x.md', content: 'x' })).text).toContain('not available to this server');
  const status = (await call('vault_status')).text;
  expect(status).toContain('Writing is limited to: AIOS');
  expect(status).toContain("notebook's own AI access rules");
}

describe('VaultRules with a notebook’s AI access rules', () => {
  const make = (anyCase: boolean) => {
    const r = new VaultRules(['private'], [], [], anyCase);
    r.access = { read: ['Atlas', 'Calendar', 'Efforts', 'AIOS', 'Notes/Shared'], write: ['AIOS'] };
    return r;
  };

  it('matches whole folder names only, and no look-alikes', () => {
    const r = make(true);
    expect(r.canRead('Atlas', true)).toBe(true);
    expect(r.canRead('atlas/x.md', false)).toBe(true);
    expect(r.canRead('Atlas-evil/x.md', false)).toBe(false);
    expect(r.canRead('Atlasx/x.md', false)).toBe(false);
    expect(r.canRead('Ａtlas/x.md', false)).toBe(false);
    expect(r.inWriteScope('AIOS/x.md')).toBe(true);
    expect(r.inWriteScope('AIOS-evil/x.md')).toBe(false);
    expect(r.inWriteScope('AIOSx.md')).toBe(false);
    expect(r.inWriteScope('Atlas/AIOS/x.md')).toBe(false);
    expect(r.inWriteScope('AΙOS/x.md')).toBe(false);
    expect(r.inWriteScope('Top.md')).toBe(false);
  });

  it('lets a folder on the way be listed, and only notes at the top be read outside the lists', () => {
    const r = make(true);
    expect(r.canRead('Notes', true)).toBe(true);
    expect(r.canRead('Notes/Shared/a.md', false)).toBe(true);
    expect(r.canRead('Notes/other.md', false)).toBe(false);
    expect(r.canRead('Notes/Other', true)).toBe(false);
    expect(r.canRead('Welcome.md', false)).toBe(true);
    expect(r.canRead('Recipes', true)).toBe(false);
  });

  it('keeps letter case where the disk does', () => {
    const r = make(false);
    expect(r.canRead('Atlas/x.md', false)).toBe(true);
    expect(r.canRead('atlas/x.md', false)).toBe(false);
    expect(r.inWriteScope('aios/x.md')).toBe(false);
    // macOS keeps names decomposed: the same name in either Unicode form is the same folder.
    r.access = { read: ['Café'], write: ['Café'] };
    expect(r.inWriteScope('Café/x.md')).toBe(true);
  });

  it('changes nothing without them, and MCP_READ_PATHS limits reading the same way', () => {
    const none = VaultRules.fromEnv({});
    expect(none.canRead('Recipes/x.md', false)).toBe(true);
    expect(none.inWriteScope('Recipes/x.md')).toBe(true);
    expect(none.readScope()).toBeNull();
    const env = VaultRules.fromEnv({ MCP_READ_PATHS: 'Atlas', MCP_WRITE_PATHS: 'AIOS' });
    expect(env.canRead('Atlas/x.md', false)).toBe(true);
    expect(env.canRead('AIOS/x.md', false)).toBe(true);
    expect(env.canRead('Recipes/x.md', false)).toBe(false);
    expect(env.readScope()).toEqual(['Atlas', 'AIOS']);
  });
});

describe('AI access, local mode', () => {
  let root: string;
  beforeEach(() => {
    root = join(base, 'Garden Journal');
    for (const [path, text] of Object.entries(FILES)) {
      mkdirSync(join(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    writeFileSync(join(base, 'config.json'), JSON.stringify({ notesRoot: root }));
  });
  const host = () => new VaultHost({ env: { MARKDOWN_NOTEBOOK_CONFIG: join(base, 'config.json'), MARKDOWN_NOTEBOOK_STATE_DIR: state, MCP_APP_API: 'off' } });

  it('keeps to the recommended rules', async () => {
    rules(RECOMMENDED_AI);
    await keepsToTheRules(await client(host()));
    expect(readFileSync(join(root, 'Atlas/Garden/Soil.md'), 'utf8')).toBe('tomato soil');
    expect(readFileSync(join(root, 'AIOS/Daily brief.md'), 'utf8')).toBe('Plan the week');
  });

  it('finds the rules of another notebook by its folder', async () => {
    const other = join(base, 'Acme Co');
    mkdirSync(join(other, 'Inbox'), { recursive: true });
    mkdirSync(join(other, 'Clients'), { recursive: true });
    writeFileSync(join(other, 'Clients', 'Kit.md'), 'Kit Harlow');
    rules(null, [{ id: 'acme-co', name: 'Acme Co', root: other, ai: { read: [], write: ['Inbox'] } }]);
    const call = await client(new VaultHost({ env: { MCP_NOTEBOOK: other, MARKDOWN_NOTEBOOK_CONFIG: join(base, 'none.json'), MARKDOWN_NOTEBOOK_STATE_DIR: state } }));
    expect((await call('read_note', { path: 'Clients/Kit.md' })).error).toBe(true);
    expect((await call('create_note', { path: 'Inbox/a.md', content: 'a' })).error).toBe(false);
  });

  it('is exactly as before for a notebook without them', async () => {
    rules(null);
    const call = await client(host());
    expect((await call('read_note', { path: 'Recipes/Soup.md' })).text).toContain('tomato soup');
    expect((await call('write_note', { path: 'Atlas/Garden/Soil.md', content: 'changed' })).error).toBe(false);
    expect((await call('read_note', { path: 'private/Diary.md' })).error).toBe(true);
    expect((await call('vault_status')).text).not.toContain('limited');
  });

  it('applies a change made in the app without a restart, and reaches nothing when the rules are broken', async () => {
    rules(null);
    const h = host();
    const call = await client(h);
    expect((await call('read_note', { path: 'Recipes/Soup.md' })).error).toBe(false);
    rules(RECOMMENDED_AI);
    h.refreshAccess(true);
    expect((await call('read_note', { path: 'Recipes/Soup.md' })).error).toBe(true);
    rules({ read: 'everything' });
    h.refreshAccess(true);
    expect((await call('read_note', { path: 'Atlas/Garden/Soil.md' })).error).toBe(true);
    expect((await call('create_note', { path: 'AIOS/x.md', content: 'x' })).error).toBe(true);
    // A list of notebooks that can't be read at all: nothing, rather than everything.
    rules(null);
    h.refreshAccess(true);
    expect((await call('read_note', { path: 'Recipes/Soup.md' })).error).toBe(false);
    writeFileSync(join(state, 'notebooks.json'), '{ "notebooks": [ broken');
    h.refreshAccess(true);
    expect((await call('read_note', { path: 'Recipes/Soup.md' })).error).toBe(true);
    expect((await call('read_note', { path: 'Welcome.md' })).error).toBe(false);
  });
});

describe('AI access, Google Drive mode', () => {
  let drive: FakeDrive;
  beforeEach(() => {
    drive = new FakeDrive();
    for (const [path, text] of Object.entries(FILES)) drive.remoteWrite(path, text);
    writeFileSync(join(base, 'secrets.json'), secretsJson());
    writeFileSync(join(base, 'config.json'), JSON.stringify({ drive: { secretsPath: join(base, 'secrets.json') } }));
  });

  async function ready(): Promise<{ call: Call; host: VaultHost; folderId: string }> {
    const host = new VaultHost({ env: { MCP_MODE: 'drive', MARKDOWN_NOTEBOOK_CONFIG: join(base, 'config.json'), MARKDOWN_NOTEBOOK_STATE_DIR: state }, fetcher: drive.fetch, endpoints: FAKE });
    const call = await client(host);
    const url = /https:\/\/\S+/.exec((await call('drive_login_start')).text)![0];
    await call('drive_login_finish', { redirectUrl: drive.consent(url) });
    const id = /^(\S+)\s+Markdown Notebook/m.exec((await call('drive_list_folders')).text)![1]!;
    await call('drive_set_folder', { id });
    const folderId = (JSON.parse(readFileSync(join(state, FOLDER_FILE), 'utf8')) as { id: string }).id;
    return { call, host, folderId };
  }

  /** The app on this computer syncs config.json's notebook with that Drive folder. */
  function syncedWith(folderId: string): void {
    mkdirSync(join(state, 'notebook-state', 'default', 'drive'), { recursive: true });
    writeFileSync(join(state, 'notebook-state', 'default', 'drive', 'sync.json'), JSON.stringify({ version: 1, folderId }));
  }

  it('keeps to the rules of the notebook the app syncs with that folder', async () => {
    const { call, host, folderId } = await ready();
    rules(RECOMMENDED_AI);
    syncedWith(folderId);
    host.refreshAccess(true);
    await keepsToTheRules(call);
    expect(drive.remoteRead('AIOS/Daily brief.md')).toBe('Plan the week');
    expect(drive.remoteRead('Atlas/Garden/Soil.md')).toBe('tomato soil');
  });

  it('is as before when no notebook here syncs with it, or MCP_READ_PATHS limits it', async () => {
    rules(RECOMMENDED_AI);
    syncedWith('some-other-folder');
    const { call } = await ready();
    expect((await call('read_note', { path: 'Recipes/Soup.md' })).text).toContain('tomato soup');
    expect((await call('read_note', { path: 'private/Diary.md' })).error).toBe(true);
  });
});
