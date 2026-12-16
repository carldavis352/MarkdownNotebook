import { constants, createWriteStream, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { lstat, open, realpath, rm, stat, type FileHandle } from 'node:fs/promises';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { join, relative, resolve } from 'node:path';
import { git, type GitPlace } from './git.js';
import { ATTRIBUTES } from './history.js';

/**
 * Shared history: versions on a computer that doesn't keep a history of its own.
 *
 * When one notebook is open on several computers, one keeps the history (the others have it
 * turned off: switch.ts) and writes it into the notebook as one git bundle (`historyShare`), so
 * whatever syncs the notes carries it to the others. A live git repository can't be synced; one
 * file can. Here, on a computer without history, that bundle is copied into a private mirror (a
 * bare repository in the app's state folder, never in the notebook), and versions are read from
 * there. The mirror is fetched again only when the bundle changed (its size or time).
 *
 * The bundle comes in through a sync program, so it is treated as untrusted input:
 *
 *   - it must be a plain file (not a link) and no bigger than `maxBytes`, and is copied into the
 *     state folder before git reads it, so it can't change or be swapped while being read;
 *   - `git bundle verify` checks it first, and the fetch checks every object (`fsckObjects`);
 *   - git runs as the history does (git.ts: no settings of the computer's or the person's, no
 *     hooks, no filters, no transports but reading this one local file, literal paths), and the
 *     mirror gets the same attributes file that switches off filters and diff drivers;
 *   - only its HEAD is fetched, into the mirror's own branch: nothing else in it is written, and
 *     nothing is ever checked out, so no file of the bundle's lands anywhere;
 *   - a bundle that fails leaves the mirror as it was: the last good copy is still read.
 */

export interface SharedHistoryOptions {
  /** The bundle, in the notebook. */
  bundle: string;
  /** The mirror: a bare repository in the state folder. */
  mirrorDir: string;
  /** The notebook folder. */
  workTree: string;
  /** The notebook's state folder: git's HOME and the empty hooks folder. */
  stateDir: string;
  /** The largest bundle read. */
  maxBytes?: number;
  log?(message: string): void;
}

export interface SharedStatus {
  /** Whether versions can be read from it now. */
  available: boolean;
  /** When the mirror last took a new copy (ISO), in this run of the app. */
  fetched: string | null;
  /** Why the latest copy could not be read, in words (no paths). */
  problem: string | null;
  /** A new copy is being taken now. */
  reading: boolean;
}

export const MAX_SHARED_BYTES = 2 * 1024 * 1024 * 1024;

/** Copy from an open file, stopping (and failing) past `max` bytes, whatever its size said. */
async function copyCapped(from: FileHandle, to: string, max: number): Promise<void> {
  let seen = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _enc, done) {
      seen += chunk.length;
      done(seen > max ? new Error('the shared history grew past its size limit while being read') : null, chunk);
    },
  });
  await pipeline(from.createReadStream({ start: 0, autoClose: false }), counter, createWriteStream(to, { flags: 'w' }));
}

/** The only way the bundle's history is reached: its HEAD, into the mirror's branch. */
const BRANCH = 'refs/heads/main';

/** A bundle that could not be read is tried again when it changes, or after this long. */
export const RETRY_MS = 10 * 60_000;
/** The mirror is cleaned of what earlier copies left behind after this many new copies. */
export const PRUNE_EVERY = 10;

export class SharedHistory {
  readonly place: GitPlace;
  private stamp: string | null = null;
  private good = false;
  private fetched: string | null = null;
  private problem: string | null = null;
  private pending: Promise<void> | null = null;
  /** The last bundle that failed, and when: not tried again until it changes or RETRY_MS passes. */
  private failed: { stamp: string; at: number } | null = null;
  private fetches = 0;
  /** A copy is being taken now. */
  private copyingNow = false;
  private readonly log: (m: string) => void;

  constructor(private readonly opts: SharedHistoryOptions) {
    this.place = { gitDir: opts.mirrorDir, workTree: opts.workTree, stateDir: opts.stateDir };
    this.log = opts.log ?? ((m) => console.log(`[history] ${m}`));
    // A mirror from an earlier run is still good to read until a newer copy arrives.
    this.good = existsSync(join(opts.mirrorDir, 'refs', 'heads', 'main')) || existsSync(join(opts.mirrorDir, 'packed-refs'));
  }

  status(): SharedStatus {
    // Reading: a new copy is being taken, or the first look at the bundle is under way. A check
    // that finds the bundle unchanged is not reading.
    const firstLook = this.pending !== null && this.stamp === null && this.failed === null && !this.good;
    return { available: this.good, fetched: this.fetched, problem: this.problem, reading: this.copyingNow || firstLook };
  }

  /**
   * The mirror to read, or null when there is none yet. Never waits for a new copy: one is taken
   * in the background when the bundle changed, and read from the next request on.
   */
  open(): GitPlace | null {
    this.pending ??= this.refresh().finally(() => (this.pending = null));
    return this.good ? this.place : null;
  }

  /** Resolves when a copy being taken is done (tests, and the first look at the panel). */
  async settled(): Promise<void> {
    await this.pending;
  }

