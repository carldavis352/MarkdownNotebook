import { dirname, join } from 'node:path';
import { notesState, type Config } from '../config.js';
import { DriveClient, type ClientOptions } from './client.js';
import type { DriveConnection } from './connection.js';
import { defaultLog, DriveProblem, type Log } from './google.js';
import { Exclusions } from './local.js';
import { SyncEngine, type PassResult } from './sync.js';
import type { ConflictRecord } from './syncState.js';

/**
 * When the sync runs: every `drive.intervalSeconds`, a few seconds after a change is saved, and
 * when the person asks. Never two at once: asking while one runs gets that one, followed by one
 * more. After a failure it waits longer each time (with some randomness), up to half an hour.
 */

export interface SyncStatus {
  state: 'idle' | 'syncing' | 'error';
  lastSync: string | null;
  lastError: string | null;
  /** What the last sync did. */
  last: Omit<PassResult, 'conflicts' | 'changedLocal'> | null;
  /** Files that changed on both sides, newest last, with where Drive's version was saved. */
  conflicts: ConflictRecord[];
  skipped: { tooLarge: string[]; badNames: string[]; duplicates: string[]; native: number; failed: string[] };
}

export interface RunnerOptions {
  log?: Log;
  /** Told the notebook paths a sync changed here. */
  onLocalChange?: (paths: string[]) => void;
  client?: ClientOptions;
  /** Wait this long after a save before syncing. */
  nudgeMs?: number;
  now?: () => Date;
}

const MAX_BACKOFF_MS = 30 * 60_000;
const LIST_LIMIT = 100;

export class DriveSync {
  private engine: SyncEngine | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private nudgeTimer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private stopped = true;
  private lastError: string | null = null;
  private last: SyncStatus['last'] = null;
  private readonly log: Log;
  /** Paths changed here since the last sync; null when a change didn't say which (look at everything). */
  private hints: Set<string> | null = new Set();
  private isWatching: () => boolean = () => false;

  constructor(
    private readonly config: Config,
    private readonly connection: DriveConnection,
    private readonly options: RunnerOptions = {},
  ) {
    this.log = options.log ?? defaultLog;
    connection.onChange = (connected) => (connected ? this.start() : this.stop());
  }

  /** Begin syncing, if Drive is connected and the notebook is there. */
  start(): void {
    this.stop();
    if (!this.config.notesRoot || !this.connection.connected()) return;
    this.stopped = false;
    this.schedule(2000);
  }

  stop(): void {
    this.stopped = true;
    this.engine = null;
    if (this.timer) clearTimeout(this.timer);
    if (this.nudgeTimer) clearTimeout(this.nudgeTimer);
    this.timer = this.nudgeTimer = null;
  }

  /**
   * The folder watcher is running: from now on its reports (`hint`) say what changed here, and the
   * notebook is walked only now and then, in case it missed something.
   */
  watching(isWatching: () => boolean): void {
    this.isWatching = isWatching;
  }

  /** These notebook paths changed here (null: something did, not saying what). Syncs soon. */
  hint(paths: readonly string[] | null): void {
    if (paths === null) this.hints = null;
    else if (this.hints) for (const p of paths) this.hints.add(p);
    this.nudge();
  }

  /** A change was saved here: sync soon. */
  nudge(): void {
    if (this.stopped) return;
    if (this.nudgeTimer) clearTimeout(this.nudgeTimer);
    this.nudgeTimer = setTimeout(() => void this.syncNow().catch(() => undefined), this.options.nudgeMs ?? 3000);
    this.nudgeTimer.unref();
  }

  /** Sync now; resolves when it (and any it had to wait for) is done. */
  async syncNow(): Promise<SyncStatus> {
    if (!this.connection.connected()) throw new DriveProblem('Google Drive is not connected.', 409);
    if (this.running) {
      this.again = true;
      await this.running;
      if (this.running) await this.running;
      return this.status();
    }
    this.stopped = false;
    this.running = this.loop().finally(() => {
      this.running = null;
    });
    await this.running;
    return this.status();
  }

