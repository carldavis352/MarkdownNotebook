import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { writeFileAtomic } from '../notes/atomicWrite.js';

/**
 * What the last sync agreed on, kept in the app's state folder (never in the notebook): for each
 * file, its Drive id and the MD5 of the bytes both sides had then, with the local file's size and
 * modification time. A side has changed when its bytes differ from that MD5 (Drive tells its MD5;
 * a local file is hashed only when its size or time moved). Also the Drive folder ids, and the
 * page token for Drive's list of changes.
 */

export interface Baseline {
  id: string;
  md5: string;
  size: number;
  mtimeMs: number;
}

export interface ConflictRecord {
  /** The note that changed on both sides (the local version kept this name). */
  path: string;
  /** Where the Drive version was saved. */
  copy: string;
  at: string;
}

/** Which way deletes go: `local` removes files here (as in Drive), `remote` trashes them in Drive. */
export type Direction = 'local' | 'remote';

interface Stored {
  version: 1;
  /** The notebook this belongs to: another notebook starts afresh. */
  notesRoot: string;
  folderName: string;
  folderId: string | null;
  pageToken: string | null;
  folders: Record<string, string>;
  files: Record<string, Baseline>;
  conflicts: ConflictRecord[];
  lastSync: string | null;
  /** When both sides were last listed in full (ms since 1970). */
  lastFull: number;
  /** Deletes held back because there were too many, waiting for the person. */
  pending: Partial<Record<Direction, string[]>>;
  /** The person allowed the held deletes: the next sync does them. */
  allowed: Partial<Record<Direction, boolean>>;
}

/** How many conflicts the panel lists. */
const KEEP_CONFLICTS = 50;

export class SyncState {
  folderId: string | null = null;
  pageToken: string | null = null;
  /** Folder path (`''` is the notebook folder itself) to Drive id. */
  readonly folders = new Map<string, string>();
  readonly files = new Map<string, Baseline>();
  conflicts: ConflictRecord[] = [];
  lastSync: string | null = null;
  lastFull = 0;
  pending: Partial<Record<Direction, string[]>> = {};
  allowed: Partial<Record<Direction, boolean>> = {};

  constructor(
    readonly path: string,
    private readonly notesRoot: string,
    private readonly folderName: string,
  ) {
    let raw: Partial<Stored>;
    try {
      raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<Stored>;
    } catch {
      return; // none yet, or unreadable: the first sync compares both sides afresh, losing nothing
    }
    if (raw.version !== 1 || raw.notesRoot !== notesRoot || raw.folderName !== folderName) return;
    this.folderId = typeof raw.folderId === 'string' ? raw.folderId : null;
    this.pageToken = typeof raw.pageToken === 'string' ? raw.pageToken : null;
    for (const [k, v] of Object.entries(raw.folders ?? {})) if (typeof v === 'string') this.folders.set(k, v);
    for (const [k, v] of Object.entries(raw.files ?? {})) {
      if (v && typeof v.id === 'string' && typeof v.md5 === 'string') this.files.set(k, { id: v.id, md5: v.md5, size: Number(v.size) || 0, mtimeMs: Number(v.mtimeMs) || 0 });
    }
    this.conflicts = Array.isArray(raw.conflicts) ? raw.conflicts.slice(-KEEP_CONFLICTS) : [];
    this.lastSync = typeof raw.lastSync === 'string' ? raw.lastSync : null;
    this.lastFull = Number(raw.lastFull) || 0;
    for (const d of ['local', 'remote'] as const) {
      const list = raw.pending?.[d];
      if (Array.isArray(list)) this.pending[d] = list.filter((p): p is string => typeof p === 'string');
      if (raw.allowed?.[d] === true) this.allowed[d] = true;
    }
  }

  /** Forget everything about Drive (its folder went): the next sync starts afresh. */
  reset(): void {
    this.folderId = null;
    this.pageToken = null;
    this.lastFull = 0;
    this.pending = {};
    this.allowed = {};
    this.folders.clear();
    this.files.clear();
  }

  addConflict(record: ConflictRecord): void {
    this.conflicts = [...this.conflicts, record].slice(-KEEP_CONFLICTS);
  }

  save(): void {
    const stored: Stored = {
      version: 1,
      notesRoot: this.notesRoot,
      folderName: this.folderName,
      folderId: this.folderId,
      pageToken: this.pageToken,
      folders: Object.fromEntries(this.folders),
      files: Object.fromEntries(this.files),
      conflicts: this.conflicts,
      lastSync: this.lastSync,
      lastFull: this.lastFull,
      pending: this.pending,
      allowed: this.allowed,
    };
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    writeFileAtomic(this.path, JSON.stringify(stored), { mode: 0o600 });
  }
}
