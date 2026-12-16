import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import { AUTHOR_EMAIL, AUTHOR_NAME, git } from '../src/history/git.js';
import { commitMessage, History } from '../src/history/history.js';
import { watchFolder } from '../src/live/watcher.js';
import { ignoreLine } from '../src/history/scan.js';
import { deletedNotes, diffVersion, listVersions, readVersion } from '../src/history/versions.js';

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
let gitDir: string;
let state: string;
let history: History | null = null;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'notebook-history-'));
  root = join(base, 'Garden Journal');
  state = join(base, 'state');
  gitDir = join(state, 'history.git');
  mkdirSync(join(root, 'Plans'), { recursive: true });
  mkdirSync(join(root, '.obsidian'));
  writeFileSync(join(root, 'Plans', 'Spring planting.md'), '# Spring\n\nSow peas.\n');
  writeFileSync(join(root, 'Welcome.md'), '# Welcome\n');
  writeFileSync(join(root, '.obsidian', 'workspace.json'), '{}');
  writeFileSync(join(root, '~$draft.docx'), 'temp');
});

afterEach(async () => {
  await history?.close();
  history = null;
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
});

function open(extra: Partial<ConstructorParameters<typeof History>[0]> = {}): History {
  history = new History({ gitDir, workTree: root, stateDir: state, backupPath: null, quietMs: 100, log: () => {}, ...extra });
  return history;
}

const log = (format: string) => git({ gitDir, workTree: root, stateDir: state }, ['log', `--format=${format}`], { bare: true });

describe('the exclude list', () => {
  it('matches exactly the path given, whatever is in its name', () => {
    expect(ignoreLine('Plans/#1 [draft]!*?.md  ')).toBe('/Plans/\\#1 \\[draft\\]\\!\\*\\?.md\\ \\ ');
    expect(ignoreLine('Project', true)).toBe('/Project/');
  });
});

describe('commit messages', () => {
  it('name the notebook paths that changed, and nothing else', () => {
    expect(commitMessage([{ status: 'M', path: 'Plans/Spring planting.md' }])).toBe('Change Plans/Spring planting.md');
    expect(commitMessage([{ status: 'A', path: 'a.md' }, { status: 'D', path: 'b.md' }])).toBe('Change 2 files\n\nA a.md\nD b.md');
  });
});

