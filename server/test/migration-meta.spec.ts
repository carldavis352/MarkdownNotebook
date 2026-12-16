import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import type { TreeFolder, TreeNode, TreeNote } from '../src/notes/folders.js';
import { VaultRules } from '../src/mcp/vault.js';
import { LocalVault } from '../src/mcp/vault-local.js';
import { MIGRATION_META_FILE, MIGRATION_META_MAX_BYTES, migratedMeta } from '../src/notes/migration-meta.js';

let base: string;
let root: string;
let server: ReturnType<typeof createApp>;

const meta = (entries: Record<string, unknown>) => writeFileSync(join(root, MIGRATION_META_FILE), JSON.stringify(entries, null, 2));
const stored = () => JSON.parse(readFileSync(join(root, MIGRATION_META_FILE), 'utf8')) as Record<string, unknown>;
const entry = (subname: string, more: Record<string, unknown> = {}) => ({ date: '', subname, theme: '', tags: [], starred: false, ...more });

function find(node: TreeNode, path: string): TreeNote | undefined {
  if (node.type === 'note') return node.path === path ? node : undefined;
  for (const child of node.children) {
    const hit = find(child, path);
    if (hit) return hit;
  }
  return undefined;
}

const tree = async () => (await request(server).get('/api/tree').expect(200)).body as TreeFolder;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'notebook-migration-'));
  root = join(base, 'Garden Journal');
  mkdirSync(join(root, 'Plans', 'Beds'), { recursive: true });
  writeFileSync(join(root, 'Plans', 'seed-swap.md'), 'No frontmatter here.\n');
  writeFileSync(join(root, 'Plans', 'Beds', 'north-bed.md'), 'Kale and chard.\n');
  writeFileSync(join(root, 'Plans', 'own-title.md'), '---\ntitle: Its own title\n---\nText\n');
  writeFileSync(join(root, 'Welcome.md'), '# Welcome\n');
  server = createApp(normalizeConfig({ notesRoot: root }, base), '1.2.3');
});

