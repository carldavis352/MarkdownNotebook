import { copyFileSync, existsSync, lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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
}

export const MAX_SHARED_BYTES = 2 * 1024 * 1024 * 1024;

/** The only way the bundle's history is reached: its HEAD, into the mirror's branch. */
const BRANCH = 'refs/heads/main';

export class SharedHistory {
  readonly place: GitPlace;
  private stamp: string | null = null;
  private good = false;
  private fetched: string | null = null;
  private problem: string | null = null;
  private pending: Promise<void> | null = null;
  private readonly log: (m: string) => void;

  constructor(private readonly opts: SharedHistoryOptions) {
    this.place = { gitDir: opts.mirrorDir, workTree: opts.workTree, stateDir: opts.stateDir };
    this.log = opts.log ?? ((m) => console.log(`[history] ${m}`));
    // A mirror from an earlier run is still good to read until a newer copy arrives.
    this.good = existsSync(join(opts.mirrorDir, 'refs', 'heads', 'main')) || existsSync(join(opts.mirrorDir, 'packed-refs'));
  }

  status(): SharedStatus {
    return { available: this.good, fetched: this.fetched, problem: this.problem };
  }

  /** Take a new copy if the bundle changed; resolves with the mirror to read, or null when there is none yet. */
  async open(): Promise<GitPlace | null> {
    this.pending ??= this.refresh().finally(() => (this.pending = null));
    await this.pending;
    return this.good ? this.place : null;
  }

  private async refresh(): Promise<void> {
    const { bundle } = this.opts;
    let stamp: string;
    try {
      const st = lstatSync(bundle);
      if (!st.isFile()) return this.refuse(st.isSymbolicLink() ? 'The shared history is a link, which is not read.' : 'The shared history is not a file.');
      if (st.size > (this.opts.maxBytes ?? MAX_SHARED_BYTES)) return this.refuse('The shared history is too big to read.');
      stamp = `${st.size}:${st.mtimeMs}`;
    } catch {
      return; // not shared yet, or not synced here yet
    }
    if (stamp === this.stamp) return;
    const copy = join(this.opts.mirrorDir, `incoming-${process.pid}.bundle`);
    try {
      await this.ensureMirror();
      copyFileSync(bundle, copy);
      await git(this.place, ['bundle', 'verify', '--quiet', copy], { bare: true });
      // `+`: the computer that keeps the history is its authority, fast-forward or not.
      await git(this.place, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', copy, `+HEAD:${BRANCH}`], {
        bare: true,
        config: ['protocol.file.allow=always', 'transfer.fsckObjects=true', 'fetch.fsckObjects=true', 'fetch.writeCommitGraph=false'],
      });
      await git(this.place, ['rev-parse', '--verify', '--quiet', `${BRANCH}^{commit}`], { bare: true });
      this.stamp = stamp;
      this.good = true;
      this.fetched = new Date().toISOString();
      this.problem = null;
    } catch (err) {
      // Not remembered as read: a bundle caught half-way through arriving is tried again.
      this.problem = 'The shared history could not be read. It may still be arriving; the Markdown Notebook log has the details.';
      this.log(`shared history not read: ${(err as Error).message}`);
    } finally {
      rmSync(copy, { force: true });
    }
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
