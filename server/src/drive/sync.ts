import { posix } from 'node:path';
import { NotebookError } from '../notes/paths.js';
import { DriveApiError, FOLDER, isGoogleNative, type DriveClient, type DriveFile } from './client.js';
import { defaultLog, DriveProblem, type Log } from './google.js';
import * as local from './local.js';
import { conflictPathFree, existsIn, foldKey, join, mimeOf, newSkipped, parentOf, walkRemote, type Skipped } from './remote.js';
import { SyncState, type Baseline, type ConflictRecord, type DeleteItem, type Direction } from './syncState.js';
import { stampOf, type LocalTrash } from './trash.js';

/**
 * Two-way sync between the notebook folder and the app's folder in Google Drive.
 *
 * For each file, both sides are compared with what they last agreed on (see `syncState.ts`):
 *
 *   - Changed on one side only: the change is copied to the other.
 *   - Changed on both: **nothing is lost.** As in the original app, Google Drive's version keeps the
 *     name, and this computer's is saved beside it as `Name (conflict YYYY-MM-DD HH-mm).md` (and
 *     goes to Drive too). It is read at the moment the note is replaced, with nothing awaited in
 *     between, so a save made in the app is either in the copy or not yet made.
 *   - Deleted on one side: the delete is copied only if the other side hasn't changed since; if it
 *     has, the file is brought back. Drive deletes go to Drive's trash, never for good.
 *   - Renamed or moved: followed on the other side (by Drive id one way, by content the other), so
 *     a rename is not a delete and a new upload.
 *   - Read-only in Drive (shared with the person to view only): Drive's changes download; changes
 *     made here stay here, and the file is listed as read-only rather than retried each time. A
 *     read-only file deleted here is brought back, since Drive won't let it go.
 *
 * The first sync, and every so often after, lists both sides in full. In between, Drive's list of
 * changes since a saved page token says what changed there (one request when nothing did), and a
 * look at file sizes and times says what changed here.
 */

export interface SyncOptions {
  root: string;
  folderName: string;
  /** The Drive folder chosen for the notebook (full access): synced with it, never one found by name. */
  folderId?: string;
  statePath: string;
  exclusions: local.Exclusions;
  maxBytes: number;
  log?: Log;
  now?: () => Date;
  caseInsensitive?: boolean;
  /** How often to list both sides in full anyway. */
  fullEveryMs?: number;
  /** With the folder watcher's hints, how often to walk the notebook anyway, in case it missed one. */
  localScanEveryMs?: number;
  /** Where notes the sync removes here go, instead of being deleted. */
  trash: LocalTrash;
  /** More deletes than this in one sync (either way) wait for the person to allow them. */
  maxDeletes: number;
  /** Whether another notebook already syncs with a Drive folder (by id): such a folder is never shared. */
  taken?: (folderId: string) => boolean;
}

export interface PassResult {
  full: boolean;
  uploaded: number;
  downloaded: number;
  deletedLocal: number;
  trashedRemote: number;
  moved: number;
  conflicts: ConflictRecord[];
  /** Notebook paths the pass changed here, for the open pages to refresh. */
  changedLocal: string[];
}

const SIX_HOURS = 6 * 3600_000;
/** How long the person's "Allow" holds: for the sync it starts, and not after. */
export const APPROVAL_MS = 10 * 60_000;
const CLASH = new Set(['EEXIST', 'ENOTDIR', 'EISDIR', 'ENAMETOOLONG']);
const TEN_MINUTES = 10 * 60_000;
type Remote = DriveFile | null;

/** Drive says the person may only view this file. Only when it says so: silence means they may edit. */
const readOnly = (file: DriveFile): boolean => file.capabilities?.canEdit === false;

export class SyncEngine {
  readonly state: SyncState;
  skipped: Skipped = newSkipped();
  private readonly log: Log;
  private readonly now: () => Date;
  private readonly caseInsensitive: boolean;
  private result!: PassResult;
  private lastLocalScan = 0;
  /** This sync's deletes, done only at its end, and only if not too many. */
  private plan: Record<Direction, DeleteItem[]> = { local: [], remote: [] };
  /** A file was left this sync because it changed here meanwhile: the next sync lists Drive in full. */
  private lookAgain = false;

