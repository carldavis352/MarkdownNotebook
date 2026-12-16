import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import { History } from '../src/history/history.js';
import { importOlderHistory, OLDER_REF, olderHead } from '../src/history/older.js';
import { listVersions, readVersion } from '../src/history/versions.js';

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
let markers: string;
let history: History | null = null;

/** Git for building the invented older history, with none of this computer's settings. */
function oldGit(args: string[]): string {
  const empty = join(base, 'empty-config');
  writeFileSync(empty, '');
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.toUpperCase().startsWith('GIT_')) env[k] = v;
  return execFileSync('git', ['-c', 'user.name=Robin Vale', '-c', 'user.email=robin@example.com', '-c', 'commit.gpgsign=false', '-C', root, ...args], {
    env: { ...env, GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_DATE: '2026-03-01T10:00:00Z', GIT_COMMITTER_DATE: '2026-03-01T10:00:00Z' },
    encoding: 'utf8',
  });
}

const slash = (p: string) => p.replace(/\\/g, '/');
const marker = (name: string) => join(markers, name);
/** A command that leaves a file behind if anything ever runs it. */
const leaves = (name: string) => `touch "${slash(marker(name))}"`;

/** Everything in a folder, with sizes and times, to show it was not changed. */
function snapshot(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string, rel: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(p, r);
      else {
        const s = statSync(p);
        out.push(`${r} ${s.size} ${s.mtimeMs}`);
      }
    }
  };
  walk(dir, '');
  return out.sort();
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'notebook-older-history-'));
  root = join(base, 'Garden Journal');
  state = join(base, 'state');
  markers = join(base, 'markers');
  mkdirSync(join(root, 'Plans'), { recursive: true });
  mkdirSync(markers);
  if (!hasGit) return;
  // An older install's history: the notebook's own .git, two versions of a note, one of them packed.
  oldGit(['init', '--quiet', '--initial-branch=main']);
  writeFileSync(join(root, 'Plans', 'Spring planting.md'), 'Sow peas.\n');
  oldGit(['add', '-A']);
  oldGit(['commit', '--quiet', '-m', 'first']);
  oldGit(['gc', '--quiet']);
  writeFileSync(join(root, 'Plans', 'Spring planting.md'), 'Sow peas and beans.\n');
  oldGit(['commit', '--quiet', '-am', 'second']);
  writeFileSync(join(root, 'Plans', 'Spring planting.md'), 'Sow peas and beans, with Kit Harlow.\n');
});

afterEach(async () => {
  await history?.close();
  history = null;
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
});

/** Make the older .git as hostile as a synced folder could: settings and hooks that run programs. */
function makeHostile(): void {
  const dotGit = join(root, '.git');
  writeFileSync(
    join(dotGit, 'config'),
    [
      '[core]',
      `\tfsmonitor = ${leaves('fsmonitor')}`,
      `\tsshCommand = ${leaves('ssh')}`,
      `\thooksPath = ${slash(join(dotGit, 'hooks'))}`,
      '[filter "garden"]',
      `\tclean = ${leaves('clean')}`,
      `\tsmudge = ${leaves('smudge')}`,
      '\trequired = true',
      '[uploadpack]',
      `\tpackObjectsHook = ${leaves('pack-objects')}`,
      '[receive]',
      '\tdenyCurrentBranch = ignore',
      '',
    ].join('\n'),
  );
  writeFileSync(join(root, '.gitattributes'), '* filter=garden\n');
  mkdirSync(join(dotGit, 'hooks'), { recursive: true });
  for (const hook of ['pre-commit', 'post-checkout', 'post-merge', 'reference-transaction', 'post-update', 'pre-auto-gc', 'post-index-change']) {
    writeFileSync(join(dotGit, 'hooks', hook), `#!/bin/sh\n${leaves(hook)}\n`, { mode: 0o755 });
  }
  // Objects borrowed from elsewhere are never read.
  const elsewhere = join(base, 'elsewhere', 'objects');
  mkdirSync(elsewhere, { recursive: true });
  mkdirSync(join(dotGit, 'objects', 'info'), { recursive: true });
  writeFileSync(join(dotGit, 'objects', 'info', 'alternates'), `${slash(elsewhere)}\n`);
}