// Many git runs each: more than the usual 5 s on a busy machine.
describe.skipIf(!hasGit)('version history', { timeout: 30_000 }, () => {
  it('keeps its repository outside the notebook, and starts with what is there', async () => {
    const h = open();
    await h.ready;
    expect(h.status().state).toBe('ready');
    expect(existsSync(join(gitDir, 'HEAD'))).toBe(true);
    expect(readdirSync(root)).not.toContain('.git');
    const files = await git(h.place, ['ls-tree', '-r', '--name-only', 'HEAD'], { bare: true });
    expect(files.trim().split('\n').sort()).toEqual(['Plans/Spring planting.md', 'Welcome.md']);
    expect(await log('%an <%ae>|%s')).toBe(`${AUTHOR_NAME} <${AUTHOR_EMAIL}>|Start of history\n`);
  });

  it('keeps the .layout folder of boards, and no other dot-folder', async () => {
    mkdirSync(join(root, '.layout', 'Plans'), { recursive: true });
    writeFileSync(join(root, '.layout', 'Plans', 'Spring planting.json'), '{}');
    mkdirSync(join(root, 'Plans', '.layout'));
    writeFileSync(join(root, 'Plans', '.layout', 'x.json'), '{}');
    // Only layouts: .json files no bigger than the app reads, and no dot names inside.
    writeFileSync(join(root, '.layout', 'big.json'), Buffer.alloc(2 * 1024 * 1024 + 1, 32));
    writeFileSync(join(root, '.layout', 'film.mp4'), 'not a layout');
    writeFileSync(join(root, '.layout', '.hidden.json'), '{}');
    mkdirSync(join(root, '.layout', 'Plans', '.cache'));
    writeFileSync(join(root, '.layout', 'Plans', '.cache', 'x.json'), '{}');
    const h = open();
    await h.ready;
    const files = await git(h.place, ['ls-tree', '-r', '--name-only', 'HEAD'], { bare: true });
    expect(files.trim().split('\n').sort()).toEqual(['.layout/Plans/Spring planting.json', 'Plans/Spring planting.md', 'Welcome.md']);
  });

  it('batches changes into one commit after a quiet moment, with notebook paths only', async () => {
    const h = open();
    await h.ready;
    writeFileSync(join(root, 'Welcome.md'), '# Welcome back\n');
    h.record();
    writeFileSync(join(root, 'Plans', 'Seeds.md'), 'peas');
    h.record();
    await new Promise((r) => setTimeout(r, 400));
    await h.close();
    const messages = await log('%B%x00');
    expect(messages.split('\0')[0]!.trim()).toBe('Change 2 files\n\nA Plans/Seeds.md\nM Welcome.md');
    expect(messages).not.toContain(base);
    expect(messages).not.toContain(tmpdir());
  });

  it('runs no hooks, uses none of the person\u2019s git settings, and ignores GIT_DIR', async () => {
    mkdirSync(join(gitDir, 'hooks'), { recursive: true });
    const marker = join(base, 'hook-ran');
    writeFileSync(join(gitDir, 'hooks', 'pre-commit'), `#!/bin/sh\necho ran > "${marker.replace(/\\/g, '/')}"\n`, { mode: 0o755 });
    const before = process.env['GIT_DIR'];
    process.env['GIT_DIR'] = join(base, 'elsewhere.git');
    try {
      const h = open();
      await h.ready;
      writeFileSync(join(root, 'Welcome.md'), 'changed');
      expect(await h.commitNow()).toBe(true);
    } finally {
      if (before === undefined) delete process.env['GIT_DIR'];
      else process.env['GIT_DIR'] = before;
    }
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(join(base, 'elsewhere.git'))).toBe(false);
  });

  it('lists a note\u2019s versions through a rename, reads them back, and shows what changed', async () => {
    const h = open();
    await h.ready;
    writeFileSync(join(root, 'Plans', 'Spring planting.md'), '# Spring\n\nSow peas and beans.\n');
    await h.commitNow();
    renameSync(join(root, 'Plans', 'Spring planting.md'), join(root, 'Plans', 'Spring.md'));
    await h.commitNow();

    const versions = await listVersions(h.place, 'Plans/Spring.md');
    expect(versions.map((v) => [v.path, v.status])).toEqual([
      ['Plans/Spring.md', 'R'],
      ['Plans/Spring planting.md', 'M'],
      ['Plans/Spring planting.md', 'A'],
    ]);
    expect(await readVersion(h.place, versions[2]!.id, versions[2]!.path)).toBe('# Spring\n\nSow peas.\n');
    expect(await readVersion(h.place, versions[2]!.id, 'Welcome2.md')).toBeNull();

    const { diff } = await diffVersion(h.place, versions[1]!.id, versions[1]!.path, { id: versions[2]!.id, path: versions[2]!.path });
    expect(diff).toContain('-Sow peas.');
    expect(diff).toContain('+Sow peas and beans.');
    expect((await diffVersion(h.place, versions[2]!.id, versions[2]!.path, null)).diff).toBe('+# Spring\n+\n+Sow peas.\n+');
  });

  it('takes a note\u2019s name literally, never as a pattern', async () => {
    writeFileSync(join(root, 'Plans', 'x.md'), 'x');
    writeFileSync(join(root, 'Plans', '[x].md'), 'bracket');
    const h = open();
    await h.ready;
    writeFileSync(join(root, 'Plans', 'x.md'), 'x, changed');
    await h.commitNow();
    expect((await listVersions(h.place, 'Plans/[x].md')).map((v) => v.status)).toEqual(['A']);
    expect(await readVersion(h.place, (await listVersions(h.place, 'Plans/[x].md'))[0]!.id, 'Plans/[x].md')).toBe('bracket');
  });

  it('lists deleted notes (not renamed ones, not ones that are back) with their last text', async () => {
    const h = open();
    await h.ready;
    renameSync(join(root, 'Welcome.md'), join(root, 'Hello.md'));
    rmSync(join(root, 'Plans', 'Spring planting.md'));
    await h.commitNow();
    const exists = (p: string) => existsSync(join(root, p));
    const { notes: deleted, next } = await deletedNotes(h.place, exists);
    expect(next).toBeNull();
    expect(deleted.map((d) => d.path)).toEqual(['Plans/Spring planting.md']);
    expect(await readVersion(h.place, deleted[0]!.id, deleted[0]!.path)).toBe('# Spring\n\nSow peas.\n');
    writeFileSync(join(root, 'Plans', 'Spring planting.md'), 'back');
    expect((await deletedNotes(h.place, exists)).notes).toEqual([]);
  });

  it('pages through deleted notes', async () => {
    const h = open();
    await h.ready;
    for (const name of ['One', 'Two', 'Three']) {
      writeFileSync(join(root, `${name}.md`), name);
      await h.commitNow();
      rmSync(join(root, `${name}.md`));
      await h.commitNow();
    }
    const exists = (p: string) => existsSync(join(root, p));
    const first = await deletedNotes(h.place, exists, { page: 2 });
    expect(first.notes.map((n) => n.path)).toEqual(['Three.md', 'Two.md']);
    expect(first.next).toMatch(/^[0-9a-f]{40}$/);
    const second = await deletedNotes(h.place, exists, { before: first.next, page: 2 });
    expect(second.notes.map((n) => n.path)).toEqual(['One.md']);
    expect(second.next).toBeNull();
  });

  it('runs no program a .gitattributes in the notebook or any git settings could name', async () => {
    const marker = join(base, 'evil-ran');
    const evil = join(base, 'evil.cjs');
    writeFileSync(evil, `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran'); process.stdin.pipe(process.stdout);\n`);
    const driver = `node "${evil.replace(/\\/g, '/')}"`;
    const config = `[filter "evil"]\n\tclean = ${driver}\n\tsmudge = ${driver}\n\trequired = true\n[diff "evil"]\n\tcommand = ${driver}\n\ttextconv = ${driver}\n`;
    // Wherever git might look for settings: the state folder (the old HOME), the app's git home,
    // a GIT_CONFIG_GLOBAL from the environment.
    mkdirSync(join(state, 'git-home'), { recursive: true });
    writeFileSync(join(state, '.gitconfig'), config);
    writeFileSync(join(state, 'git-home', '.gitconfig'), config);
    writeFileSync(join(base, 'global.gitconfig'), config);
    writeFileSync(join(root, '.gitattributes'), '* filter=evil diff=evil\n');
    writeFileSync(join(root, 'Plans', '.gitattributes'), '*.md filter=evil diff=evil\n');
    const before = process.env['GIT_CONFIG_GLOBAL'];
    process.env['GIT_CONFIG_GLOBAL'] = join(base, 'global.gitconfig');
    try {
      const h = open();
      await h.ready;
      // Even a driver defined in the repository's own settings is not used.
      writeFileSync(join(gitDir, 'config'), `${readFileSync(join(gitDir, 'config'), 'utf8')}${config}`);
      writeFileSync(join(root, 'Welcome.md'), '# Welcome, changed\n');
      await h.commitNow();
      const versions = await listVersions(h.place, 'Welcome.md');
      const { diff } = await diffVersion(h.place, versions[0]!.id, 'Welcome.md', { id: versions[1]!.id, path: 'Welcome.md' });
      expect(diff).toContain('+# Welcome, changed');
      expect(await readVersion(h.place, versions[0]!.id, 'Welcome.md')).toBe('# Welcome, changed\n');
      expect(h.status().state).toBe('ready');
    } finally {
      if (before === undefined) delete process.env['GIT_CONFIG_GLOBAL'];
      else process.env['GIT_CONFIG_GLOBAL'] = before;
    }
    expect(existsSync(marker)).toBe(false);
  });

  it('leaves out folders that are git repositories of their own, and says so', async () => {
    // One with no commits (git would refuse every save), one with commits (git would store a pointer).
    mkdirSync(join(root, 'Empty repo'));
    execFileSync('git', ['init', '--quiet', join(root, 'Empty repo')]);
    writeFileSync(join(root, 'Empty repo', 'a.md'), 'a');
    const project = join(root, 'Project');
    mkdirSync(project);
    execFileSync('git', ['init', '--quiet', project]);
    writeFileSync(join(project, 'b.md'), 'b');
    execFileSync('git', ['-C', project, '-c', 'user.name=Kit Harlow', '-c', 'user.email=kit@example.com', 'add', '.']);
    execFileSync('git', ['-C', project, '-c', 'user.name=Kit Harlow', '-c', 'user.email=kit@example.com', 'commit', '--quiet', '-m', 'b']);
    const h = open();
    await h.ready;
    expect(h.status().state).toBe('ready');
    expect(h.status().warning).toContain('Empty repo, Project');
    const files = await git(h.place, ['ls-tree', '-r', '--name-only', 'HEAD'], { bare: true });
    expect(files.trim().split('\n').sort()).toEqual(['Plans/Spring planting.md', 'Welcome.md']);
    writeFileSync(join(root, 'Welcome.md'), 'still saved');
    expect(await h.commitNow()).toBe(true);
    const app = createApp(normalizeConfig({ notesRoot: root }, base), '1', { history: h });
    expect((await request(app).get('/api/health').expect(200)).body.history.warning).toContain('Project');
  });

  it('stops saving a tracked file that grows too big, and a tracked folder that becomes a repository', async () => {
    writeFileSync(join(root, 'notes [big].md'), 'small');
    const h = open({ maxFileBytes: 1024 });
    await h.ready;
    const tracked = async () => (await git(h.place, ['ls-tree', '-r', '--name-only', 'HEAD'], { bare: true })).trim().split('\n').sort();
    expect(await tracked()).toEqual(['Plans/Spring planting.md', 'Welcome.md', 'notes [big].md']);
    writeFileSync(join(root, 'notes [big].md'), 'x'.repeat(4096));
    execFileSync('git', ['init', '--quiet', join(root, 'Plans')]);
    writeFileSync(join(root, 'Welcome.md'), 'changed');
    expect(await h.commitNow()).toBe(true);
    expect(await tracked()).toEqual(['Welcome.md']);
    expect(h.status().warning).toContain('Plans');
    expect(h.status().warning).toContain('notes [big].md');
    expect(existsSync(join(root, 'notes [big].md'))).toBe(true);
    expect(existsSync(join(root, 'Plans', 'Spring planting.md'))).toBe(true);
  });

  it('leaves out files over the size limit, and says so', async () => {
    writeFileSync(join(root, 'Plans', 'video [1].bin'), Buffer.alloc(2048));
    const h = open({ maxFileBytes: 1024 });
    await h.ready;
    const files = await git(h.place, ['ls-tree', '-r', '--name-only', 'HEAD'], { bare: true });
    expect(files).not.toContain('video');
    expect(h.status().warning).toContain('Plans/video [1].bin');
  });

  it('writes a verified backup bundle, and keeps it out of the history when it is in the notebook', async () => {
    const backupPath = join(root, 'history-backup.bundle');
    const h = open({ backupPath, backupEveryMs: 0 });
    await h.ready;
    expect(existsSync(backupPath)).toBe(true);
    writeFileSync(join(root, 'Welcome.md'), 'again');
    await h.commitNow();
    expect(h.status().lastBackup).not.toBeNull();
    expect(readdirSync(root).filter((n) => n.includes('mn-tmp'))).toEqual([]);
    const files = await git(h.place, ['ls-tree', '-r', '--name-only', 'HEAD'], { bare: true });
    expect(files).not.toContain('bundle');
    const clone = join(base, 'restored');
    execFileSync('git', ['clone', '--quiet', backupPath, clone]);
    expect(existsSync(join(clone, 'Welcome.md'))).toBe(true);
  });
});