  constructor(
    private readonly client: DriveClient,
    private readonly o: SyncOptions,
  ) {
    // Another folder is another sync: what was agreed with the old one doesn't hold for it.
    this.state = new SyncState(o.statePath, o.root, o.folderId ? `${o.folderName} (${o.folderId})` : o.folderName);
    this.log = o.log ?? defaultLog;
    this.now = o.now ?? (() => new Date());
    this.caseInsensitive = o.caseInsensitive ?? (process.platform === 'win32' || process.platform === 'darwin');
  }

  /**
   * One sync. The caller makes sure only one runs at a time. `hints` are the notebook paths that
   * changed here since the last sync, from the folder watcher and the app's own saves; without
   * them (no watcher), or every so often anyway, the whole notebook is looked at.
   */
  async pass({ full = false, hints = null, signal }: { full?: boolean; hints?: ReadonlySet<string> | null; signal?: AbortSignal } = {}): Promise<PassResult> {
    this.client.signal = signal;
    this.result = { full: false, uploaded: 0, downloaded: 0, deletedLocal: 0, trashedRemote: 0, moved: 0, conflicts: [], changedLocal: [] };
    this.plan = { local: [], remote: [] };
    this.lookAgain = false;
    try {
      const dropped = this.o.trash.prune();
      if (dropped) this.log(`the local trash of removed notes is full: the oldest ${dropped} files in it were deleted for good`);
      await this.ensureFolder();
      const due = Date.now() - this.state.lastFull > (this.o.fullEveryMs ?? SIX_HOURS);
      if (full || due || !this.state.pageToken || !(await this.deltaPass(hints))) await this.fullPass();
      await this.applyDeletes();
      this.state.lastSync = this.now().toISOString();
    } finally {
      // An "Allow" is for one sync only: what it didn't cover asks again.
      this.state.approved = {};
      // A file left because it changed here while Drive's version came down: Drive's list of
      // changes has moved past that change, so the next sync lists Drive in full to see it again.
      if (this.lookAgain) this.state.lastFull = 0;
      this.state.save(); // what was agreed so far is kept, even when the pass stops part way
    }
    return this.result;
  }

  /** The notebook's folder in Drive: the one remembered, or the app's by name, or a new one. */
  private async ensureFolder(): Promise<void> {
    if (this.o.folderId) {
      const f = await this.client.getFile(this.o.folderId);
      // Never another folder in its place: the person chose this one.
      if (!f || f.trashed || f.mimeType !== FOLDER) {
        throw new DriveProblem(`The folder "${this.o.folderName}" is no longer in your Google Drive, or this account can no longer open it. Choose another with Change folder.`, 409);
      }
      if (this.state.folderId !== f.id) this.state.reset();
      this.state.folderId = f.id;
      this.state.folders.set('', f.id);
      return;
    }
    if (this.state.folderId) {
      const f = await this.client.getFile(this.state.folderId);
      if (f && !f.trashed && f.mimeType === FOLDER) {
        this.state.folders.set('', f.id);
        return;
      }
      // Gone or in the trash. Starting afresh compares both sides again and deletes nothing here.
      this.log(`the folder "${this.o.folderName}" is no longer in Google Drive; syncing to a new one`);
      this.state.reset();
    }
    let found = await this.client.findFolder(this.o.folderName);
    // Two notebooks never sync with one folder: that would mix their notes.
    if (found && this.o.taken?.(found.id)) found = null;
    found ??= await this.client.createFolder(this.o.folderName, null);
    this.state.folderId = found.id;
    this.state.folders.set('', found.id);
  }

