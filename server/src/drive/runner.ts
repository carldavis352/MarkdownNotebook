import { join } from 'node:path';
import { notesState, type Config } from '../config.js';
import { FolderChooser, type ChosenFolder, type FolderChoice } from './chooser.js';
import { DriveClient, type ClientOptions } from './client.js';
import type { DriveConnection } from './connection.js';
import { defaultLog, DriveProblem, type Log } from './google.js';
import { Exclusions } from './local.js';
import { SyncEngine, type PassResult } from './sync.js';
import type { ConflictRecord, Direction } from './syncState.js';
import { LocalTrash, type TrashedFile } from './trash.js';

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
  skipped: { tooLarge: string[]; badNames: string[]; duplicates: string[]; native: number; failed: string[]; clashes: string[]; readOnly: string[] };
  /**
   * Deletes held back because there were many, waiting for the person: `local` would remove files
   * here (as in Drive), `remote` would trash them in Drive (as here). Up to 100 paths each.
   */
  waiting: { direction: Direction; count: number; paths: string[] }[];
  /** Files the sync removed here, newest first: in the local trash for 30 days. */
  removed: TrashedFile[];
}

export interface RunnerOptions {
  /** This notebook's own folder for Drive's records: its sync state and its local trash. */
  dir: string;
  /**
   * The notebook's folder in Google Drive: the app's own by name (made in My Drive when it is not
   * there), or, with full access, the one the person chose.
   */
  choice: FolderChoice;
  /** Remember a newly chosen folder. */
  saveChoice?: (choice: FolderChoice) => void;
  /** Whether another notebook already syncs with this Drive folder (by id): then it is not used. */
  taken?: (folderId: string) => boolean;
  /** The Drive folders the other notebooks sync with, or were set to (the chooser refuses them). */
  others?: () => string[];
  log?: Log;
  /** Told the notebook paths a sync changed here. */
  onLocalChange?: (paths: string[]) => void;
  client?: ClientOptions;
  /** Wait this long after a save before syncing. */
  nudgeMs?: number;
  now?: () => Date;
}