// Many git runs each: more than the usual 5 s on a busy machine.
describe.skipIf(!hasGit)('changes made outside the app', { timeout: 30_000 }, () => {
  it('are saved as a version once the folder watcher has seen them settle', async () => {
    const h = open({ quietMs: 300 });
    await h.ready;
    const watcher = watchFolder(root, { onChange: () => h.record(), debounceMs: 100, settleMs: 50, log: () => {} });
    try {
      await new Promise((r) => setTimeout(r, 500));
      writeFileSync(join(root, 'Plans', 'From Kit.md'), 'written by another program');
      for (let i = 0; i < 50 && !(await log('%s')).startsWith('Add Plans/From Kit.md'); i++) await new Promise((r) => setTimeout(r, 200));
      expect((await log('%s')).split('\n')[0]).toBe('Add Plans/From Kit.md');
    } finally {
      watcher.close();
    }
  });
});

describe('without git', () => {
  it('is off, says why, and the API says so too', async () => {
    const path = process.env['PATH'];
    process.env['PATH'] = join(base, 'no-git-here');
    let h: History;
    try {
      h = open();
      await h.ready;
    } finally {
      process.env['PATH'] = path;
    }
    expect(h.status().state).toBe('unavailable');
    expect(h.status().message).toMatch(/git is not installed/);
    const app = createApp(normalizeConfig({ notesRoot: root }, base), '1', { history: h });
    const health = await request(app).get('/api/health').expect(200);
    expect(health.body.history).toMatchObject({ state: 'unavailable' });
    const res = await request(app).get('/api/history/notes/Welcome.md').expect(503);
    expect(res.body.code).toBe('NO_HISTORY');
  });
});