  private async fullPass(): Promise<void> {
    this.result.full = true;
    // Everything is looked at again, so what was left out is listed afresh (a delta sync adds to it).
    this.skipped = newSkipped();
    this.state.lastFull = Date.now();
    // The token first: a change made while listing is then still in the next list of changes.
    const token = await this.client.startPageToken();
    const remote = await walkRemote(this.client, this.state.folderId!, this.o.exclusions, this.skipped, this.caseInsensitive);
    const here = local.walkLocal(this.o.root, this.o.exclusions);
    this.lastLocalScan = Date.now();
    this.matchCase(remote.files, here.files);
    const oldFolders = new Map(this.state.folders);
    // Only the folders Drive has now: one trashed there is made again if files here still need it.
    this.state.folders.clear();
    for (const [path, id] of remote.folders) this.state.folders.set(path, id);

    await this.followRemoteMoves(remote.files, here.files);
    const remoteOf = (path: string): Remote => remote.files.get(path) ?? null;
    await this.followLocalMoves(here.files, remoteOf, [...here.files.keys()].filter((p) => !this.state.files.has(p) && !remote.files.has(p)));
    // Drive's files just moved to follow a rename here are at their new paths now, not where the
    // listing found them (else the old name would come back, and the new one look deleted in Drive).
    const pathById = new Map([...this.state.files].map(([path, b]) => [b.id, path]));
    for (const [path, file] of [...remote.files]) {
      const now = pathById.get(file.id);
      if (now === undefined || now === path || remote.files.has(now)) continue;
      remote.files.delete(path);
      remote.files.set(now, { ...file, name: posix.basename(now) });
    }
    const paths = new Set([...remote.files.keys(), ...here.files.keys(), ...this.state.files.keys()]);
    for (const path of [...paths].sort()) await this.settle(path, remoteOf(path), here.files.get(path) ?? null);
    await this.settleFolders(remote.folders, here.folders, oldFolders);
    this.state.pageToken = token;
  }

  /**
   * What changed since the saved page token. False when a folder was renamed, moved or deleted in
   * Drive, which a full listing handles better.
   */
  private async deltaPass(hints: ReadonlySet<string> | null): Promise<boolean> {
    const changed = new Map<string, Remote>();
    let token = this.state.pageToken!;
    for (;;) {
      const page = await this.client.changes(token);
      for (const c of page.changes) changed.set(c.fileId, c.removed || !c.file || c.file.trashed ? null : c.file);
      if (page.newStartPageToken) {
        token = page.newStartPageToken;
        break;
      }
      if (!page.nextPageToken) break;
      token = page.nextPageToken;
    }
    // A path left out since it was synced stays as it is on both sides, as in a full listing: only
    // the record of what was agreed goes. Otherwise, missing from the walk here, it looks deleted.
    for (const path of [...this.state.files.keys()]) if (this.o.exclusions.excluded(path)) this.state.files.delete(path);
    const filesById = new Map([...this.state.files].map(([path, b]) => [b.id, path]));
    const foldersById = new Map([...this.state.folders].map(([path, id]) => [id, path]));
    const cache = new Map<string, DriveFile | null>();
    const remoteAt = new Map<string, Remote>();
    for (const [id, file] of changed) {
      if (id === this.state.folderId) continue;
      const known = foldersById.get(id);
      if (known !== undefined) {
        if (!file || (await this.resolve(file, foldersById, cache)) !== known) return false;
        continue;
      }
      const path = file && !(file.mimeType !== FOLDER && isGoogleNative(file.mimeType)) ? await this.resolve(file, foldersById, cache) : null;
      if (file?.mimeType === FOLDER) {
        if (path !== null) {
          this.state.folders.set(path, id);
          foldersById.set(id, path);
          await this.guard(path, async () => local.makeFolder(this.o.root, path));
        }
        continue;
      }
      const before = filesById.get(id);
      if (before !== undefined && path !== null && before !== path) return false; // moved in Drive
      // Gone from there, unless another file took its place (a program that saves a new file and
      // then trashes the old one): the list of changes can name the new one first.
      if (before !== undefined && path === null && !remoteAt.get(before)) remoteAt.set(before, null);
      if (path !== null) remoteAt.set(path, file);
    }
    // Here: only the files hinted at (and those agreed under a hinted folder), unless a walk is due.
    let scope: Set<string> | null = null;
    let here = null;
    if (hints && Date.now() - this.lastLocalScan < (this.o.localScanEveryMs ?? TEN_MINUTES)) {
      scope = new Set(hints);
      for (const hint of hints) for (const path of this.state.files.keys()) if (path.startsWith(`${hint}/`)) scope.add(path);
      for (const path of remoteAt.keys()) scope.add(path);
      here = local.lookLocal(this.o.root, this.o.exclusions, scope);
    }
    if (!here) {
      scope = null;
      here = local.walkLocal(this.o.root, this.o.exclusions);
      this.lastLocalScan = Date.now();
    }
    const inScope = (path: string) => scope === null || scope.has(path);
    this.matchCase(remoteAt, here.files);
    const touched = new Set(remoteAt.keys());
    for (const [path, stat] of here.files) {
      const b = this.state.files.get(path);
      if (!b || b.size !== stat.size || b.mtimeMs !== stat.mtimeMs) touched.add(path);
    }
    for (const path of this.state.files.keys()) if (inScope(path) && !here.files.has(path)) touched.add(path);
    const remoteOf = (path: string): Remote => (remoteAt.has(path) ? remoteAt.get(path)! : this.asRemote(path));
    await this.followLocalMoves(here.files, remoteOf, [...touched].filter((p) => here.files.has(p) && !this.state.files.has(p) && !remoteOf(p)), touched, inScope);
    for (const path of [...touched].sort()) await this.settle(path, remoteOf(path), here.files.get(path) ?? null);
    for (const path of here.folders) if (!this.state.folders.has(path)) await this.remoteFolder(path);
    this.state.pageToken = token;
    return true;
  }

