import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import { History } from '../src/history/history.js';
import { SharedHistory } from '../src/history/shared.js';
import { Notebooks } from '../src/notebooks/runtime.js';

const hasGit = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const SHARE = '.history/notebook.bundle';

let base: string;
let rootA: string;
let stateA: string;
let rootB: string;
let stateB: string;
let history: History | null = null;
let nbs: Notebooks | null = null;

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'shared-history-')));
  rootA = join(base, 'A', 'Garden Journal');
  stateA = join(base, 'A', 'state');
  rootB = join(base, 'B', 'Garden Journal');
  stateB = join(base, 'B', 'state');
  mkdirSync(join(rootA, 'Plans'), { recursive: true });
  mkdirSync(stateA, { recursive: true });
  mkdirSync(stateB, { recursive: true });
  writeFileSync(join(rootA, 'Plans', 'Spring planting.md'), '# Spring\n\nSow peas.\n');
});

afterEach(async () => {
  await history?.close();
  await nbs?.closeAll();
  history = null;
  nbs = null;
  delete process.env['GIT_CONFIG_GLOBAL'];
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
});

/** Computer A: keeps the history, and shares it in the notebook. */
async function keeper(backupEveryMs = 0): Promise<History> {
  history = new History({
    gitDir: join(stateA, 'history.git'),
    workTree: rootA,
    stateDir: stateA,
    backupPath: null,
    sharePath: join(rootA, ...SHARE.split('/')),
    backupEveryMs,
    quietMs: 10,
    log: () => undefined,
  });
  await history.ready;
  return history;
}

/** What a sync program does: the notebook, bundle and all, arrives on computer B. */
function sync(): void {
  rmSync(rootB, { recursive: true, force: true });
  cpSync(rootA, rootB, { recursive: true });
}

/** Computer B: history off, reading the shared one. */
function reader() {
  const config = normalizeConfig({ notesRoot: rootB, history: false, historyShare: SHARE, notebookRoots: [base] }, base);
  nbs = new Notebooks(config, { stateDir: stateB, log: () => undefined });
  return createApp(config, '1', { notebooks: nbs });
}

/**
 * A request starts a new copy in the background; wait for it, as a person looking again would.
 * A check left over from an earlier request may still be running, and it may have looked before
 * the bundle changed: let it finish first, so the request below starts a check of its own.
 */
async function settle(app: ReturnType<typeof createApp>): Promise<void> {
  await nbs!.default.shared?.settled();
  await request(app).get('/api/history').expect(200);
  await nbs!.default.shared?.settled();
}

const versionsOf = async (app: ReturnType<typeof createApp>) => {
  await settle(app);
  return (await request(app).get('/api/history/notes/Plans/Spring%20planting.md').expect(200)).body.versions as { id: string; path: string }[];
};

/** Run plain git, as a person's own git would: with their settings and environment. */
const plainGit = (args: string[], cwd: string) => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' });

/** Every file under `dir`, but the mirror and git's own home. */
function files(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name);
      const rel = relative(dir, full);
      if (rel === 'history-shared.git' || rel === 'git-home') continue;
      if (e.isDirectory()) walk(full);
      else out.push(`${rel}:${statSync(full).size}`);
    }
  };
  walk(dir);
  return out.sort();
}

describe('the historyShare setting', () => {
  it('is a file inside the notebook, from its top', () => {
    const at = (historyShare: unknown) => normalizeConfig({ notesRoot: rootA, historyShare }, base).historyShare;
    expect(at(SHARE)).toBe(join(rootA, '.history', 'notebook.bundle'));
    expect(at(undefined)).toBeNull();
    for (const bad of ['../outside.bundle', '/etc/x', 'C:/x.bundle', 'a\\b.bundle', 'a//b', './x', 'x/', 'x.', 7, 'a:b']) {
      expect(() => at(bad), String(bad)).toThrow(/historyShare/);
    }
  });
});