// Many git runs each: more than the usual 5 s on a busy machine.
describe.skipIf(!hasGit)('the history API', { timeout: 30_000 }, () => {
  async function app() {
    const h = open();
    await h.ready;
    writeFileSync(join(root, 'Welcome.md'), '# Welcome, edited\n');
    await h.commitNow();
    return { h, server: createApp(normalizeConfig({ notesRoot: root }, base), '1', { history: h }) };
  }

  it('lists versions, reads one, and diffs it', async () => {
    const { server } = await app();
    const { versions } = (await request(server).get('/api/history/notes/Welcome.md').expect(200)).body as { versions: { id: string; path: string }[] };
    expect(versions).toHaveLength(2);
    const old = await request(server).get('/api/history/version').query({ id: versions[1]!.id, path: 'Welcome.md' }).expect(200);
    expect(old.body.content).toBe('# Welcome\n');
    const diff = await request(server)
      .get('/api/history/diff')
      .query({ id: versions[0]!.id, path: 'Welcome.md', beforeId: versions[1]!.id, beforePath: 'Welcome.md' })
      .expect(200);
    expect(diff.body.diff).toContain('+# Welcome, edited');
  });

  it('refuses anything that is not a version id or a note path', async () => {
    const { server } = await app();
    for (const id of ['HEAD', 'HEAD~1', '--output=x', 'abc', `${'a'.repeat(40)}:x`]) {
      await request(server).get('/api/history/version').query({ id, path: 'Welcome.md' }).expect(400);
    }
    const id = 'a'.repeat(40);
    for (const path of ['../outside.md', '.obsidian/workspace.md', 'C:/x.md', 'Welcome.txt', '-x.md/..']) {
      await request(server).get('/api/history/version').query({ id, path }).expect(400);
    }
    await request(server).get('/api/history/notes/..%2Fx.md').expect(400);
  });

  it('saves a version on request, from this app only', async () => {
    const { server } = await app();
    writeFileSync(join(root, 'Welcome.md'), 'checkpoint');
    await request(server).post('/api/history/save').set('Origin', 'https://example.com').set('Sec-Fetch-Site', 'cross-site').expect(403);
    expect((await request(server).post('/api/history/save').expect(200)).body).toEqual({ saved: true });
  });

  it('records a save made through the app', async () => {
    const { h, server } = await app();
    const note = (await request(server).get('/api/notes/Welcome.md').expect(200)).body as { hash: string };
    await request(server).put('/api/notes/Welcome.md').send({ content: 'saved in the app', baseHash: note.hash }).expect(200);
    await new Promise((r) => setTimeout(r, 400));
    await h.close();
    expect((await log('%s')).split('\n')[0]).toBe('Change Welcome.md');
  });

  it('is turned off by the settings', async () => {
    const server = createApp(normalizeConfig({ notesRoot: root, history: false }, base), '1');
    expect((await request(server).get('/api/health').expect(200)).body.history).toMatchObject({ state: 'off' });
    await request(server).get('/api/history/deleted').expect(503);
  });
});

describe.skipIf(!hasGit)('a git command that never ends', () => {
  it('is stopped after its time, with a clear error, so the history goes on', async () => {
    const h = open();
    await h.ready;
    // `cat-file --batch` waits for input that never comes.
    const started = Date.now();
    const err = await git(h.place, ['cat-file', '--batch'], { bare: true, timeoutMs: 500 }).catch((e: unknown) => e as Error & { code?: string });
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('git cat-file took longer than 0.5 seconds and was stopped');
    expect((err as { code?: string }).code).toBe('ETIMEDOUT');
    expect(Date.now() - started).toBeLessThan(10_000);
    // The next command runs as usual.
    expect(await log('%s')).toMatch(/Start of history/);
  });
});