  /** Where a Drive file is in the notebook, by its folders; null when it is not in it. */
  private async resolve(file: DriveFile, foldersById: Map<string, string>, cache: Map<string, DriveFile | null>): Promise<string | null> {
    const names = [file.name];
    let parent = file.parents?.[0];
    for (let depth = 0; parent && depth < 32; depth++) {
      const known = foldersById.get(parent);
      if (known !== undefined) {
        const path = names.reduce((acc, n) => join(acc, n), known);
        if (this.o.exclusions.excluded(path)) return null;
        if (local.unsyncableName(path) || (file.mimeType !== FOLDER && local.notALayout(path))) {
          this.skipped.badNames.add(path);
          return null;
        }
        return path;
      }
      if (!cache.has(parent)) cache.set(parent, await this.client.getFile(parent));
      const p = cache.get(parent);
      if (!p || p.trashed) return null;
      names.unshift(p.name);
      parent = p.parents?.[0];
    }
    return null;
  }

  /** On a disk that ignores case, a Drive name that differs only in case is the same local file. */
  private matchCase(remote: Map<string, Remote>, here: Map<string, local.LocalFile>): void {
    if (!this.caseInsensitive) return;
    const folded = new Map([...here.keys()].map((p) => [foldKey(p, true), p]));
    for (const [path, file] of [...remote]) {
      const mine = folded.get(foldKey(path, true));
      if (mine && mine !== path && !remote.has(mine)) {
        remote.delete(path);
        remote.set(mine, file);
      }
    }
  }

  /** What Drive has at a path that its list of changes didn't mention: what was agreed. */
  private asRemote(path: string): Remote {
    const b = this.state.files.get(path);
    return b ? { id: b.id, name: posix.basename(path), mimeType: mimeOf(path), md5Checksum: b.md5, size: String(b.size) } : null;
  }

  /** Files moved or renamed in Drive (the same id at a new path) are moved here too. */
  private async followRemoteMoves(remote: Map<string, DriveFile>, here: Map<string, local.LocalFile>): Promise<void> {
    const pathById = new Map([...remote].map(([path, f]) => [f.id, path]));
    for (const [from, b] of [...this.state.files]) {
      const to = pathById.get(b.id);
      if (to === undefined || to === from) continue;
      this.state.files.delete(from);
      // Moved here too only when it is where it was and the new place is free; otherwise both are compared afresh.
      if (!here.has(from) || here.has(to)) continue;
      await this.guard(from, async () => {
        const stat = local.moveLocal(this.o.root, from, to);
        here.delete(from);
        if (stat) here.set(to, { size: stat.size, mtimeMs: stat.mtimeMs });
        this.state.files.set(to, { ...b, size: stat?.size ?? b.size, mtimeMs: stat?.mtimeMs ?? b.mtimeMs });
        this.result.moved++;
        this.result.changedLocal.push(from, to);
        this.log(`moved here, as in Google Drive: ${from} -> ${to}`);
      });
    }
  }