async function started(): Promise<History> {
  history = new History({ gitDir: join(state, 'history.git'), workTree: root, stateDir: state, backupPath: null, quietMs: 100, log: () => {} });
  await history.ready;
  return history;
}

describe.skipIf(!hasGit)('versions from an older install', { timeout: 60_000 }, () => {
  it('are copied in, never run, and read like the app’s own', async () => {
    makeHostile();
    const before = snapshot(join(root, '.git'));
    const h = await started();
    const head = olderHead(join(root, '.git'));
    const { versions } = await h.importOlder(join(root, '.git'));
    expect(versions).toBe(2);

    // Nothing the older .git names ran, and it is exactly as it was.
    expect(readdirSync(markers)).toEqual([]);
    expect(snapshot(join(root, '.git'))).toEqual(before);
    // The copy it was read through is gone.
    expect(readdirSync(state).filter((n) => n.includes('older'))).toEqual([]);

    // The note's versions: the app's own first (today's text), then the two older ones.
    const list = await listVersions(h.place, 'Plans/Spring planting.md');
    expect(list).toHaveLength(3);
    expect(list[1]!.id).toBe(head);
    expect(await readVersion(h.place, list[1]!.id, list[1]!.path)).toBe('Sow peas and beans.\n');
    expect(await readVersion(h.place, list[2]!.id, list[2]!.path)).toBe('Sow peas.\n');

    // Once is enough.
    expect((await h.importOlder(join(root, '.git'))).versions).toBe(0);
  });

  it('is offered in the History panel, and brought in from there', async () => {
    const h = await started();
    const app = createApp(normalizeConfig({ notesRoot: root }, base), '1', { history: h });
    let status = (await request(app).get('/api/history').expect(200)).body as { older: Record<string, boolean> };
    expect(status.older).toEqual({ found: true, elsewhere: false, imported: false });
    const res = await request(app).post('/api/history/older').send({}).expect(200);
    expect(res.body).toEqual({ versions: 2 });
    status = (await request(app).get('/api/history').expect(200)).body as { older: Record<string, boolean> };
    expect(status.older.imported).toBe(true);
    const { versions } = (await request(app).get('/api/history/notes/Plans/Spring%20planting.md').expect(200)).body as { versions: unknown[] };
    expect(versions).toHaveLength(3);
  });

  it('refuses what isn’t a history it can read, changing nothing', async () => {
    const h = await started();
    await expect(h.importOlder(join(root, 'nothing-here'))).rejects.toThrow(/no older history/);
    // A HEAD that is not a branch name or an id.
    writeFileSync(join(root, '.git', 'HEAD'), 'ref: ../../outside\n');
    await expect(h.importOlder(join(root, '.git'))).rejects.toThrow(/not a branch/);
    // A HEAD naming a version whose objects are missing.
    writeFileSync(join(root, '.git', 'HEAD'), `${'1'.repeat(40)}\n`);
    await expect(h.importOlder(join(root, '.git'))).rejects.toThrow(/missing/);
    expect(await listVersions(h.place, 'Plans/Spring planting.md')).toHaveLength(1);
    expect(readdirSync(state).filter((n) => n.includes('older'))).toEqual([]);
  });

  for (const name of ['..', '.git', '.GIT', 'git~1', '.Git ']) {
    it(`refuses a version whose tree holds "${name}"`, async () => {
      const h = await started();
      // A commit, on top of the older history, with that name in its top folder (git's own checks refuse it).
      const blob = oldGit(['hash-object', '-w', 'Plans/Spring planting.md']).trim();
      const tree = execFileSync('git', ['-C', root, 'mktree'], { input: `100644 blob ${blob}\t${name}\n`, encoding: 'utf8' }).trim();
      const commit = oldGit(['commit-tree', tree, '-p', 'HEAD', '-m', 'hostile']).trim();
      oldGit(['update-ref', 'refs/heads/main', commit]);
      await expect(h.importOlder(join(root, '.git'))).rejects.toThrow(/(fetch|index-pack) failed.*(dot|git|tree)/is);
      expect(await listVersions(h.place, 'Plans/Spring planting.md')).toHaveLength(1);
      expect(readdirSync(state).filter((n) => n.includes('older'))).toEqual([]);
    });
  }

  it('never reads objects through alternates', async () => {
    const h = await started();
    // Move every object to another repository, and point the older .git at it with alternates.
    const elsewhere = join(base, 'elsewhere.git');
    execFileSync('git', ['clone', '--quiet', '--bare', join(root, '.git'), elsewhere]);
    rmSync(join(root, '.git', 'objects'), { recursive: true, force: true });
    mkdirSync(join(root, '.git', 'objects', 'info'), { recursive: true });
    writeFileSync(join(root, '.git', 'objects', 'info', 'alternates'), `${slash(join(elsewhere, 'objects'))}\n`);
    await expect(h.importOlder(join(root, '.git'))).rejects.toThrow(/missing/);
    expect(await listVersions(h.place, 'Plans/Spring planting.md')).toHaveLength(1);
  });

  it('refuses one bigger than the limit, before copying anything', async () => {
    const h = await started();
    await expect(importOlderHistory(h.place, join(root, '.git'), { maxBytes: 10 })).rejects.toThrow(/too big/);
    expect(readdirSync(state).filter((n) => n.includes('older'))).toEqual([]);
  });

  it('does not follow a link to a .git elsewhere, or object files that are links', async () => {
    const h = await started();
    const other = join(base, 'Other');
    mkdirSync(other);
    try {
      symlinkSync(join(root, '.git'), join(other, '.git'), 'junction');
    } catch {
      return; // links can't be made here
    }
    await expect(h.importOlder(join(other, '.git'))).rejects.toThrow(/not a link/);
  });

  it('keeps its versions apart from the app’s own branch', async () => {
    const h = await started();
    await h.importOlder(join(root, '.git'));
    const refs = execFileSync('git', ['--git-dir', join(state, 'history.git'), 'for-each-ref', '--format=%(refname)'], { encoding: 'utf8' }).trim().split('\n');
    expect(refs.sort()).toEqual(['refs/heads/main', OLDER_REF].sort());
    expect(existsSync(join(root, '.git', 'objects', 'info', 'alternates'))).toBe(false);
    expect(readFileSync(join(root, '.git', 'HEAD'), 'utf8')).toBe('ref: refs/heads/main\n');
  });
});

describe('the older history’s HEAD', () => {
  it('is read as text: an id, or a branch from its own file or packed-refs', () => {
    const dir = join(base, 'old.git');
    mkdirSync(join(dir, 'refs', 'heads'), { recursive: true });
    const id = 'a'.repeat(40);
    writeFileSync(join(dir, 'HEAD'), `${id}\n`);
    expect(olderHead(dir)).toBe(id);
    writeFileSync(join(dir, 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(join(dir, 'packed-refs'), `# pack-refs with: peeled\n${'b'.repeat(40)} refs/heads/main\n`);
    expect(olderHead(dir)).toBe('b'.repeat(40));
    writeFileSync(join(dir, 'refs', 'heads', 'main'), `${'c'.repeat(40)}\n`);
    expect(olderHead(dir)).toBe('c'.repeat(40));
    for (const bad of ['ref: refs/tags/x', 'ref: refs/heads/../../x', 'nonsense']) {
      writeFileSync(join(dir, 'HEAD'), bad);
      expect(() => olderHead(dir)).toThrow();
    }
  });
});
