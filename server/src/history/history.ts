import { copyFileSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { registerArrival } from '../live/writeRegistry.js';
import { renameRetrying, TEMP_MARK } from '../notes/atomicWrite.js';
import { importOlderHistory } from './older.js';
import { git, gitVersion, type GitPlace } from './git.js';
import { ignoreLine, scanNotebook } from './scan.js';

/**
 * Version history: the notebook's changes committed to a git repository kept outside it.
 *
 * The notes stay the truth; git is a log of checkpoints beside them. Changes are committed in
 * batches: `record()` after any change (a save in the app, or a change the folder watcher saw)
 * starts a quiet period, and when nothing has changed for `quietMs` (30 s) one commit takes
 * everything. Someone typing for an hour still gets a commit every `maxWaitMs` (5 min). A sweep
 * every 15 minutes commits anything else (`git add -A` finds every change, so nothing is missed,
 * only committed later).
 *
 * Commit messages name notebook-relative paths only. The author is the app, never a person.
 *
 * `backupPath`, when set, gets the whole history as one `git bundle` file after a commit, at most
 * once an hour. A bundle is a single file, so a sync program can carry it safely where it could
 * not carry a live repository. It is written beside its destination, checked with
 * `git bundle verify`, and only then renamed into place.
 *
 * Without git, history is off and says why (`status()`); nothing else in the app is affected.
 */

export type HistoryState = 'off' | 'starting' | 'ready' | 'unavailable' | 'error';

export interface HistoryStatus {
  state: HistoryState;
  /** What is wrong, in words for the person (no paths: the page may be shared). */
  message: string | null;
  /** When the last commit was made (ISO), by this run of the app. */
  lastCommit: string | null;
  /** When the backup bundle was last written (ISO). */
  lastBackup: string | null;
  backupError: string | null;
  /** What the history leaves out and why (folders that are git repositories, big files), or null. */
  warning: string | null;
}

export interface HistoryOptions extends GitPlace {
  /** Where to write the backup bundle, or null. */
  backupPath: string | null;
  /** Where to share the history in the notebook (history/shared.ts), or null. Written with the backup. */
  sharePath?: string | null;
  quietMs?: number;
  maxWaitMs?: number;
  sweepMs?: number;
  backupEveryMs?: number;
  /** Files bigger than this are left out of the history. */
  maxFileBytes?: number;
  log?(message: string): void;
}

export const QUIET_MS = 30_000;
export const MAX_WAIT_MS = 5 * 60_000;
export const SWEEP_MS = 15 * 60_000;
export const BACKUP_EVERY_MS = 60 * 60_000;

/**
 * Left out of the history: tool folders and files (dot names), and other programs' temporary files.
 * The app's own `.layout` (where the cards of each note's board sit) is kept, so a restored version
 * of the notebook looks as it did: its `.json` files only, with no dot names inside it, and (from
 * the scan) none bigger than the app reads.
 */
const EXCLUDES = ['.*', '!/.layout/', '/.layout/**', '!/.layout/**/', '!/.layout/**/*.json', '/.layout/**/.*', `*${TEMP_MARK}*`, '~$*', '*~', '*.tmp'];

export const MAX_FILE_BYTES = 50 * 1024 * 1024;

/**
 * Attributes for every path, above any `.gitattributes` in the notebook (git reads the
 * repository's own `info/attributes` first): no filters (which run programs), no conversions, and
 * git's own diff and merge, never a driver a note's folder names.
 */
export const ATTRIBUTES = '* -filter !diff !merge -text -ident -working-tree-encoding -crlf -export-subst -export-ignore\n';

export class History {
  readonly place: GitPlace;
  private state: HistoryState = 'starting';
  private message: string | null = null;
  private lastCommit: string | null = null;
  private lastBackup: string | null = null;
  private backupError: string | null = null;
  private warning: string | null = null;
  private excludeText = '';
  private lastBackupAt = 0;
  private quiet: ReturnType<typeof setTimeout> | null = null;
  private firstPending = 0;
  private sweep: ReturnType<typeof setInterval> | null = null;
  private backupTimer: ReturnType<typeof setTimeout> | null = null;
  /** One git job at a time. */
  private chain: Promise<unknown> = Promise.resolve();
  private readonly log: (m: string) => void;
  readonly ready: Promise<void>;

  constructor(private readonly opts: HistoryOptions) {
    this.place = { gitDir: opts.gitDir, workTree: opts.workTree, stateDir: opts.stateDir };
    this.log = opts.log ?? ((m) => console.log(`[history] ${m}`));
    this.ready = this.queue(() => this.start());
  }

  status(): HistoryStatus {
    return {
      state: this.state,
      message: this.message,
      lastCommit: this.lastCommit,
      lastBackup: this.lastBackup,
      backupError: this.backupError,
      warning: this.warning,
    };
  }

  /** Bring in an older install's versions (older.ts), between the history's own git jobs. */
  importOlder(source: string): Promise<{ versions: number }> {
    return this.queue(() => importOlderHistory(this.place, source));
  }

  /** Whether history can be read now. */
  get available(): boolean {
    return this.state === 'ready' || this.state === 'error';
  }

  private queue<T>(job: () => Promise<T>): Promise<T> {
    const next = this.chain.then(job, job);
    this.chain = next.catch(() => undefined);
    return next;
  }

  private async start(): Promise<void> {
    const version = await gitVersion(this.opts.stateDir);
    if (!version) {
      this.state = 'unavailable';
      this.message = 'Version history is off: git is not installed on this computer. Install git and restart Markdown Notebook to turn it on.';
      this.log('git is not installed (or not on PATH); version history is off');
      return;
    }
    try {
      await this.ensureRepo();
      this.state = 'ready';
      this.sweep = setInterval(() => void this.commitNow(), this.opts.sweepMs ?? SWEEP_MS);
      this.sweep.unref?.();
      // What is there now is the first version of everything.
      await this.commit('Start of history');
      await this.backupIfMissing();
    } catch (err) {
      this.fail(err);
    }
  }

  private fail(err: unknown): void {
    this.state = 'error';
    this.message = 'Version history could not save a version. The Markdown Notebook log has the details.';
    // The log is the person's own; git's message may name local paths, which belong there only.
    this.log((err as Error).message);
  }

  /** Make the repository if there isn't one, and keep its exclude list current. */
  private async ensureRepo(): Promise<void> {
    const { gitDir } = this.opts;
    if (!existsSync(join(gitDir, 'HEAD'))) {
      mkdirSync(gitDir, { recursive: true });
      await git(this.place, ['init', '--quiet', '--bare', '--initial-branch=main', gitDir], { bare: true });
      this.log('started a new version history');
    }
    const info = join(gitDir, 'info');
    mkdirSync(info, { recursive: true });
    // Written each start, whatever was there: it is what keeps git from running programs.
    writeFileSync(join(info, 'attributes'), ATTRIBUTES);
    this.excludeText = '';
  }

  /**
   * Bring the exclude list up to date: the fixed patterns, the backup bundle if it is in the
   * notebook, and what a scan finds (nested repositories, big files), which is also reported.
   */
  private updateExcludes(): string[] {
    const lines = ['# Written by Markdown Notebook: never part of the history.', ...EXCLUDES];
    for (const file of this.bundleTargets()) {
      const rel = relative(this.opts.workTree, file);
      if (rel && !rel.startsWith('..') && !isAbsolute(rel)) lines.push(ignoreLine(rel.split(sep).join('/')));
    }
    const { repos, big } = scanNotebook(this.opts.workTree, this.opts.maxFileBytes ?? MAX_FILE_BYTES);
    for (const r of repos) lines.push(ignoreLine(r, true));
    for (const b of big) lines.push(ignoreLine(b));
    const problems: string[] = [];
    if (repos.length) problems.push(`these folders are git repositories of their own, so they are left out: ${list(repos)}`);
    if (big.length) problems.push(`these files are too big to keep versions of: ${list(big)}`);
    this.warning = problems.length ? `Version history: ${problems.join('; ')}.` : null;
    const text = `${lines.join('\n')}\n`;
    if (text !== this.excludeText) {
      writeFileSync(join(this.opts.gitDir, 'info', 'exclude'), text);
      this.excludeText = text;
    }
    return [...repos, ...big];
  }

  /** Something changed: commit once things have been quiet for a while. */
  record(): void {
    if (this.state !== 'ready' && this.state !== 'error' && this.state !== 'starting') return;
    const now = Date.now();
    if (!this.quiet) this.firstPending = now;
    else clearTimeout(this.quiet);
    const wait = Math.min(this.opts.quietMs ?? QUIET_MS, Math.max(0, this.firstPending + (this.opts.maxWaitMs ?? MAX_WAIT_MS) - now));
    this.quiet = setTimeout(() => void this.commitNow(), wait);
    this.quiet.unref?.();
  }

  /** Commit whatever changed, now. Resolves with whether a version was saved. */
  commitNow(message?: string): Promise<boolean> {
    if (this.quiet) clearTimeout(this.quiet);
    this.quiet = null;
    return this.queue(async () => {
      if (!this.available) return false;
      try {
        const made = await this.commit(message);
        this.state = 'ready';
        this.message = null;
        if (made) await this.maybeBackup();
        return made;
      } catch (err) {
        this.fail(err);
        return false;
      }
    });
  }

  private async commit(message?: string): Promise<boolean> {
    // A notes folder on a drive that isn't there now is not a notebook whose notes were deleted.
    if (!statSync(this.opts.workTree, { throwIfNoEntry: false })?.isDirectory()) return false;
    const leftOut = this.updateExcludes();
    // Excluding a path doesn't stop git from saving it if it is already in the history (a note
    // that grew too big, a folder that became a repository): stop tracking it first. The files
    // themselves are not touched; paths are literal (GIT_LITERAL_PATHSPECS).
    for (let i = 0; i < leftOut.length; i += 100) {
      await git(this.place, ['rm', '--cached', '-r', '--quiet', '--ignore-unmatch', '--', ...leftOut.slice(i, i + 100)]);
    }
    await git(this.place, ['add', '--all', '--', '.']);
    const staged = await git(this.place, ['diff', '--cached', '--name-status', '-z', '--no-renames']);
    const changes = parseNameStatus(staged);
    if (changes.length === 0) return false;
    await git(this.place, ['commit', '--quiet', '--no-verify', '-m', commitMessage(changes, message)]);
    this.lastCommit = new Date().toISOString();
    this.log(`saved a version (${changes.length} file${changes.length === 1 ? '' : 's'})`);
    return true;
  }

  /** Where the whole history is written as one bundle: the backup, the shared copy, both or neither. */
  private bundleTargets(): string[] {
    return [this.opts.backupPath, this.opts.sharePath].filter((p): p is string => typeof p === 'string' && p !== '');
  }

  private async backupIfMissing(): Promise<void> {
    if (this.bundleTargets().some((t) => !existsSync(t))) await this.writeBackup();
  }

  private async maybeBackup(): Promise<void> {
    if (!this.bundleTargets().length) return;
    const every = this.opts.backupEveryMs ?? BACKUP_EVERY_MS;
    const due = this.lastBackupAt + every - Date.now();
    if (due <= 0) return this.writeBackup();
    if (this.backupTimer) return;
    this.backupTimer = setTimeout(() => {
      this.backupTimer = null;
      void this.queue(() => this.writeBackup());
    }, due);
    this.backupTimer.unref?.();
  }

  /**
   * The whole history as one bundle, made once beside the repository and checked, then copied to
   * each place (the backup, the shared copy): written beside it and renamed, so a sync program
   * never sees half of one.
   */
  private async writeBackup(): Promise<void> {
    const targets = this.bundleTargets();
    if (!targets.length) return;
    this.lastBackupAt = Date.now();
    const built = join(dirname(this.opts.gitDir), `.history-bundle${TEMP_MARK}${process.pid}`);
    try {
      rmSync(built, { force: true });
      await git(this.place, ['bundle', 'create', '--quiet', built, '--all'], { bare: true });
      await git(this.place, ['bundle', 'verify', '--quiet', built], { bare: true });
      for (const target of targets) {
        const temp = join(dirname(target), `.${basename(target)}${TEMP_MARK}${process.pid}`);
        try {
          mkdirSync(dirname(target), { recursive: true });
          copyFileSync(built, temp);
          // The app's own file, not a change for the open pages (when it is in the notebook).
          registerArrival(target);
          // A sync program, or this app reading the last copy, may hold it for a moment.
          renameRetrying(temp, target);
        } finally {
          rmSync(temp, { force: true });
        }
      }
      this.lastBackup = new Date().toISOString();
      this.backupError = null;
    } catch (err) {
      this.backupError = 'The history backup could not be written. The Markdown Notebook log has the details.';
      this.log(`backup failed: ${(err as Error).message}`);
    } finally {
      rmSync(built, { force: true });
    }
  }

  /** Commit what is pending and stop (the app is closing). */
  async close(): Promise<void> {
    if (this.sweep) clearInterval(this.sweep);
    const bundleDue = this.backupTimer !== null;
    if (this.backupTimer) clearTimeout(this.backupTimer);
    this.backupTimer = null;
    const pending = this.quiet !== null;
    if (this.quiet) clearTimeout(this.quiet);
    this.quiet = null;
    if (pending) await this.commitNow();
    if (this.backupTimer) clearTimeout(this.backupTimer);
    // Versions not yet in the shared copy go there before it stops, so the other computers have
    // them (this one may be handing the history over). The backup is written with it.
    if (this.opts.sharePath && (bundleDue || this.backupTimer)) await this.queue(() => this.writeBackup());
    this.backupTimer = null;
    await this.chain;
  }
}

/** A few paths, for a message. */
function list(paths: string[]): string {
  return paths.length > 5 ? `${paths.slice(0, 5).join(', ')} and ${paths.length - 5} more` : paths.join(', ');
}

export interface Change {
  status: string;
  path: string;
}

/** `git diff --name-status -z` output: status, NUL, path, NUL, … */
export function parseNameStatus(out: string): Change[] {
  const parts = out.split('\0');
  const changes: Change[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const status = parts[i]!;
    const path = parts[i + 1]!;
    if (status && path) changes.push({ status: status[0]!, path });
  }
  return changes;
}

const VERB: Record<string, string> = { A: 'Add', D: 'Delete', M: 'Change' };

/** "Change Recipes/Tomato soup.md", or "Change 3 files" with the list below. Paths only. */
export function commitMessage(changes: Change[], subject?: string): string {
  const first = changes[0]!;
  const head =
    subject ??
    (changes.length === 1 ? `${VERB[first.status] ?? 'Change'} ${first.path}` : `Change ${changes.length} files`);
  if (changes.length === 1 && !subject) return head;
  const list = changes.slice(0, 100).map((c) => `${c.status} ${c.path}`);
  if (changes.length > 100) list.push(`… and ${changes.length - 100} more`);
  return `${head}\n\n${list.join('\n')}`;
}