  /**
   * Files moved or renamed here: a new file with exactly the bytes of one that went missing, when
   * Drive's copy hasn't changed. Drive's file is moved, keeping its history there.
   */
  private async followLocalMoves(
    here: Map<string, local.LocalFile>,
    remoteOf: (p: string) => Remote,
    newcomers: string[],
    touched?: Set<string>,
    inScope: (path: string) => boolean = () => true,
  ): Promise<void> {
    const gone = [...this.state.files].filter(([path, b]) => inScope(path) && !here.has(path) && remoteOf(path)?.md5Checksum === b.md5);
    if (!gone.length || !newcomers.length) return;
    const byMd5 = new Map<string, [string, Baseline][]>();
    for (const g of gone) byMd5.set(g[1].md5, [...(byMd5.get(g[1].md5) ?? []), g]);
    for (const to of newcomers) {
      const stat = here.get(to)!;
      if (!gone.some(([, b]) => b.size === stat.size)) continue; // no candidate: don't read it
      const md5 = await local.hashFile(this.o.root, to);
      const candidates = byMd5.get(md5);
      if (candidates?.length !== 1) continue;
      const [from, b] = candidates[0]!;
      byMd5.delete(md5);
      await this.guard(to, async () => {
        const fromDir = parentOf(from);
        const toDir = parentOf(to);
        const parent = fromDir === toDir ? undefined : await this.remoteFolder(toDir);
        await this.client.move(b.id, {
          name: posix.basename(to) === posix.basename(from) ? undefined : posix.basename(to),
          addParent: parent,
          removeParent: parent ? this.state.folders.get(fromDir) : undefined,
        });
        this.state.files.delete(from);
        this.state.files.set(to, { id: b.id, md5, size: stat.size, mtimeMs: stat.mtimeMs });
        touched?.delete(from);
        touched?.delete(to);
        this.result.moved++;
        this.log(`moved in Google Drive, as here: ${from} -> ${to}`);
      });
    }
  }

  /** Make one path agree on both sides. */
  private async settle(path: string, remote: Remote, mine: local.LocalFile | null): Promise<void> {
    // Kept here only (Drive's version of a read-only file): never uploaded while it is that file, as
    // it was written. Gone, changed, replaced by another file of that name, or a file of that name in
    // Drive: an ordinary file again.
    const kept = this.state.localOnly.get(path);
    if (kept !== undefined) {
      if (mine && !remote && (await local.hashFile(this.o.root, path)) === kept) return;
      this.state.localOnly.delete(path);
    }
    if (!this.state.files.has(path) && !remote && !mine) return;
    await this.guard(path, async () => {
      const b = this.state.files.get(path);
      const limit = local.sizeLimit(path, this.o.maxBytes);
      if ((remote && Number(remote.size ?? 0) > limit) || (mine && mine.size > limit)) {
        this.skipped.tooLarge.add(path);
        return;
      }
      if (!mine && !remote) {
        this.state.files.delete(path);
      } else if (mine && !remote) {
        if (b && !(await this.changedHere(path, mine, b))) {
          this.plan.local.push({ path, id: b.id, md5: b.md5 });
        } else {
          if (b) this.log(`kept: ${path} changed here after it was deleted in Google Drive`);
          await this.upload(path, mine, null);
        }
      } else if (!mine && remote) {
        if (b && remote.md5Checksum === b.md5 && readOnly(remote)) {
          this.noteReadOnly(path, 'deleted here, but Google Drive won’t let it go: brought back');
          await this.download(path, remote, null);
        } else if (b && remote.md5Checksum === b.md5) {
          this.plan.remote.push({ path, id: remote.id, md5: b.md5 });
        } else {
          if (b) this.log(`brought back: ${path} changed in Google Drive after it was deleted here`);
          await this.download(path, remote, null);
        }
      } else if (mine && remote) {
        if (b && b.id === remote.id && b.size === mine.size && b.mtimeMs === mine.mtimeMs && b.md5 === remote.md5Checksum) return;
        const md5 = await local.hashFile(this.o.root, path);
        if (md5 === remote.md5Checksum) {
          this.state.files.set(path, { id: remote.id, md5, size: mine.size, mtimeMs: mine.mtimeMs });
          return;
        }
        const changedHere = !b || md5 !== b.md5;
        const changedThere = !b || remote.md5Checksum !== b.md5;
        if (changedHere && readOnly(remote)) {
          this.noteReadOnly(path, 'changed here; the change stays here');
          if (changedThere) await this.readOnlyConflict(path, remote, mine, md5);
        } else if (changedHere && !changedThere) await this.upload(path, mine, remote.id);
        else if (!changedHere && changedThere) await this.download(path, remote, mine);
        else await this.conflict(path, remote, mine);
      }
    });
  }

