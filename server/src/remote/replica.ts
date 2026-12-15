import { closeSync, copyFileSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, utimesSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { renameRetrying, writeFileAtomic } from '../notes/atomicWrite.js';
import { registerGone, registerWriteHash } from '../live/writeRegistry.js';
import { locateSync, recheckSync, syncPathProblem } from '../notes/paths.js';
import { MERGE_MAX_BYTES, conflictCopyName, isText, mergeText } from './conflicts.js';
import { exactName, pruneEmptyParents } from './files.js';
import { dropTemp, HubClient, HubUnavailable, Stale } from './hub-client.js';
import { HashCache, describe, hashBuffer, isSyncExcluded, scanTree, unwritableHere, type FileEntry } from './manifest.js';
import { fileKind, isStoredOnHub } from './storage.js';

/**
 * Keeps a folder on this computer in step with a notebook on another one (the hub), over plain
 * HTTP, which on a tailnet means over Tailscale. No cloud service sits in the middle.
 *
 * **It works offline by design.** Each side is a complete copy. While this computer is away the hub
 * keeps serving the notebook, and this folder keeps working in Obsidian or the app. On reconnect
 * every file is compared three ways: here, the hub, and the version both last agreed on (the
 * *base*, kept in this computer's state folder). That tells "edited here" from "edited there" from
 * "edited on both":
 *
 * | here vs base | hub vs base | what happens                                              |
 * |--------------|-------------|-----------------------------------------------------------|
 * | same         | same        | nothing                                                   |
 * | same         | changed     | take the hub's (download, or delete here)                 |
 * | changed      | same        | send ours (upload, or delete there)                       |
 * | changed      | changed     | merge if the edits don't touch, else keep both (a copy)   |
 *
 * A delete racing an edit loses: the edit is kept. Nothing is silently overwritten: every upload
 * names the version it replaces and the hub refuses it if that is stale, and every replacement
 * here checks the file again first. What this side deletes goes to a trash folder for 30 days.
 *
 * **What the hub stores.** Notes, readable text and anything a browser can show sync both ways
 * (storage.ts). Everything else stays here: the hub is sent a list of it, never its bytes, and sync
 * never moves or deletes such a file on either side. Only text is merged.
 */

export interface ReplicaOptions {
  /** The folder on this computer. */
  root: string;
  /** The hub's API for the notebook, e.g. `http://100.64.0.10:8870/api/notebooks/garden-journal`. */
  remote: string;
  /** Where this replica keeps its base, caches and trash. Must be outside `root`. */
  stateDir: string;
  /** This computer's name, shown on the hub and in conflict copies. */
  device: string;
  /** How often to ask the hub whether anything changed. Default 10 s. */
  intervalMs?: number;
  /** Compare everything anyway this often. Default 5 min. */
  fullScanEveryMs?: number;
  /** Notebook-relative folders or files never synced, besides the built-in ones. */
  exclude?: string[];
  /** Hears the notebook-relative paths a pass changed in `root`. */
  onLocalChange?: (paths: string[]) => void;
  log?: (message: string) => void;
  fetch?: typeof fetch;
  now?: () => Date;
}

export type ReplicaState = 'starting' | 'idle' | 'syncing' | 'offline' | 'error';

export interface ReplicaStatus {
  state: ReplicaState;
  remote: string;
  device: string;
  /** When a pass last finished. */
  lastSync: string | null;
  /** When the hub last answered at all. */
  lastContact: string | null;
  lastError: string | null;
  passes: number;
  uploaded: number;
  downloaded: number;
  deletedLocal: number;
  deletedRemote: number;
  merged: number;
  /** Files kept only here, which the hub lists but doesn't store. */
  listed: number;
  /** Conflict copies this replica made, most recent last. */
  conflicts: string[];
  /** Files the last pass could not sync, and why. */
  skipped: { path: string; reason: string }[];
}

interface PersistedState {
  version: 1;
  remote: string;
  base: Record<string, string>;
}

const MAX_BACKOFF_MS = 60_000;
const NUDGE_DEBOUNCE_MS = 1_000;
export const TRASH_KEEP_DAYS = 30;
const CONFLICTS_KEPT = 50;
const SKIPPED_KEPT = 200;
/** Passes run back to back when files keep moving under one; the next poll carries on. */
const MAX_PASSES_AT_ONCE = 5;

type Tracker = (g: number | undefined) => void;

export class ReplicaSync {
  private readonly cache: HashCache;
  private readonly statePath: string;
  private readonly baseDir: string;
  readonly trashDir: string;
  private readonly intervalMs: number;
  private readonly fullScanEveryMs: number;
  private readonly exclude: string[];
  private readonly now: () => Date;
  private readonly log: (message: string) => void;
  private readonly hub: HubClient;

  /** The last version both sides agreed on, by path. */
  private base = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;
  private nudgeTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private running: Promise<void> | null = null;
  private again = false;
  /** Something says a pass is needed whatever the hub's counter says. */
  private dirty = true;
  private failures = 0;
  private lastEpoch: string | null = null;
  private lastGeneration = -1;
  private lastFullPass = 0;
  private passesSinceGc = 0;
  /** The listing the hub last took, so an unchanged one is not sent again. */
  private lastListing: string | null = null;
  private status_: ReplicaStatus;

  constructor(private readonly opts: ReplicaOptions) {
    this.intervalMs = opts.intervalMs ?? 10_000;
    this.fullScanEveryMs = opts.fullScanEveryMs ?? 5 * 60_000;
    this.exclude = opts.exclude ?? [];
    this.now = opts.now ?? (() => new Date());
    this.log = opts.log ?? ((m) => console.log(`[sync] ${m}`));
    this.hub = new HubClient(opts.remote, opts.device, opts.fetch ?? fetch, this.now);
    mkdirSync(opts.stateDir, { recursive: true });
    mkdirSync(opts.root, { recursive: true });
    this.statePath = join(opts.stateDir, 'replica-state.json');
    this.baseDir = join(opts.stateDir, 'base');
    this.trashDir = join(opts.stateDir, 'trash');
    this.cache = new HashCache(join(opts.stateDir, 'replica-hashes.json'));
    this.status_ = {
      state: 'starting',
      remote: opts.remote,
      device: opts.device,
      lastSync: null,
      lastContact: null,
      lastError: null,
      passes: 0,
      uploaded: 0,
      downloaded: 0,
      deletedLocal: 0,
      deletedRemote: 0,
      merged: 0,
      listed: 0,
      conflicts: [],
      skipped: [],
    };
    this.loadState();
  }

  status(): ReplicaStatus {
    const contact = this.hub.lastContact?.toISOString() ?? null;
    return { ...this.status_, lastContact: contact, conflicts: [...this.status_.conflicts], skipped: [...this.status_.skipped] };
  }

  // Running.

  start(): void {
    if (this.timer || this.stopped) return;
    this.cleanTrash();
    this.schedule(0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.nudgeTimer) clearTimeout(this.nudgeTimer);
    this.timer = null;
    this.nudgeTimer = null;
    await this.running?.catch(() => undefined);
  }

  /** Paths changed in `root` (from the folder watcher). A pass follows shortly. */
  nudge(paths: readonly string[] = []): void {
    this.dirty = true;
    // Hash what the watcher named again, even if its size and time look the same.
    for (const path of paths) this.cache.delete(path);
    if (this.stopped) return;
    if (this.nudgeTimer) clearTimeout(this.nudgeTimer);
    this.nudgeTimer = setTimeout(() => {
      this.nudgeTimer = null;
      void this.syncNow().catch(() => undefined);
    }, NUDGE_DEBOUNCE_MS);
  }

  /** Run a full pass now (or join the one running). */
  async syncNow(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        // Again while a pass says so (something moved under it), but not for ever.
        let passes = 0;
        do {
          this.again = false;
          await this.pass();
        } while (this.again && !this.stopped && ++passes < MAX_PASSES_AT_ONCE);
        this.failures = 0;
      } catch (err) {
        this.fail(err);
        throw err;
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  private schedule(ms: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tick();
    }, ms);
    this.timer.unref?.();
  }

  /** One poll: ask the hub's counter, and pass if anything says to. */
  private async tick(): Promise<void> {
    try {
      const state = await this.hub.state();
      const moved = state.epoch !== this.lastEpoch || state.generation !== this.lastGeneration;
      const due = Date.now() - this.lastFullPass >= this.fullScanEveryMs;
      if (moved || due || this.dirty) await this.syncNow();
      else if (this.status_.state !== 'error') this.status_.state = 'idle';
      this.failures = 0;
    } catch (err) {
      this.failures++;
      this.fail(err);
    }
    this.schedule(this.failures ? Math.min(this.intervalMs * 2 ** this.failures, MAX_BACKOFF_MS) : this.intervalMs);
  }

  private fail(err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    const offline = err instanceof HubUnavailable;
    if (this.status_.lastError !== message) this.log(offline ? `the server can't be reached; trying again: ${message}` : `sync error: ${message}`);
    this.status_.state = offline ? 'offline' : 'error';
    this.status_.lastError = message;
  }

  // One pass.

  private async pass(): Promise<void> {
    this.status_.state = 'syncing';
    this.dirty = false;
    const manifest = await this.hub.manifest();
    const policy = manifest.policy ?? null;
    const remote = new Map(manifest.files.map((f) => [f.path, f]));
    const held = new Set((manifest.held ?? []).map((f) => f.path));
    const skipped: { path: string; reason: string }[] = [];
    const local = new Map<string, FileEntry>();
    const listed = new Map<string, FileEntry>();
    const scanned = await scanTree(this.opts.root, this.cache, this.exclude, (path, reason) => skipped.push({ path, reason: `can't be synced: ${reason}` }));
    for (const [path, entry] of scanned) (policy && !isStoredOnHub(path, entry.size, policy) ? listed : local).set(path, entry);
    const paths = [...new Set([...local.keys(), ...listed.keys(), ...remote.keys(), ...this.base.keys()])].sort();

    // The hub's counter as it stands after OUR writes; any other move is someone else's.
    let generation = manifest.generation;
    let othersMoved = false;
    const tracked: Tracker = (g) => {
      if (typeof g !== 'number') return;
      if (g === generation + 1) generation = g;
      else othersMoved = true;
    };

    const changedHere: string[] = [];
    for (const path of paths) {
      if (this.stopped) break;
      if (isSyncExcluded(path, this.exclude)) continue;
      const problem = syncPathProblem(path);
      if (problem) {
        if (remote.has(path)) skipped.push({ path, reason: problem });
        continue;
      }
      try {
        if (listed.has(path)) await this.leaveListed(path, remote.get(path) ?? null, tracked, skipped);
        else if (held.has(path)) this.leaveHeld(path, local.get(path) ?? null, skipped);
        else await this.reconcile(path, local.get(path) ?? null, remote.get(path) ?? null, changedHere, tracked);
      } catch (err) {
        if (err instanceof HubUnavailable) {
          this.saveState();
          throw err;
        }
        if (err instanceof Stale) this.again = true;
        skipped.push({ path, reason: err instanceof Error ? err.message : String(err) });
      }
    }

    this.cache.save();
    this.saveState();
    if (policy) await this.sendListing([...listed.values()]);
    this.status_.listed = listed.size;
    if (++this.passesSinceGc >= 20) {
      this.passesSinceGc = 0;
      this.gcBase();
    }
    this.lastEpoch = manifest.epoch;
    this.lastGeneration = othersMoved ? -1 : generation;
    this.lastFullPass = Date.now();
    this.status_.passes++;
    this.status_.skipped = skipped.slice(0, SKIPPED_KEPT);
    this.status_.lastSync = this.now().toISOString();
    this.status_.lastError = skipped.length ? `${skipped.length} file${skipped.length === 1 ? '' : 's'} could not sync` : null;
    this.status_.state = 'idle';
    if (changedHere.length) this.opts.onLocalChange?.(changedHere);
  }

  /** Decide one path. See the table at the top of this file. */
  private async reconcile(path: string, here: FileEntry | null, there: FileEntry | null, changedHere: string[], tracked: Tracker): Promise<void> {
    const b = this.base.get(path) ?? null;
    const l = here?.hash ?? null;
    const r = there?.hash ?? null;
    if (l === r) {
      if (l && here) this.settle(path, l);
      else this.base.delete(path);
      return;
    }
    if (l === b) {
      // Only the hub moved.
      if (there) await this.download(path, there, l, changedHere);
      else await this.deleteHere(path, l, changedHere);
      return;
    }
    if (r === b) {
      // Only this computer moved.
      if (here) await this.upload(path, here, r, tracked);
      else await this.deleteThere(path, r, tracked);
      return;
    }
    // Both moved. A delete loses to an edit.
    if (!here && there) return this.download(path, there, null, changedHere);
    if (here && !there) return this.upload(path, here, null, tracked);
    if (here && there) return this.resolveBoth(path, here, there, b, changedHere, tracked);
  }

  /** A file here of a kind or size the hub doesn't store. It stays as it is; the hub hears of it in the listing. */
  private async leaveListed(path: string, there: FileEntry | null, tracked: Tracker, skipped: { path: string; reason: string }[]): Promise<void> {
    const b = this.base.get(path) ?? null;
    if (there && b !== null && there.hash === b) {
      // It outgrew what the hub stores. The hub still has the version both last agreed on, now out
      // of date: drop that one, and list this one instead.
      await this.deleteThere(path, b, tracked);
      return;
    }
    if (there) {
      skipped.push({ path, reason: 'too large for the server to store, and edited there as well: compare the two by hand' });
      return;
    }
    this.base.delete(path);
  }

  /** The hub has a copy it doesn't sync (it outgrew what the hub stores). Leave ours be. */
  private leaveHeld(path: string, here: FileEntry | null, skipped: { path: string; reason: string }[]): void {
    if (here) skipped.push({ path, reason: 'the server’s copy is too large to sync, so this one is not sent either' });
    else this.base.delete(path);
  }

  private async sendListing(files: FileEntry[]): Promise<void> {
    const digest = hashBuffer(JSON.stringify(files.map((f) => [f.path, f.hash, f.size])));
    if (digest === this.lastListing) return;
    const problem = await this.hub.sendListing(this.opts.root, files);
    if (problem) {
      this.log(`the server did not take the list of files kept here: ${problem}`);
      return;
    }
    this.lastListing = digest;
  }

  // The hub.

  private async upload(path: string, here: FileEntry, expect: string | null, tracked: Tracker, count = true): Promise<void> {
    const abs = this.at(path);
    tracked(await this.hub.upload(path, abs, here, expect));
    this.settle(path, here.hash);
    if (!count) return;
    this.status_.uploaded++;
    this.log(`↑ ${path}`);
  }

  private async deleteThere(path: string, expect: string | null, tracked: Tracker): Promise<void> {
    if (expect === null) {
      this.base.delete(path);
      return;
    }
    tracked(await this.hub.remove(path, expect));
    this.base.delete(path);
    this.status_.deletedRemote++;
    this.log(`✕ ${path} (deleted on the server)`);
  }

  /** Fetch the hub's version into a temporary file beside the note, checked against the manifest. */
  private async fetch(path: string, there: FileEntry): Promise<{ tmp: string; mtimeMs: number }> {
    const { tmp, hash, mtimeMs } = await this.hub.fetchToTemp(path, this.at(path));
    if (hash !== there.hash) {
      // It changed on the hub between the manifest and the fetch. The next pass sees the new one.
      dropTemp(tmp);
      this.again = true;
      throw new Error('changed on the server while it was fetched; will try again');
    }
    return { tmp, mtimeMs };
  }

  // This computer.

  /** Where a path is here, checked by notes/paths.ts: inside the folder, never through a link. */
  private at(path: string): string {
    return locateSync(this.opts.root, path);
  }

  /** Whether `path` here is still exactly what the pass saw (null: not there). */
  private async unchangedHere(path: string, expect: string | null): Promise<boolean> {
    const abs = this.at(path);
    if (!existsSync(abs)) return expect === null;
    if (expect === null) return false;
    this.cache.delete(path);
    const now = await describe(abs, path, this.cache);
    return now?.hash === expect;
  }

  /** Refuse a path this computer can't hold, or one whose case clashes with a file already here. */
  private writableHere(path: string): void {
    const why = unwritableHere(path);
    if (why) throw new Error(`can't be made on this computer: its name ${why}`);
    const abs = this.at(path);
    if (!existsSync(abs)) return;
    const actual = exactName(abs);
    const wanted = abs.slice(dirname(abs).length + 1);
    if (actual !== null && actual !== wanted) throw new Error(`differs only in capitals from "${actual}", which is already here`);
  }

  /** Put a fetched temporary file at `path`, after checking the way there again. */
  private place(path: string, tmp: string, hash: string, mtimeMs: number): void {
    const abs = this.at(path);
    try {
      recheckSync(this.opts.root, path, abs);
      registerWriteHash(abs, hash);
      renameRetrying(tmp, abs);
    } catch (err) {
      dropTemp(tmp);
      throw err;
    }
    this.stamp(abs, mtimeMs);
  }

  private async download(path: string, there: FileEntry, expectHere: string | null, changedHere: string[]): Promise<void> {
    this.writableHere(path);
    const { tmp, mtimeMs } = await this.fetch(path, there);
    if (!(await this.unchangedHere(path, expectHere))) {
      dropTemp(tmp);
      this.again = true;
      throw new Error('edited here while it was fetched; will try again');
    }
    this.place(path, tmp, there.hash, mtimeMs || there.mtimeMs);
    this.settle(path, there.hash);
    changedHere.push(path);
    this.status_.downloaded++;
    this.log(`↓ ${path}`);
  }

  private async deleteHere(path: string, expect: string | null, changedHere: string[]): Promise<void> {
    if (expect === null) {
      this.base.delete(path);
      return;
    }
    if (!(await this.unchangedHere(path, expect))) {
      this.again = true;
      throw new Error('edited here while it was being deleted; will try again');
    }
    this.toTrash(path);
    pruneEmptyParents(this.opts.root, path);
    this.base.delete(path);
    this.cache.delete(path);
    changedHere.push(path);
    this.status_.deletedLocal++;
    this.log(`✕ ${path} (deleted here; a copy is in the sync trash)`);
  }

  /** Both sides edited. Merge text if the edits don't touch; otherwise keep both. */
  private async resolveBoth(path: string, here: FileEntry, there: FileEntry, b: string | null, changedHere: string[], tracked: Tracker): Promise<void> {
    const abs = this.at(path);
    const baseText = b ? this.readBase(b) : null;
    if (baseText !== null && here.size <= MERGE_MAX_BYTES && there.size <= MERGE_MAX_BYTES) {
      const { tmp } = await this.fetch(path, there);
      const theirs = readFileSync(tmp);
      dropTemp(tmp);
      const ours = readFileSync(abs);
      if (hashBuffer(ours) === here.hash && isText(ours) && isText(theirs)) {
        const merged = mergeText(baseText, ours.toString('utf8'), theirs.toString('utf8'));
        if (merged !== null) {
          if (!(await this.unchangedHere(path, here.hash))) {
            this.again = true;
            throw new Error('edited here while it was merged; will try again');
          }
          recheckSync(this.opts.root, path, abs);
          writeFileAtomic(abs, merged);
          this.cache.delete(path);
          const after = await describe(abs, path, this.cache);
          if (!after) throw new Error('went away while it was merged');
          // The hub's version is the base for this upload: the merge holds it already. If the hub
          // moved again since, it refuses, and the next pass merges once more.
          await this.upload(path, after, there.hash, tracked, false);
          this.status_.merged++;
          changedHere.push(path);
          this.log(`⇄ ${path} (edits from both sides merged)`);
          return;
        }
      }
    }
    await this.setAside(path, here, there, changedHere, tracked);
  }

  /**
   * Keep both: this computer's version goes to a conflict copy beside the note, and the hub's takes
   * the note's own path. The copy is then sent to the hub, so every device and the app see it.
   */
  private async setAside(path: string, here: FileEntry, there: FileEntry, changedHere: string[], tracked: Tracker): Promise<void> {
    const abs = this.at(path);
    const { tmp, mtimeMs } = await this.fetch(path, there);
    if (!(await this.unchangedHere(path, here.hash))) {
      dropTemp(tmp);
      this.again = true;
      throw new Error('edited here while a conflict was being kept; will try again');
    }
    let copy = conflictCopyName(path, this.now(), this.opts.device);
    for (let n = 2; existsSync(this.at(copy)); n++) copy = conflictCopyName(path, this.now(), `${this.opts.device} ${n}`);
    const copyAbs = this.at(copy);
    try {
      recheckSync(this.opts.root, path, abs);
      registerGone(abs);
      registerWriteHash(copyAbs, here.hash);
      renameRetrying(abs, copyAbs);
    } catch (err) {
      dropTemp(tmp);
      throw err;
    }
    this.place(path, tmp, there.hash, mtimeMs || there.mtimeMs);
    this.settle(path, there.hash);
    changedHere.push(path, copy);
    this.status_.conflicts = [...this.status_.conflicts, copy].slice(-CONFLICTS_KEPT);
    this.log(`! ${path}: edited on both sides; this computer's version is kept as "${copy}"`);
    const copyEntry = await describe(copyAbs, copy, this.cache);
    if (copyEntry) await this.upload(copy, copyEntry, null, tracked);
  }

  private stamp(abs: string, mtimeMs: number): void {
    if (!(mtimeMs > 0) || mtimeMs > Date.now() + 86_400_000) return;
    try {
      const when = new Date(mtimeMs);
      utimesSync(abs, when, when);
    } catch {
      // A file time is a nicety; the bytes are what matter.
    }
  }

  /**
   * Move a file this pass is deleting into the sync trash rather than destroying it: a deletion
   * that turns out to be a mistake should cost a trip to a folder, not a lost note.
   */
  private toTrash(path: string): void {
    const abs = this.at(path);
    const day = this.now().toISOString().slice(0, 10);
    const names = path.split('/');
    const last = names.pop()!;
    const dot = last.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [last.slice(0, dot), last.slice(dot)] : [last, ''];
    let dest = join(this.trashDir, day, ...names, last);
    for (let n = 2; existsSync(dest); n++) dest = join(this.trashDir, day, ...names, `${stem} (${n})${ext}`);
    mkdirSync(dirname(dest), { recursive: true });
    recheckSync(this.opts.root, path, abs);
    registerGone(abs);
    try {
      renameSync(abs, dest);
    } catch {
      copyFileSync(abs, dest);
      unlinkSync(abs);
    }
  }

  /** Forget what has been in the trash longer than 30 days. */
  cleanTrash(): void {
    if (!existsSync(this.trashDir)) return;
    const cutoff = this.now().getTime() - TRASH_KEEP_DAYS * 86_400_000;
    for (const day of readdirSync(this.trashDir)) {
      const t = Date.parse(day);
      if (/^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(t) && t < cutoff) rmSync(join(this.trashDir, day), { recursive: true, force: true });
    }
  }

  // The base.

  /** Both sides now hold `hash` at `path`: remember it, with a copy of the text to merge against later. */
  private settle(path: string, hash: string): void {
    this.base.set(path, hash);
    const kind = fileKind(path);
    if (kind !== 'note' && kind !== 'text') return;
    const file = join(this.baseDir, hash);
    if (existsSync(file)) return;
    try {
      // Read through one open handle: its size and its bytes are of the same file.
      const fd = openSync(this.at(path), 'r');
      let bytes: Buffer;
      try {
        if (fstatSync(fd).size > MERGE_MAX_BYTES) return;
        bytes = readFileSync(fd);
      } finally {
        closeSync(fd);
      }
      if (hashBuffer(bytes) !== hash || !isText(bytes)) return;
      mkdirSync(this.baseDir, { recursive: true });
      writeFileAtomic(file, bytes);
    } catch {
      // Without a base copy, a later edit on both sides becomes a conflict copy instead of a merge.
    }
  }

  private readBase(hash: string): string | null {
    try {
      return readFileSync(join(this.baseDir, hash), 'utf8');
    } catch {
      return null;
    }
  }

  /** Drop base copies no path refers to any more. */
  private gcBase(): void {
    if (!existsSync(this.baseDir)) return;
    const live = new Set(this.base.values());
    for (const name of readdirSync(this.baseDir)) if (!live.has(name)) rmSync(join(this.baseDir, name), { force: true });
  }

  private loadState(): void {
    if (!existsSync(this.statePath)) return;
    try {
      const s = JSON.parse(readFileSync(this.statePath, 'utf8')) as PersistedState;
      // A base agreed with a DIFFERENT hub means nothing here: compare afresh.
      if (s.version === 1 && s.remote === this.opts.remote && s.base && typeof s.base === 'object') {
        this.base = new Map(Object.entries(s.base).filter(([, h]) => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h)));
      }
    } catch {
      this.log('the sync state could not be read; comparing everything afresh (nothing is overwritten)');
    }
  }

  private saveState(): void {
    const state: PersistedState = { version: 1, remote: this.opts.remote, base: Object.fromEntries(this.base) };
    writeFileAtomic(this.statePath, JSON.stringify(state));
  }
}