  private async refresh(): Promise<void> {
    const { bundle } = this.opts;
    const max = this.opts.maxBytes ?? MAX_SHARED_BYTES;
    // Opened first, then checked: what is read is the file that was checked, whatever happens to
    // the path meanwhile. Links are not followed (O_NOFOLLOW where there is one; else the path must
    // not be a link, and must still be the file opened).
    let handle: FileHandle;
    try {
      // O_NONBLOCK: a pipe put in its place can't make the open wait for ever.
      handle = await open(bundle, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ELOOP' || code === 'EMLINK') this.refuse('The shared history is a link, which is not read.');
      return; // not shared yet, or not synced here yet
    }
    let stamp = '';
    let copying = false;
    try {
      const opened = await handle.stat();
      const named = await lstat(bundle);
      if (named.isSymbolicLink()) return this.refuse('The shared history is a link, which is not read.');
      // Nor reached through one: its real place must be its own path in the notebook, with no
      // folder on the way a link or junction to somewhere else.
      if (!(await this.reachedDirectly(opened))) return this.refuse('The shared history is reached through a link, which is not read.');
      if (!opened.isFile()) return this.refuse('The shared history is not a file.');
      stamp = `${opened.size}:${opened.mtimeMs}:${opened.ino}`;
      if (named.ino !== opened.ino || named.dev !== opened.dev) return this.fail(stamp, 'The shared history changed while it was being read.');
      if (stamp === this.stamp) return;
      if (this.failed?.stamp === stamp && Date.now() - this.failed.at < RETRY_MS) return;
      if (opened.size > max) return this.fail(stamp, 'The shared history is too big to read.');
      copying = true;
    } catch {
      return;
    } finally {
      if (!copying) await handle.close().catch(() => undefined);
    }
    const copy = join(this.opts.mirrorDir, `incoming-${process.pid}.bundle`);
    this.copyingNow = true;
    try {
      await this.ensureMirror();
      await copyCapped(handle, copy, max);
      await git(this.place, ['bundle', 'verify', '--quiet', copy], { bare: true });
      // `+`: the computer that keeps the history is its authority, fast-forward or not.
      // No upkeep of git's own after it (`maintenance.auto`): the mirror is cleaned by prune() only.
      // Left to itself, git (2.5x) starts one in the background that repacks the mirror and keeps
      // what no copy holds any more for two weeks: running when prune() does, it brought the old
      // copy's objects back after they were cleaned out.
      await git(this.place, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', copy, `+HEAD:${BRANCH}`], {
        bare: true,
        config: ['protocol.file.allow=always', 'transfer.fsckObjects=true', 'fetch.fsckObjects=true', 'fetch.writeCommitGraph=false', 'maintenance.auto=false', 'gc.auto=0'],
      });
      await git(this.place, ['rev-parse', '--verify', '--quiet', `${BRANCH}^{commit}`], { bare: true });
      this.stamp = stamp;
      this.failed = null;
      this.good = true;
      this.fetched = new Date().toISOString();
      this.problem = null;
      // A forced fetch leaves the old copy's objects behind: clean them out now and then.
      if (++this.fetches % PRUNE_EVERY === 0) await this.prune();
    } catch (err) {
      this.fail(stamp, 'The shared history could not be read. It may still be arriving; the Markdown Notebook log has the details.');
      this.log(`shared history not read: ${(err as Error).message}`);
    } finally {
      this.copyingNow = false;
      await handle.close().catch(() => undefined);
      await rm(copy, { force: true });
    }
  }

  /** Whether the bundle's real path is its own path in the (real) notebook, and is the file opened. */
  private async reachedDirectly(opened: { ino: number; dev: number }): Promise<boolean> {
    try {
      const root = await realpath(this.opts.workTree);
      const real = await realpath(this.opts.bundle);
      const expected = join(root, relative(resolve(this.opts.workTree), resolve(this.opts.bundle)));
      const fold = (p: string) => (process.platform === 'win32' || process.platform === 'darwin' ? p.toLowerCase() : p);
      if (fold(real) !== fold(expected)) return false;
      const there = await stat(real);
      return there.ino === opened.ino && there.dev === opened.dev;
    } catch {
      return false;
    }
  }

  /** Drop what no copy holds any more. The same hardened git; nothing but the mirror is touched. */
  async prune(): Promise<void> {
    try {
      await git(this.place, ['gc', '--quiet', '--prune=now'], { bare: true, config: ['gc.writeCommitGraph=false', 'gc.reflogExpire=now', 'gc.reflogExpireUnreachable=now'] });
    } catch (err) {
      this.log(`shared history not cleaned: ${(err as Error).message}`);
    }
  }

  /** Not tried again until the bundle changes, or RETRY_MS passes. */
  private fail(stamp: string, problem: string): void {
    this.failed = { stamp, at: Date.now() };
    this.problem = problem;
  }

  private refuse(problem: string): void {
    this.problem = problem;
  }

  /** The mirror: a bare repository whose HEAD is its one branch, with filters switched off. */
  private async ensureMirror(): Promise<void> {
    const { mirrorDir } = this.opts;
    if (!existsSync(join(mirrorDir, 'HEAD'))) {
      mkdirSync(mirrorDir, { recursive: true });
      await git(this.place, ['init', '--quiet', '--bare', '--template=', '--initial-branch=main', mirrorDir], { bare: true });
    }
    mkdirSync(join(mirrorDir, 'info'), { recursive: true });
    writeFileSync(join(mirrorDir, 'info', 'attributes'), ATTRIBUTES);
  }
}