  /** Whether a local file differs from what was agreed (read only if its size or time moved). */
  private async changedHere(path: string, mine: local.LocalFile, b: Baseline): Promise<boolean> {
    if (mine.size === b.size && mine.mtimeMs === b.mtimeMs) return false;
    return (await local.hashFile(this.o.root, path)) !== b.md5;
  }

  private async upload(path: string, mine: local.LocalFile, id: string | null): Promise<string> {
    const bytes = local.readLocal(this.o.root, path);
    if (bytes.length > local.sizeLimit(path, this.o.maxBytes)) {
      this.skipped.tooLarge.add(path);
      return '';
    }
    const target = id ? { id } : { name: posix.basename(path), parentId: await this.remoteFolder(parentOf(path)) };
    const file = await this.client.put(bytes, mimeOf(path), target);
    // The size and time from before the read: if the file changed while it was read, the next sync sees it.
    this.state.files.set(path, { id: file.id, md5: local.md5Of(bytes), size: mine.size, mtimeMs: mine.mtimeMs });
    this.result.uploaded++;
    return file.id;
  }

  private async download(path: string, remote: DriveFile, mine: local.LocalFile | null): Promise<void> {
    const bytes = await this.client.download(remote, local.sizeLimit(path, this.o.maxBytes));
    // Changed here while it downloaded (someone typing): leave it for the next sync to compare.
    const now = local.localStat(this.o.root, path);
    if ((now === null) !== (mine === null) || (now && mine && (now.size !== mine.size || now.mtimeMs !== mine.mtimeMs))) {
      this.lookAgain = true;
      return;
    }
    const stat = local.writeLocal(this.o.root, path, bytes);
    this.state.files.set(path, { id: remote.id, md5: local.md5Of(bytes), size: stat.size, mtimeMs: stat.mtimeMs });
    this.result.downloaded++;
    this.result.changedLocal.push(path);
  }

  /**
   * Changed on both sides: as in the original app, Google Drive's version keeps the name, and this
   * computer's is saved beside it (and goes to Drive). Obsidian's settings (`.obsidian/*.json`)
   * the same, but their copy stays here: only settings files with their own names sync.
   */
  private async conflict(path: string, remote: DriveFile, mine: local.LocalFile): Promise<void> {
    const theirs = await this.client.download(remote, local.sizeLimit(path, this.o.maxBytes));
    const here = existsIn((p) => local.fileAt(this.o.root, p));
    const copy = await conflictPathFree(path, this.now(), async (p) => {
      if (here(p) || this.state.files.has(p)) return true;
      const folder = this.state.folders.get(parentOf(p));
      return folder ? this.client.hasChild(folder, posix.basename(p)) : false;
    });
    // From here to the note being replaced nothing is awaited: an app save (synchronous) lands
    // either before, and is in the copy, or after, on top of Drive's version. Changed meanwhile by
    // another program (someone typing in it): the next sync compares again.
    const now = local.localStat(this.o.root, path);
    if (!now || now.size !== mine.size || now.mtimeMs !== mine.mtimeMs) {
      this.lookAgain = true;
      return;
    }
    const ours = local.readLocal(this.o.root, path);
    const copied = local.writeLocal(this.o.root, copy, ours);
    const written = local.writeLocal(this.o.root, path, theirs);
    this.state.files.set(path, { id: remote.id, md5: local.md5Of(theirs), size: written.size, mtimeMs: written.mtimeMs });
    this.result.downloaded++;
    this.result.changedLocal.push(path, copy);
    const record: ConflictRecord = { path, copy, at: this.now().toISOString(), kept: 'drive' };
    this.state.addConflict(record);
    this.result.conflicts.push(record);
    this.log(`changed on both sides: ${path}. Google Drive's version kept the name; this computer's is saved as ${copy}`);
    if (!local.isObsidianPath(path)) await this.upload(copy, copied, null);
  }