  status(): SyncStatus {
    const engine = this.engine;
    const list = (set: Set<string> | undefined) => [...(set ?? [])].slice(0, LIST_LIMIT);
    return {
      state: this.running ? 'syncing' : this.lastError ? 'error' : 'idle',
      lastSync: engine?.state.lastSync ?? null,
      lastError: this.lastError,
      last: this.last,
      conflicts: engine ? [...engine.state.conflicts].reverse() : [],
      skipped: {
        tooLarge: list(engine?.skipped.tooLarge),
        badNames: list(engine?.skipped.badNames),
        duplicates: list(engine?.skipped.duplicates),
        native: engine?.skipped.native.size ?? 0,
        failed: list(engine?.skipped.failed),
      },
    };
  }

  /** Passes until no one asked for another. */
  private async loop(): Promise<void> {
    do {
      this.again = false;
      await this.once();
    } while (this.again && !this.stopped);
    this.schedule();
  }

  private async once(): Promise<void> {
    const root = this.config.notesRoot;
    if (!root || notesState(this.config) !== 'ready') return; // the folder isn't there right now
    try {
      const tokens = this.connection.tokens();
      if (!tokens) return;
      this.engine ??= this.makeEngine(root, tokens);
      const hints = this.hints;
      this.hints = new Set();
      let result;
      try {
        result = await this.engine.pass({ hints: this.isWatching() ? hints : null });
      } catch (err) {
        // Not looked at after all: keep them for the next try.
        if (hints === null) this.hints = null;
        else if (this.hints) for (const p of hints) this.hints.add(p);
        throw err;
      }
      const { conflicts: _c, changedLocal, ...counts } = result;
      this.last = counts;
      this.lastError = null;
      this.failures = 0;
      this.connection.setProblem(null);
      if (changedLocal.length) this.options.onLocalChange?.([...new Set(changedLocal)]);
      const did = [['uploaded', counts.uploaded], ['downloaded', counts.downloaded], ['deleted here', counts.deletedLocal], ['trashed in Drive', counts.trashedRemote], ['moved', counts.moved], ['conflicts', result.conflicts.length]]
        .filter(([, n]) => n)
        .map(([what, n]) => `${what} ${n}`);
      if (did.length || counts.full) this.log(`synced${counts.full ? ' (full)' : ''}${did.length ? `: ${did.join(', ')}` : ''}`);
    } catch (err) {
      this.failures++;
      this.lastError = err instanceof DriveProblem ? err.message : 'The sync stopped part way. The server log has the details.';
      if (err instanceof DriveProblem && (err.googleStatus === 401 || err.reason === 'invalid_grant')) this.connection.setProblem(err.message);
      this.log(`sync failed: ${err instanceof DriveProblem ? err.message : String((err as Error)?.message ?? err)}`);
    }
  }

  private makeEngine(root: string, tokens: NonNullable<ReturnType<DriveConnection['tokens']>>): SyncEngine {
    const drive = this.config.drive;
    const client = new DriveClient(tokens, { fetcher: this.connection.fetcher, endpoints: this.connection.endpoints, ...this.options.client });
    return new SyncEngine(client, {
      root,
      folderName: drive.folderName,
      statePath: join(dirname(drive.tokenPath), 'drive-sync.json'),
      exclusions: new Exclusions(drive.exclude, root, [this.config.historyGitDir, this.config.historyBackupPath]),
      maxBytes: drive.maxFileMB * 1024 * 1024,
      log: this.log,
      now: this.options.now,
    });
  }

  private schedule(delay?: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    const every = this.config.drive.intervalSeconds * 1000;
    const wait = delay ?? (this.failures ? Math.min(every * 2 ** this.failures, MAX_BACKOFF_MS) * (0.5 + Math.random() / 2) : every);
    this.timer = setTimeout(() => void this.syncNow().catch(() => undefined), wait);
    this.timer.unref();
  }
}