describe('migration-meta.json', () => {
  it('gives notes without frontmatter the title, star and theme an older install kept for them', async () => {
    meta({
      'Plans/seed-swap.md': entry('Seed swap', { starred: true, theme: 'Trading with Kit Harlow' }),
      'Plans/Beds/north-bed.md': entry('North bed'),
      'Plans/own-title.md': entry('The old title'),
    });
    const t = await tree();
    expect(find(t, 'Plans/seed-swap.md')).toMatchObject({ title: 'Seed swap', starred: true, theme: 'Trading with Kit Harlow' });
    expect(find(t, 'Plans/Beds/north-bed.md')).toMatchObject({ title: 'North bed' });
    expect(find(t, 'Plans/Beds/north-bed.md')).not.toHaveProperty('starred');
    // The note's own frontmatter wins.
    expect(find(t, 'Plans/own-title.md')).toMatchObject({ title: 'Its own title' });
    expect(find(t, 'Welcome.md')).not.toHaveProperty('title');
    // The note was not rewritten.
    expect(readFileSync(join(root, 'Plans', 'seed-swap.md'), 'utf8')).toBe('No frontmatter here.\n');
  });

  it('fills in only the properties a note lacks: starring a note keeps its old title', async () => {
    meta({ 'Plans/seed-swap.md': entry('Seed swap', { starred: true }) });
    writeFileSync(join(root, 'Plans', 'seed-swap.md'), '---\nstarred: false\n---\nNo frontmatter here.\n');
    const note = find(await tree(), 'Plans/seed-swap.md');
    expect(note).toMatchObject({ title: 'Seed swap' });
    expect(note).not.toHaveProperty('starred');
  });

  it('sees the file change, and is not taken down by a broken, huge, linked or odd one', async () => {
    expect(find(await tree(), 'Plans/seed-swap.md')).not.toHaveProperty('title');
    meta({ 'Plans/seed-swap.md': entry('Seed swap') });
    expect(find(await tree(), 'Plans/seed-swap.md')).toMatchObject({ title: 'Seed swap' });

    writeFileSync(join(root, MIGRATION_META_FILE), '{ "Plans/seed-swap.md": ');
    expect(find(await tree(), 'Plans/seed-swap.md')).not.toHaveProperty('title');

    writeFileSync(join(root, MIGRATION_META_FILE), JSON.stringify({ 'Plans/seed-swap.md': entry('x'.repeat(MIGRATION_META_MAX_BYTES)) }));
    expect(find(await tree(), 'Plans/seed-swap.md')).not.toHaveProperty('title');

    writeFileSync(join(root, MIGRATION_META_FILE), '[1, 2, 3]');
    expect(find(await tree(), 'Plans/seed-swap.md')).not.toHaveProperty('title');

    // Wrong types are left out; `__proto__` and paths that leave the notebook are never used.
    writeFileSync(
      join(root, MIGRATION_META_FILE),
      '{"__proto__": {"subname": "polluted"}, "../outside.md": {"subname": "Out"}, "Plans/seed-swap.md": {"subname": 7, "tags": "x", "starred": "yes"}, "Welcome.md": null}',
    );
    const t = await tree();
    expect(find(t, 'Plans/seed-swap.md')).not.toHaveProperty('title');
    expect(find(t, 'Plans/seed-swap.md')).not.toHaveProperty('starred');
    expect(({} as Record<string, unknown>)['subname']).toBeUndefined();
    expect(migratedMeta(root, '../outside.md')).toBeNull();
    expect(migratedMeta(root, '__proto__')).toBeNull();
  });

  it('does not follow a link in its place', async () => {
    const elsewhere = join(base, 'elsewhere.json');
    writeFileSync(elsewhere, JSON.stringify({ 'Plans/seed-swap.md': entry('From elsewhere') }));
    try {
      symlinkSync(elsewhere, join(root, MIGRATION_META_FILE));
    } catch {
      return; // no permission to make links here (Windows without developer mode)
    }
    expect(find(await tree(), 'Plans/seed-swap.md')).not.toHaveProperty('title');
  });

  it('is used by search, tags and the export', async () => {
    meta({ 'Plans/seed-swap.md': entry('Seed swap', { tags: ['trading'], starred: true, date: '2026-04-05' }) });
    const found = (await request(server).get('/api/search').query({ q: 'seed swap' }).expect(200)).body as { hits: { path: string; title: string; tags: string[] }[] };
    expect(found.hits[0]).toMatchObject({ path: 'Plans/seed-swap.md', title: 'Seed swap', tags: ['trading'] });
    const starred = (await request(server).get('/api/search').query({ q: 'is:starred' }).expect(200)).body as { hits: { path: string }[] };
    expect(starred.hits.map((h) => h.path)).toEqual(['Plans/seed-swap.md']);
    const exported = await request(server).get('/api/export').expect(200);
    expect(exported.text).toContain('# Seed swap');
    expect(exported.text).toContain('2026-04-05');
  });

  it('follows a note that is renamed, moved or made private, and leaves it on a delete', async () => {
    meta({ 'Plans/seed-swap.md': entry('Seed swap'), 'Unknown key': 'kept as it is' });
    await request(server).post('/api/notes/move').send({ from: 'Plans/seed-swap.md', to: 'Plans/swap.md' }).expect(200);
    expect(Object.keys(stored())).toEqual(['Plans/swap.md', 'Unknown key']);
    expect(find(await tree(), 'Plans/swap.md')).toMatchObject({ title: 'Seed swap' });

    await request(server).post('/api/notes/move').send({ from: 'Plans/swap.md', to: 'swap.md', updateLinks: true }).expect(200);
    expect(stored()).toHaveProperty(['swap.md']);

    await request(server).post('/api/notes/move').send({ from: 'swap.md', to: 'Plans/swap.md' }).expect(200);
    await request(server).delete('/api/notes/Plans/swap.md').expect(204);
    expect(Object.keys(stored())).toEqual(['Plans/swap.md', 'Unknown key']);
    expect(stored()['Unknown key']).toBe('kept as it is');
  });

  it('never names a note or folder made private: its entries are dropped', async () => {
    mkdirSync(join(root, 'Secret plans'));
    writeFileSync(join(root, 'Secret plans', 'x.md'), 'x');
    meta({ 'Plans/seed-swap.md': entry('Seed swap'), 'Secret plans/x.md': entry('Hidden title'), 'Welcome.md': entry('Hello') });
    await request(server).post('/api/private').send({ path: 'Plans/seed-swap.md', kind: 'note' }).expect(200);
    await request(server).post('/api/private').send({ path: 'Secret plans', kind: 'folder', updateLinks: true }).expect(200);
    expect(Object.keys(stored())).toEqual(['Welcome.md']);
    expect(readFileSync(join(root, MIGRATION_META_FILE), 'utf8')).not.toMatch(/Seed swap|Hidden title|private/i);
  });

  it('is not listed, read, found or written by the MCP server', async () => {
    meta({ 'Plans/seed-swap.md': entry('Seed swap') });
    const vault = new LocalVault(root, VaultRules.fromEnv({}), null, []);
    expect((await vault.list('')).map((e) => e.path)).not.toContain(MIGRATION_META_FILE);
    await expect(vault.read(MIGRATION_META_FILE)).rejects.toThrow(/not available/);
    await expect(vault.write(MIGRATION_META_FILE, '{}')).rejects.toThrow(/not available/);
    expect((await vault.search('Seed swap', 50)).map((e) => e.path)).not.toContain(MIGRATION_META_FILE);
  });

  it('is never shown to AI tools', () => {
    const rules = VaultRules.fromEnv({});
    for (const name of ['migration-meta.json', 'Migration-Meta.JSON', '/migration-meta.json', 'migration-meta.json. ']) expect(rules.isHidden(name)).toBe(true);
    expect(rules.isHidden('Plans/migration-meta-notes.md')).toBe(false);
  });

  it('follows a folder that is renamed, matching whole names, and drops a deleted folder’s entries', async () => {
    mkdirSync(join(root, 'Plansville'));
    writeFileSync(join(root, 'Plansville', 'other.md'), 'x');
    meta({ 'Plans/seed-swap.md': entry('Seed swap'), 'Plans/Beds/north-bed.md': entry('North bed'), 'Plansville/other.md': entry('Other') });
    await request(server).post('/api/folders/move').send({ from: 'Plans', to: 'Projects' }).expect(200);
    expect(Object.keys(stored()).sort()).toEqual(['Plansville/other.md', 'Projects/Beds/north-bed.md', 'Projects/seed-swap.md']);
    expect(find(await tree(), 'Projects/Beds/north-bed.md')).toMatchObject({ title: 'North bed' });

    await request(server).delete('/api/folders/Projects/Beds').expect(200);
    expect(Object.keys(stored()).sort()).toEqual(['Plansville/other.md', 'Projects/seed-swap.md']);
  });

  it('is left alone when it cannot be read, and is never made when there is none', async () => {
    writeFileSync(join(root, MIGRATION_META_FILE), '{ broken');
    await request(server).post('/api/notes/move').send({ from: 'Plans/seed-swap.md', to: 'Plans/swap.md' }).expect(200);
    expect(readFileSync(join(root, MIGRATION_META_FILE), 'utf8')).toBe('{ broken');

    const otherBase = mkdtempSync(join(tmpdir(), 'notebook-migration-none-'));
    const other = join(otherBase, 'Notes');
    mkdirSync(other);
    writeFileSync(join(other, 'a.md'), 'x');
    const app = createApp(normalizeConfig({ notesRoot: other }, otherBase), '1.2.3');
    await request(app).post('/api/notes/move').send({ from: 'a.md', to: 'b.md' }).expect(200);
    expect(() => readFileSync(join(other, MIGRATION_META_FILE))).toThrow();
  });
});

describe('the file itself', () => {
  it('is not listed among the notebook’s files', async () => {
    meta({ 'Plans/seed-swap.md': entry('Seed swap') });
    const files = (await request(server).get('/api/files').expect(200)).body as { path: string }[];
    expect(files.map((f) => f.path)).not.toContain(MIGRATION_META_FILE);
    expect((await tree()).otherFiles).toBe(0);
  });
});