  /**
   * Changed on both sides, and read-only in Drive: Drive's version is saved beside this one, here
   * only (it can't go back to Drive under its own name), and this one stays as it is.
   */
  private async readOnlyConflict(path: string, remote: DriveFile, mine: local.LocalFile, md5: string): Promise<void> {
    const bytes = await this.client.download(remote, local.sizeLimit(path, this.o.maxBytes));
    const here = existsIn((p) => local.fileAt(this.o.root, p));
    const copy = await conflictPathFree(path, this.now(), async (p) => here(p) || this.state.files.has(p), 'drive');
    local.writeLocal(this.o.root, copy, bytes);
    this.state.localOnly.set(copy, local.md5Of(bytes));
    this.result.changedLocal.push(copy);
    // Agreed: Drive's version as it is now, this computer's as it is now. Only new changes count next time.
    this.state.files.set(path, { id: remote.id, md5: remote.md5Checksum ?? md5, size: mine.size, mtimeMs: mine.mtimeMs });
    const record: ConflictRecord = { path, copy, at: this.now().toISOString(), kept: 'here' };
    this.state.addConflict(record);
    this.result.conflicts.push(record);
    this.log(`changed on both sides, and read-only in Google Drive: ${path}. Your version stays here; Drive's is saved beside it as ${copy}`);
  }

  private noteReadOnly(path: string, what: string): void {
    if (!this.skipped.readOnly.has(path)) this.log(`read-only in Google Drive: ${path} (${what})`);
    this.skipped.readOnly.add(path);
  }

  /** The Drive id of a notebook folder, making it (and those above it) when needed. */
  private async remoteFolder(path: string): Promise<string> {
    const known = this.state.folders.get(path);
    if (known) return known;
    const parent = await this.remoteFolder(parentOf(path));
    const made = await this.client.createFolder(posix.basename(path), parent);
    this.state.folders.set(path, made.id);
    return made.id;
  }

  /** Folders: new ones are made on the other side; a deleted one is deleted there once empty. */
  private async settleFolders(remote: Map<string, string>, here: Set<string>, before: Map<string, string>): Promise<void> {
    for (const [path, id] of [...remote].sort().reverse()) {
      if (!path || here.has(path)) continue;
      if (!before.has(path)) {
        await this.guard(path, async () => local.makeFolder(this.o.root, path));
        continue;
      }
      // Deleted here. Trashed in Drive only when nothing is left in it there.
      await this.guard(path, async () => {
        for await (const _ of this.client.children(id)) return;
        await this.client.trash(id);
        this.state.folders.delete(path);
      });
    }
    for (const path of [...here].sort().reverse()) {
      if (remote.has(path) || this.state.folders.has(path)) continue; // there, or made again for its files
      if (before.has(path)) {
        // Deleted in Drive, and nothing in it here needed it again: removed here when empty.
        local.removeEmptyFolder(this.o.root, path);
      } else {
        await this.guard(path, async () => void (await this.remoteFolder(path)));
      }
    }
  }

  /**
   * The person's answer about held deletes. Allow: exactly the files they were shown, as they were
   * then, may go in the next sync (and within ten minutes). Keep: forgetting what was agreed makes
   * each file new to the sync, so it is copied back to the side it went from.
   */
  decide(direction: Direction, allow: boolean): void {
    const items = this.state.pending[direction] ?? [];
    if (allow) this.state.approved[direction] = { at: Date.now(), items };
    else for (const item of items) this.state.files.delete(item.path);
    delete this.state.pending[direction];
    this.state.lastFull = 0;
    this.state.save();
  }