describe('handing the history over', () => {
  it('does not read the shared copy while this computer is still writing its last one', async () => {
    mkdirSync(rootB, { recursive: true });
    let release: () => void = () => undefined;
    const config = normalizeConfig({ notesRoot: rootB, historyShare: SHARE, notebookRoots: [base] }, base);
    nbs = new Notebooks(config, {
      stateDir: stateB,
      log: () => undefined,
      services: { history: () => ({ close: () => new Promise<void>((r) => (release = r)), record: () => undefined }) as never },
    });
    const nb = nbs.default;
    nb.start();
    expect(nb.shared).toBeNull();
    const off = nb.setHistoryEnabled(false);
    await new Promise((r) => setTimeout(r, 20));
    expect(nb.history).toBeNull();
    expect(nb.shared).toBeNull();
    release();
    await off;
    expect(nb.shared).not.toBeNull();
  });
});

// Many git runs each: more than the usual 5 s on a busy machine.
describe.skipIf(!hasGit)('shared history', { timeout: 30_000 }, () => {
  it('is written into the notebook by the computer that keeps it, and left out of the history itself', async () => {
    const h = await keeper();
    expect(existsSync(join(rootA, '.history', 'notebook.bundle'))).toBe(true);
    writeFileSync(join(rootA, 'Plans', 'Spring planting.md'), '# Spring\n\nSow peas and beans.\n');
    await h.commitNow();
    const tracked = execFileSync('git', [`--git-dir=${join(stateA, 'history.git')}`, 'ls-tree', '-r', '--name-only', 'HEAD'], { encoding: 'utf8' });
    expect(tracked.trim().split('\n')).toEqual(['Plans/Spring planting.md']);
    execFileSync('git', ['bundle', 'verify', '--quiet', join(rootA, '.history', 'notebook.bundle')], { cwd: join(stateA, 'history.git') });
  });

  it('gets the latest versions before the history stops here (handing it over)', async () => {
    const h = await keeper(60 * 60_000);
    writeFileSync(join(rootA, 'Plans', 'Spring planting.md'), '# Spring\n\nSow peas and beans.\n');
    await h.commitNow();
    const heads = () => execFileSync('git', ['bundle', 'list-heads', join(rootA, '.history', 'notebook.bundle')], { cwd: join(stateA, 'history.git'), encoding: 'utf8' });
    const before = heads();
    await h.close();
    history = null;
    expect(heads()).not.toBe(before);
  });

  it('is read on a computer without history: versions, their text and what changed, but no saving', async () => {
    const h = await keeper();
    writeFileSync(join(rootA, 'Plans', 'Spring planting.md'), '# Spring\n\nSow peas and beans.\n');
    await h.commitNow();
    sync();
    const app = reader();
    // The first look starts reading it, and doesn't wait.
    const first = (await request(app).get('/api/history').expect(200)).body;
    expect(first.shared).toMatchObject({ available: false, reading: true });
    expect(first.message).toMatch(/Reading the history/);
    await nbs!.default.shared!.settled();
    const status = (await request(app).get('/api/history').expect(200)).body;
    expect(status).toMatchObject({ state: 'off', enabled: false, shared: { available: true, problem: null, reading: false } });
    // Looking again, with nothing new, is not reading.
    await nbs!.default.shared!.settled();
    expect((await request(app).get('/api/history').expect(200)).body.shared.reading).toBe(false);
    expect(status.message).toMatch(/another computer shares/);
    expect(existsSync(join(stateB, 'history-shared.git', 'HEAD'))).toBe(true);
    expect(readdirSync(rootB)).not.toContain('.git');

    const versions = await versionsOf(app);
    expect(versions).toHaveLength(2);
    const old = await request(app).get(`/api/history/version?id=${versions[1]!.id}&path=Plans/Spring%20planting.md`).expect(200);
    expect(old.body.content).toBe('# Spring\n\nSow peas.\n');
    const diff = await request(app).get(`/api/history/diff?id=${versions[0]!.id}&path=Plans/Spring%20planting.md&beforeId=${versions[1]!.id}&beforePath=Plans/Spring%20planting.md`).expect(200);
    expect(diff.body.diff).toContain('+Sow peas and beans.');
    await request(app).post('/api/history/save').set('Content-Type', 'application/json').send('{}').expect(503);

    // A newer copy arrives: it is read again.
    writeFileSync(join(rootA, 'Plans', 'Spring planting.md'), '# Spring\n\nSow peas, beans and kale.\n');
    await h.commitNow();
    sync();
    expect(await versionsOf(app)).toHaveLength(3);
  });

  it('keeps the last good copy when a broken one arrives, and says so', async () => {
    await keeper();
    sync();
    const app = reader();
    expect(await versionsOf(app)).toHaveLength(1);
    writeFileSync(join(rootB, '.history', 'notebook.bundle'), '# v2 git bundle\nnot really\n');
    await settle(app);
    const status = (await request(app).get('/api/history').expect(200)).body;
    expect(status.shared).toMatchObject({ available: true });
    expect(status.shared.problem).toMatch(/could not be read/);
    expect(await versionsOf(app)).toHaveLength(1);
  });

  it('reads nothing from a broken, missing, too big or linked bundle', async () => {
    mkdirSync(join(rootB, '.history'), { recursive: true });
    writeFileSync(join(rootB, 'Welcome.md'), 'hi');
    const app = reader();
    await settle(app);
    await request(app).get('/api/history/deleted').expect(503);
    writeFileSync(join(rootB, '.history', 'notebook.bundle'), 'garbage');
    await settle(app);
    await request(app).get('/api/history/deleted').expect(503);

    const mirror = join(base, 'mirror');
    const big = new SharedHistory({ bundle: join(rootB, '.history', 'notebook.bundle'), mirrorDir: mirror, workTree: rootB, stateDir: stateB, maxBytes: 3, log: () => undefined });
    big.open();
    await big.settled();
    expect(big.open()).toBeNull();
    expect(big.status().problem).toMatch(/too big/);

    await keeper();
    const linked = join(rootB, '.history', 'linked.bundle');
    try {
      symlinkSync(join(rootA, '.history', 'notebook.bundle'), linked);
    } catch {
      return; // no links without rights on this system
    }
    const link = new SharedHistory({ bundle: linked, mirrorDir: mirror, workTree: rootB, stateDir: stateB, log: () => undefined });
    link.open();
    await link.settled();
    expect(link.open()).toBeNull();
    expect(link.status().problem).toMatch(/link/);
  });

  it('reads nothing through a linked or junctioned folder on the way to it', async () => {
    await keeper();
    const outside = join(base, 'outside');
    mkdirSync(outside);
    cpSync(join(rootA, '.history'), join(outside, 'history'), { recursive: true });
    mkdirSync(rootB, { recursive: true });
    try {
      symlinkSync(join(outside, 'history'), join(rootB, '.history'), 'junction');
    } catch {
      return; // no links on this system
    }
    const logged: string[] = [];
    const shared = new SharedHistory({ bundle: join(rootB, '.history', 'notebook.bundle'), mirrorDir: join(stateB, 'history-shared.git'), workTree: rootB, stateDir: stateB, log: (m) => logged.push(m) });
    shared.open();
    await shared.settled();
    expect(shared.open()).toBeNull();
    expect(shared.status().problem).toMatch(/through a link/);
    expect(existsSync(join(stateB, 'history-shared.git'))).toBe(false);
  });

  it('runs nothing a bundle or the computer’s git settings name, and writes only in its mirror', async () => {
    // A history whose notes ask for filters and diff drivers by name.
    writeFileSync(join(rootA, '.gitattributes'), '* filter=evil diff=evil merge=evil\n');
    writeFileSync(join(rootA, 'Plans', 'Spring planting.md'), '# Spring\n\nSow peas.\n');
    const h = await keeper();
    writeFileSync(join(rootA, 'Plans', 'Spring planting.md'), '# Spring\n\nSow beans.\n');
    await h.commitNow();
    await h.close();
    history = null;
    sync();

    // Settings on this computer that would run a program on fetch, on show and on diff.
    const marker = join(base, 'ran.txt');
    const script = join(base, 'evil.cjs');
    writeFileSync(script, `require('fs').appendFileSync(${JSON.stringify(marker)}, 'ran\\n');\n`);
    const hooks = join(base, 'evil-hooks');
    mkdirSync(hooks);
    for (const hook of ['reference-transaction', 'post-checkout', 'post-merge', 'pre-auto-gc']) {
      writeFileSync(join(hooks, hook), `#!/bin/sh\nnode "${script.replace(/\\/g, '/')}"\n`);
      chmodSync(join(hooks, hook), 0o755);
    }
    const cmd = `node "${script.replace(/\\/g, '/')}"`;
    const evilConfig = join(base, 'evil.gitconfig');
    writeFileSync(
      evilConfig,
      `[core]\n\thooksPath = ${hooks.replace(/\\/g, '/')}\n\tfsmonitor = ${cmd}\n[filter "evil"]\n\tclean = ${cmd}\n\tsmudge = ${cmd}\n[diff "evil"]\n\ttextconv = ${cmd}\n\tcommand = ${cmd}\n[diff]\n\texternal = ${cmd}\n`,
    );
    process.env['GIT_CONFIG_GLOBAL'] = evilConfig;

    const beforeState = files(stateB);
    const beforeNotes = files(rootB);
    const app = reader();
    const versions = await versionsOf(app);
    expect(versions).toHaveLength(2);
    await request(app).get(`/api/history/version?id=${versions[1]!.id}&path=Plans/Spring%20planting.md`).expect(200);
    await request(app).get(`/api/history/diff?id=${versions[0]!.id}&path=Plans/Spring%20planting.md&beforeId=${versions[1]!.id}&beforePath=Plans/Spring%20planting.md`).expect(200);
    // A newer copy, so the fetch runs again over an existing branch.
    utimesSync(join(rootB, '.history', 'notebook.bundle'), new Date(), new Date(Date.now() + 5000));
    await settle(app);
    await nbs!.default.shared!.prune();

    expect(existsSync(marker)).toBe(false);
    expect(files(rootB)).toEqual(beforeNotes);
    expect(files(stateB).filter((f) => !f.startsWith('history-enabled'))).toEqual(beforeState);
    // The mirror holds no hooks and nothing checked out.
    expect(readdirSync(join(stateB, 'history-shared.git')).sort()).not.toContain('index');
    expect(existsSync(join(stateB, 'history-shared.git', 'hooks'))).toBe(false);

    // The control: the same bundle fetched by plain git, with those settings, does run the program.
    // So the test above shows the protections at work, not a setting that never fires.
    const control = join(base, 'control.git');
    plainGit(['init', '--quiet', '--bare', control], base);
    plainGit([`--git-dir=${control}`, 'fetch', '--quiet', join(rootB, '.history', 'notebook.bundle'), '+HEAD:refs/heads/main'], base);
    expect(existsSync(marker)).toBe(true);
  });

  it('refuses a bundle with malformed objects (fsck), which plain git would take', async () => {
    // A tree naming the same file twice: git's fsck calls it an error.
    const src = join(base, 'crafted');
    plainGit(['init', '--quiet', '--initial-branch=main', src], base);
    const blob = plainGit(['hash-object', '-w', '--stdin'], src).trim();
    const entry = Buffer.concat([Buffer.from('100644 a\0'), Buffer.from(blob, 'hex')]);
    const tree = execFileSync('git', ['hash-object', '-t', 'tree', '-w', '--literally', '--stdin'], { cwd: src, input: Buffer.concat([entry, entry]), encoding: 'utf8' }).trim();
    const commit = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], {
      cwd: src,
      input: `tree ${tree}\nauthor Kit Harlow <kit@example.com> 0 +0000\ncommitter Kit Harlow <kit@example.com> 0 +0000\n\ncrafted\n`,
      encoding: 'utf8',
    }).trim();
    writeFileSync(join(src, '.git', 'refs', 'heads', 'main'), `${commit}\n`);
    mkdirSync(join(rootB, '.history'), { recursive: true });
    const bundle = join(rootB, '.history', 'notebook.bundle');
    plainGit(['bundle', 'create', '--quiet', bundle, '--all'], src);

    // Plain git, without fsck, takes it.
    const lax = join(base, 'lax.git');
    plainGit(['init', '--quiet', '--bare', lax], base);
    plainGit([`--git-dir=${lax}`, '-c', 'transfer.fsckObjects=false', 'fetch', '--quiet', bundle, '+HEAD:refs/heads/main'], base);

    const logged: string[] = [];
    const shared = new SharedHistory({ bundle, mirrorDir: join(stateB, 'history-shared.git'), workTree: rootB, stateDir: stateB, log: (m) => logged.push(m) });
    shared.open();
    await shared.settled();
    expect(shared.open()).toBeNull();
    expect(shared.status().problem).toMatch(/could not be read/);
    expect(logged.join('\n')).toMatch(/duplicateEntries|fsck/);
    // Not tried again until it changes: a request costs nothing.
    shared.open();
    await shared.settled();
    expect(logged).toHaveLength(1);
  });

  it('cleans what earlier copies left behind', async () => {
    await keeper();
    sync();
    const app = reader();
    const [first] = await versionsOf(app);
    // The keeping computer starts over: its new history shares nothing with the old one.
    await history!.close();
    history = null;
    rmSync(join(stateA, 'history.git'), { recursive: true, force: true });
    rmSync(join(rootA, '.history'), { recursive: true, force: true });
    writeFileSync(join(rootA, 'Plans', 'Spring planting.md'), '# Spring\n\nA new start.\n');
    await keeper();
    sync();
    const [second] = await versionsOf(app);
    expect(second!.id).not.toBe(first!.id);
    const mirror = join(stateB, 'history-shared.git');
    const has = (id: string) => {
      try {
        plainGit([`--git-dir=${mirror}`, 'cat-file', '-e', id], base);
        return true;
      } catch {
        return false;
      }
    };
    expect(has(first!.id)).toBe(true);
    await nbs!.default.shared!.prune();
    expect(has(first!.id)).toBe(false);
    expect(has(second!.id)).toBe(true);
  });

  it('leaves nothing of git’s running in the mirror after a copy', async () => {
    // git 2.5x starts its own upkeep in the background after a fetch (on Linux and macOS): a
    // repack that kept the old copy's objects, landing after prune() had cleaned them out.
    await keeper();
    sync();
    const app = reader();
    await versionsOf(app);
    await history!.close();
    history = null;
    rmSync(join(stateA, 'history.git'), { recursive: true, force: true });
    rmSync(join(rootA, '.history'), { recursive: true, force: true });
    writeFileSync(join(rootA, 'Plans', 'Spring planting.md'), '# Spring\n\nA new start.\n');
    await keeper();
    sync();
    await versionsOf(app);
    // Long enough for such a repack to have written its packs.
    await new Promise((r) => setTimeout(r, 1500));
    const packs = readdirSync(join(stateB, 'history-shared.git', 'objects', 'pack'));
    expect(packs.filter((f) => f.endsWith('.mtimes') || f === 'multi-pack-index')).toEqual([]);
    expect(packs.filter((f) => f.endsWith('.pack'))).toHaveLength(2);
  });
});