const MAX_BACKOFF_MS = 30 * 60_000;
/** The folder choice being checked and saved now, in any notebook (see chooseFolder). */
let choosing: Promise<unknown> = Promise.resolve();
/** "Sync now" no more often than this. */
const MANUAL_GAP_MS = 10_000;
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
  /** Stops the running sync between two requests to Google (on disconnect). */
  private abort: AbortController | null = null;
  private lastManual = 0;
  private readonly trash: LocalTrash;

  constructor(
    private readonly config: Config,
    private readonly connection: DriveConnection,
    private readonly options: RunnerOptions,
  ) {
    this.log = options.log ?? defaultLog;
    this.trash = new LocalTrash(join(options.dir, 'trash'), options.now);
    this.choice = options.choice;
  }

  private choice: FolderChoice;

  /** The name of the Drive folder it syncs with. */
  get folderName(): string {
    return this.chosen()?.name ?? this.choice.name;
  }

  /** The folder the person chose, while the app has full access to use it. */
  private chosen(): ChosenFolder | null {
    return this.choice.chosen && this.connection.fullAccess() ? this.choice.chosen : null;
  }

  /** For the panel: the folder's name, where it is, and whether the person chose it. */
  folder(): { name: string; location: string | null; chosen: boolean } {
    const chosen = this.chosen();
    return chosen ? { name: chosen.name, location: chosen.location, chosen: true } : { name: this.choice.name, location: null, chosen: false };
  }

  /** Browse and search the Drive's folders (full access only). */
  chooser(): FolderChooser {
    const tokens = this.connection.tokens();
    if (!tokens || !this.connection.fullAccess()) throw new DriveProblem('Choosing a folder needs full access to your Google Drive. Turn it on in this panel first.', 409);
    return new FolderChooser(new DriveClient(tokens, { fetcher: this.connection.fetcher, endpoints: this.connection.endpoints, ...this.options.client }));
  }

  /**
   * Sync with another folder from now on (checked by the chooser). What was agreed with the old one
   * is set aside: the first sync compares both sides afresh, and deletes nothing either way.
   */
  async chooseFolder(id: unknown): Promise<ChosenFolder> {
    // One choice at a time, app-wide: the check sees every choice made before it, so two notebooks
    // choosing the same folder at once can't both pass.
    const turn = choosing.then(async () => {
      const picked = await this.chooser().check(id, this.options.others?.() ?? []);
      this.choice = { ...this.choice, chosen: picked };
      this.options.saveChoice?.(this.choice);
      return picked;
    });
    choosing = turn.catch(() => undefined);
    const chosen = await turn;
    await this.halt();
    this.log(`syncing with the chosen Drive folder "${chosen.name}" from now on`);
    this.lastError = null;
    this.last = null;
    this.start();
    return chosen;
  }

  /** The folders this notebook has been set to sync with (for the other notebooks' chooser). */
  folderIds(): string[] {
    return [...new Set([this.engine?.state.folderId, this.choice.chosen?.id].filter((id): id is string => !!id))];
  }

  /** The Drive id of the folder it syncs with, once it has found or made it. */
  folderId(): string | null {
    return this.engine?.state.folderId ?? null;
  }

  /** Stop, and wait for a sync that is running to give up (it stops at its next request to Google). */
  async halt(): Promise<void> {
    this.stop();
    this.abort?.abort();
    await this.running?.catch(() => undefined);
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

  /**
   * "Sync now" from the panel: refused (null) within ten seconds of the last one, or when one is
   * running with another already waiting behind it.
   */
  async requestNow(): Promise<SyncStatus | null> {
    if (!this.connection.connected()) throw new DriveProblem('Google Drive is not connected.', 409);
    const now = Date.now();
    if (now - this.lastManual < MANUAL_GAP_MS || (this.running && this.again)) return null;
    this.lastManual = now;
    return this.syncNow();
  }

  /** Allow the held deletes in one direction (the next sync does them), or keep the files. */
  async decide(direction: unknown, allow: unknown): Promise<void> {
    if ((direction !== 'local' && direction !== 'remote') || typeof allow !== 'boolean') throw new DriveProblem('Say which deletes, and whether to allow them.');
    await this.running?.catch(() => undefined);
    const engine = this.engineOrNull();
    if (!engine?.state.pending[direction]) throw new DriveProblem('Nothing is waiting for that any more.', 409);
    engine.decide(direction, allow);
    this.log(allow ? `allowed: the held deletes (${direction === 'local' ? 'here' : 'in Google Drive'})` : `kept: the files the held deletes would have removed`);
    void this.syncNow().catch(() => undefined);
  }

  /** Put a file the sync removed back in the notebook. Returns where it went. */
  restore(id: unknown): string {
    const root = this.config.notesRoot;
    if (!root || notesState(this.config) !== 'ready') throw new DriveProblem('The notes folder is not available.', 503);
    const path = this.trash.restore(root, id);
    this.log(`restored from the local trash: ${path}`);
    this.hint([path]);
    this.options.onLocalChange?.([path]);
    return path;
  }

  /** The engine, made if Drive is connected (so the panel can show what is waiting). */
  private engineOrNull(): SyncEngine | null {
    if (this.engine) return this.engine;
    const root = this.config.notesRoot;
    const tokens = this.connection.tokens();
    if (!root || !tokens) return null;
    this.engine = this.makeEngine(root, tokens);
    return this.engine;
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
        clashes: list(engine?.skipped.clashes),
        readOnly: list(engine?.skipped.readOnly),
      },
      waiting: engine
        ? (['local', 'remote'] as const).flatMap((direction) => {
            const items = engine.state.pending[direction];
            return items ? [{ direction, count: items.length, paths: items.slice(0, LIST_LIMIT).map((i) => i.path) }] : [];
          })
        : [],
      removed: this.trash.list(LIST_LIMIT),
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
      this.abort = new AbortController();
      try {
        result = await this.engine.pass({ hints: this.isWatching() ? hints : null, signal: this.abort.signal });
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
      if (this.abort?.signal.aborted) {
        this.log('sync stopped: Google Drive was disconnected');
        return;
      }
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
      folderName: this.folderName,
      ...(this.chosen() ? { folderId: this.chosen()!.id } : {}),
      statePath: join(this.options.dir, 'sync.json'),
      ...(this.options.taken ? { taken: this.options.taken } : {}),
      // The notebook's own "not synced" list is read each time: its settings can change it.
      exclusions: new Exclusions(drive.exclude, root, [this.config.historyGitDir, this.config.historyBackupPath], () => this.config.syncExclude),
      trash: this.trash,
      maxDeletes: drive.maxDeletesPerPass,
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