  /**
   * The deletes this sync found, done now unless there are many. Many deletes at once (a folder
   * trashed in Drive, a notebook folder emptied by mistake) wait until the person says, in the
   * Google Drive panel, to go ahead or to keep the files. An "Allow" covers only the files they
   * were shown, unchanged since; anything else is counted afresh. Notes removed here go to the
   * local trash.
   */
  private async applyDeletes(): Promise<void> {
    const synced = Math.max(this.state.files.size, 1);
    const tooMany = (n: number) => n > this.o.maxDeletes || (n >= 5 && n > synced * 0.1);
    for (const direction of ['local', 'remote'] as const) {
      const plan = this.plan[direction];
      const approval = this.state.approved[direction];
      const fresh = approval && Date.now() - approval.at < APPROVAL_MS;
      const allowed = new Map(fresh ? approval.items.map((i) => [i.path, i]) : []);
      const covered = plan.filter((i) => {
        const a = allowed.get(i.path);
        return a !== undefined && a.id === i.id && a.md5 === i.md5;
      });
      const rest = plan.filter((i) => !covered.includes(i));
      let go = covered;
      if (rest.length && tooMany(rest.length)) {
        this.state.pending[direction] = rest;
        this.state.lastFull = 0; // looked at afresh, in full, next time
        this.log(`waiting: ${rest.length} files would be ${direction === 'local' ? 'removed here, as in Google Drive' : 'moved to the Google Drive trash, as deleted here'}. Allow it or keep them in the Google Drive panel.`);
      } else {
        delete this.state.pending[direction];
        go = plan;
      }
      if (direction === 'local') {
        const stamp = stampOf(this.now());
        for (const { path, md5 } of go) {
          await this.guard(path, async () => {
            // Looked at again: a long sync may have taken minutes since it was found unchanged, and
            // an edit made here meanwhile wins over the delete, as it does when seen at the start.
            const mine = local.localStat(this.o.root, path);
            if (!mine) {
              this.state.files.delete(path);
              return;
            }
            if ((await local.hashFile(this.o.root, path)) !== md5) {
              this.log(`kept: ${path} changed here after it was deleted in Google Drive`);
              await this.upload(path, mine, null);
              return;
            }
            this.o.trash.put(this.o.root, path, stamp);
            this.state.files.delete(path);
            this.result.deletedLocal++;
            this.result.changedLocal.push(path);
            this.log(`removed here, as in Google Drive (in the local trash for 30 days): ${path}`);
          });
        }
      } else {
        for (const { path, id } of go) {
          await this.guard(path, async () => {
            await this.client.trash(id);
            this.state.files.delete(path);
            this.result.trashedRemote++;
            this.log(`moved to the Google Drive trash, as deleted here: ${path}`);
          });
        }
      }
    }
  }

  /**
   * One path's trouble stays with that path: a name the notebook can't hold, or Drive refusing one
   * file, is noted and the sync goes on. Anything else (no network, the sign-in refused) stops it.
   */
  private async guard(path: string, fn: () => Promise<void>): Promise<void> {
    // Looked at again: listed again only if it is still a problem.
    for (const list of [this.skipped.badNames, this.skipped.clashes, this.skipped.failed, this.skipped.tooLarge, this.skipped.readOnly]) list.delete(path);
    try {
      await fn();
    } catch (err) {
      if (err instanceof NotebookError) {
        if (local.fileOnTheWay(this.o.root, path)) {
          this.skipped.clashes.add(path);
          this.log(`skipped ${path}: a file here has the name of a folder in its path`);
        } else this.skipped.badNames.add(path);
        return;
      }
      // A file where a folder should be, or the other way round (`Notes` and `Notes/a.md`).
      const code = (err as NodeJS.ErrnoException).code;
      if (code && CLASH.has(code)) {
        this.skipped.clashes.add(path);
        this.log(`skipped ${path}: a file and a folder have the same name (${code})`);
        return;
      }
      if (err instanceof DriveApiError && err.status === 413) {
        this.skipped.tooLarge.add(path);
        return;
      }
      // Drive's capabilities may be out of date: a refusal to write is read-only too.
      if (err instanceof DriveApiError && err.googleStatus === 403 && err.reason === 'insufficientFilePermissions') {
        this.noteReadOnly(path, 'Google Drive refused the change');
        return;
      }
      if (err instanceof DriveApiError && (err.googleStatus === 403 || err.googleStatus === 404 || err.googleStatus === 400)) {
        this.skipped.failed.add(path);
        this.log(`skipped ${path}: ${err.message}`);
        return;
      }
      throw err;
    }
  }
}
