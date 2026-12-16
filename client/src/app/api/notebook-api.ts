/** The notebook API's shapes and calls (see server/src/routes/notebook.ts), for this page's notebook. No Angular here. */
import { CLIENT_ID } from '../live/client-id';
import { API } from './notebooks';

export interface TreeNote {
  type: 'note';
  path: string;
  name: string;
  modifiedMs: number;
  createdMs: number;
  /** The note's `title` property, shown in the tree instead of the file name. */
  title?: string;
  /** `starred: true` in its properties: a ★ in the tree. */
  starred?: boolean;
  /** The note's `theme` property, shown in Insights' recently edited list. */
  theme?: string;
}

export interface TreeFolder {
  type: 'folder';
  path: string;
  name: string;
  children: TreeNode[];
  otherFiles: number;
}

export type TreeNode = TreeFolder | TreeNote;

/** One block's box on a note's freeform board, keyed by the block's place ("0" is the first). */
export interface BlockBox {
  x: number;
  y: number;
  w: number;
  h: number;
  fontSize: number;
}

export interface NoteLayout {
  view: 'column' | 'freeform';
  blocks: Record<string, BlockBox>;
}

export interface Note {
  path: string;
  content: string;
  hash: string;
  modifiedMs: number;
}

export interface SearchHit {
  path: string;
  name: string;
  title: string | null;
  tags: string[];
  snippet: string;
  match: 'name' | 'title' | 'tag' | 'text';
  modifiedMs: number;
}

export interface SearchResult {
  hits: SearchHit[];
  total: number;
}

/** A note that links to another, with the line of its first such link. */
export interface Backlink {
  path: string;
  count: number;
  snippet: string;
}

/** What the daily notes add up to (server/src/notes/journal-stats.ts). */
export interface JournalStats {
  today: string;
  totalDays: number;
  streak: { current: number; longest: number };
  thisDayLastYear: { date: string; exists: boolean; path: string };
}

export interface Settings {
  dailyFolder: string;
  templatesFolder: string;
  /** A stable id for the notebook (not its location), for keys in the browser. */
  notebookId?: string;
  attachmentsDir: string;
  maxUploadMB: number;
}

/** A file in the notebook that is not a note. */
export interface NotebookFile {
  path: string;
  size: number;
  kind: 'image' | 'audio' | 'video' | 'pdf' | 'text' | 'other';
  /** When it last changed and when it was made (ms). */
  modifiedMs?: number;
  createdMs?: number;
}

export interface Template {
  name: string;
  path: string;
}

/** A computer that syncs this notebook with peer sync (see server/src/routes/sync.ts). */
export interface SyncDevice {
  device: string;
  lastSeen: string;
  lastChange: string | null;
  address: string | null;
}

/** A notebook here that is a copy of one on another server: how its sync is doing. */
export interface ReplicaStatus {
  state: 'starting' | 'idle' | 'syncing' | 'offline' | 'error';
  remote: string;
  device: string;
  lastSync: string | null;
  lastContact: string | null;
  lastError: string | null;
  conflicts: string[];
  skipped: { path: string; reason: string }[];
  waiting: { direction: 'local' | 'remote'; count: number; paths: string[] }[];
}

/** Peer sync, for this notebook: the devices that sync with it, and, for a copy, its own sync. */
export interface SyncStatus {
  notebook: string;
  hub: { epoch: string; generation: number; devices: SyncDevice[] };
  remote?: { url: string; notebook: string } | null;
  replica?: ReplicaStatus | null;
}

/** What one computer keeps that the server only lists (CAD drawings, archives…): never stored there. */
export interface DeviceListing {
  device: string;
  /** The folder on that computer, for "copy path". */
  root: string;
  updated: string;
  files: { path: string; size: number; mtimeMs: number }[];
}

/** A conflict copy beside the note it was set aside from. */
export interface SyncConflict {
  copy: string;
  original: string;
  originalExists: boolean;
  size: number;
  mtimeMs: number;
}

/** One stretch of a compare: lines in both, or lines that differ. */
export type CompareBlock = { same: string[] } | { original: string[]; copy: string[] };

export interface ConflictCompare {
  copy: string;
  original: string;
  originalExists: boolean;
  /** Both are text: `blocks` lines them up. */
  text: boolean;
  copySize: number;
  originalSize: number;
  /** The versions compared; resolving names them, and is refused if either changed since. */
  copyHash: string;
  originalHash: string | null;
  blocks: CompareBlock[];
}

/** Google Drive sync, as the server tells the browser about it: never a token or a secret. */
export interface DriveStatus {
  state: 'off' | 'no-client' | 'not-connected' | 'connecting' | 'connected' | 'error';
  detail: string | null;
  account: string | null;
  folderName: string;
  /** What the app can reach: only the files it makes, or the whole Drive (then a folder can be chosen). */
  scope: 'file' | 'full';
  /** This notebook's Drive folder: chosen by the person (full access), or the app's own. */
  folder: { name: string; location: string | null; chosen: boolean };
  /** The sync, once connected. */
  sync: DriveSync | null;
  /** Connected, but Google refuses the saved sign-in: Sign in again fixes it. */
  refused?: boolean;
}

/** A Drive folder in the chooser, and where it is. */
export interface DriveFolder {
  id: string;
  name: string;
  where: string;
}

export interface DriveSync {
  state: 'idle' | 'syncing' | 'error';
  lastSync: string | null;
  lastError: string | null;
  last: { full: boolean; uploaded: number; downloaded: number; deletedLocal: number; trashedRemote: number; moved: number } | null;
  /**
   * Newest first: the note, and where the other version was saved. `kept`: whose version kept the
   * name, Drive's (as in the original; this computer's is the copy) or this computer's (a file
   * read-only in Drive, and conflicts from older versions of the app).
   */
  conflicts: { path: string; copy: string; at: string; kept?: 'drive' | 'here' }[];
  /** `readOnly`: files the person may only view in Drive (they download; edits made here stay here). */
  skipped: { tooLarge: string[]; badNames: string[]; duplicates: string[]; native: number; failed: string[]; clashes: string[]; readOnly?: string[] };
  /** Deletes held back for the person: how many, and which. */
  waiting: { direction: 'local' | 'remote'; count: number; paths: string[] }[];
  /** Files the sync removed here (in its local trash), newest first. */
  removed: { id: string; path: string; removedAt: string }[];
}

export type HistoryState = 'off' | 'starting' | 'ready' | 'unavailable' | 'error';

export interface HistoryStatus {
  state: HistoryState;
  message: string | null;
  lastCommit: string | null;
  lastBackup: string | null;
  backupError: string | null;
  /** What the history leaves out and why, or null. */
  warning: string | null;
  /** Whether this computer keeps the history (turned on or off in the app, else the settings). */
  enabled?: boolean;
  /** Whether that can be changed from the app here. */
  switchable?: boolean;
  /** The history another computer shares through the notebook, read when this one keeps none. */
  shared?: { available: boolean; fetched: string | null; problem: string | null; reading?: boolean } | null;
  /**
   * An older install's history in the notebook: `found` a `.git` folder, `elsewhere` a `.git` file
   * (kept outside the notebook), `imported` its versions are in this history already.
   */
  older?: { found: boolean; elsewhere: boolean; imported: boolean } | null;
}

/** One saved version of a note (see server/src/history/versions.ts). */
export interface Version {
  id: string;
  date: string;
  /** The note's path in that version. */
  path: string;
  /** A: first version, M: changed, R: renamed or moved, D: deleted. */
  status: string;
}

export interface DeletedNote {
  path: string;
  deleted: string;
  /** The last version that had it. */
  id: string;
}

/** A refusal from the server, with its code (`CONFLICT`, `EXISTS`, `NOT_FOUND`, …). */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * `Garden Journal/Spring planting.md` as a URL path, each part encoded on its own. A part that is
 * empty, `.` or `..` is refused: the browser would resolve it (even encoded) and send the request
 * to another address. The server refuses such paths too.
 */
export function encodePath(path: string): string {
  const parts = path.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) throw new Error(`"${path.slice(0, 200)}" is not a path in the notebook.`);
  return parts.map(encodeURIComponent).join('/');
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export class NotebookApi {
  constructor(
    private readonly fetcher: Fetch = (input, init) => fetch(input, init),
    /** Which notebook's API: this page's, unless a test says otherwise. */
    private readonly base = API,
  ) {}

  private async call<T>(method: string, url: string, body?: unknown, keepalive = false, signal?: AbortSignal): Promise<T> {
    let res: Response;
    try {
      const form = body instanceof FormData;
      res = await this.fetcher(url, {
        method,
        keepalive,
        signal,
        headers: {
          Accept: 'application/json',
          // So other pages can tell this page's changes from their own (see live/live-changes.ts).
          'X-Client-Id': CLIENT_ID,
          ...(body === undefined || form ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : form ? body : JSON.stringify(body),
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new ApiError('The Markdown Notebook server does not answer. Is it running?', 0, 'OFFLINE');
    }
    if (res.status === 204) return undefined as T;
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const message = typeof data['error'] === 'string' ? data['error'] : `The server answered ${res.status}.`;
      throw new ApiError(message, res.status, typeof data['code'] === 'string' ? data['code'] : 'ERROR', data);
    }
    return data as T;
  }

  tree(): Promise<TreeFolder> {
    return this.call('GET', `${this.base}/tree`);
  }

  /** Where a note's blocks sit on its freeform board (see blocks/layout.ts). */
  layout(path: string): Promise<NoteLayout> {
    return this.call('GET', `${this.base}/layout/${encodePath(path)}`);
  }

  /** Save that; the answer is what was kept (boxes only for blocks the note has). */
  saveLayout(path: string, layout: NoteLayout, keepalive = false): Promise<NoteLayout> {
    return this.call('PUT', `${this.base}/layout/${encodePath(path)}`, layout, keepalive);
  }

  read(path: string): Promise<Note> {
    return this.call('GET', `${this.base}/notes/${encodePath(path)}`);
  }

  /**
   * A new note at `path`, or with a free name ("Untitled") in `folder`. It may start from a
   * template (by name), and `makeFolders` makes any folders in its path that aren't there yet.
   */
  create(target: ({ path: string; content?: string } | { folder: string }) & { template?: string; makeFolders?: boolean }): Promise<Note> {
    return this.call('POST', `${this.base}/notes`, target);
  }

  /** `keepalive` lets the save finish while the page is closing. */
  save(path: string, content: string, baseHash: string, keepalive = false): Promise<Note> {
    return this.call('PUT', `${this.base}/notes/${encodePath(path)}`, { content, baseHash }, keepalive);
  }

  /**
   * Save one block (Blocks view): refused only if that block is no longer `base`. The answer is the
   * whole note as saved, with any change made elsewhere to its other blocks.
   */
  saveBlock(path: string, index: number, content: string, base: string, keepalive = false): Promise<Note> {
    return this.call('PUT', `${this.base}/blocks/${encodePath(path)}`, { index, content, base }, keepalive);
  }

  deleteNote(path: string): Promise<void> {
    return this.call('DELETE', `${this.base}/notes/${encodePath(path)}`);
  }

  /** With `updateLinks`, links to the note are changed to match; `updatedLinks` lists the notes changed. */
  moveNote(from: string, to: string, updateLinks = false): Promise<Note & { updatedLinks?: string[] }> {
    return this.call('POST', `${this.base}/notes/move`, { from, to, updateLinks });
  }

  /** Make a note or folder private: the server moves it into `private/` (it picks the place). */
  makePrivate(path: string, kind: 'note' | 'folder', updateLinks = false): Promise<{ from: string; to: string; updatedLinks?: string[] }> {
    return this.call('POST', `${this.base}/private`, { path, kind, updateLinks });
  }

  createFolder(path: string): Promise<{ path: string }> {
    return this.call('POST', `${this.base}/folders`, { path });
  }

  moveFolder(from: string, to: string, updateLinks = false): Promise<{ path: string; updatedLinks?: string[] }> {
    return this.call('POST', `${this.base}/folders/move`, { from, to, updateLinks });
  }

  /** The notes whose links a rename or move would change (asked before making it). */
  linkChanges(from: string, to: string, folder = false): Promise<{ path: string; links: number }[]> {
    return this.call('GET', `${this.base}/link-changes?${new URLSearchParams({ from, to, ...(folder ? { folder: '1' } : {}) }).toString()}`);
  }

  /** Where a note, folder or file is on the server's disk (for Copy path). */
  fullPath(path: string, kind: 'note' | 'folder' | 'file'): Promise<{ path: string }> {
    return this.call('GET', `${this.base}/full-path?${new URLSearchParams({ path, kind }).toString()}`);
  }

  /** The notes that link to a note. */
  backlinks(path: string): Promise<Backlink[]> {
    return this.call('GET', `${this.base}/backlinks?${new URLSearchParams({ path }).toString()}`);
  }

  /** Notes matching `q` (words, "phrases", tag:name), best first. A newer search aborts an older one. */
  search(q: string, limit: number, signal?: AbortSignal): Promise<SearchResult> {
    return this.call('GET', `${this.base}/search?${new URLSearchParams({ q, limit: String(limit) }).toString()}`, undefined, false, signal);
  }

  tags(): Promise<{ tag: string; count: number }[]> {
    return this.call('GET', `${this.base}/tags`);
  }

  settings(): Promise<Settings> {
    return this.call('GET', `${this.base}/settings`);
  }

  templates(): Promise<Template[]> {
    return this.call('GET', `${this.base}/templates`);
  }

  /** A template's text, its placeholders filled in for `note`, to apply to that note. */
  fillTemplate(name: string, note: string): Promise<{ content: string }> {
    return this.call('GET', `${this.base}/templates/fill?${new URLSearchParams({ name, note }).toString()}`);
  }

  /** The daily note for a day (`YYYY-MM-DD`), made if it isn't there yet. */
  daily(date: string): Promise<{ note: Note; created: boolean }> {
    return this.call('POST', `${this.base}/daily`, { date });
  }

  /** The daily notes' streak and this day last year, for `today` (`YYYY-MM-DD`, the browser's day). */
  dailyStats(today: string): Promise<JournalStats> {
    return this.call('GET', `${this.base}/daily/stats?today=${encodeURIComponent(today)}`);
  }

  /** Every file in the notebook that is not a note. */
  files(): Promise<NotebookFile[]> {
    return this.call('GET', `${this.base}/files`);
  }

  /** Put a file in the attachments folder, under `name` or a free name like it. */
  upload(file: Blob, name: string): Promise<NotebookFile> {
    const form = new FormData();
    form.append('file', file, name);
    return this.call('POST', `${this.base}/attachments`, form);
  }

  unusedAttachments(): Promise<{ files: NotebookFile[]; scanned: number }> {
    return this.call('GET', `${this.base}/attachments/unused`);
  }

  /** Delete attachments, those of them that are still unused. */
  deleteAttachments(paths: string[]): Promise<{ deleted: string[]; kept: string[] }> {
    return this.call('POST', `${this.base}/attachments/delete`, { paths });
  }

  deleteFolder(path: string): Promise<{ path: string; notes: number; files: number }> {
    return this.call('DELETE', `${this.base}/folders/${encodePath(path)}`);
  }

  /**
   * Google Drive: this notebook's sync, over the app's one connection (connecting or disconnecting
   * here does it for every notebook).
   */
  driveStatus(): Promise<DriveStatus> {
    return this.call('GET', `${this.base}/drive`);
  }

  /** Begin connecting: the address of Google's consent page. */
  /** `again`: sign in again while connected, when Google refuses the saved sign-in. */
  driveConnect(again = false): Promise<{ authUrl: string }> {
    return this.call('POST', `${this.base}/drive/connect`, again ? { again: true } : {});
  }

  syncStatus(): Promise<SyncStatus> {
    return this.call('GET', `${this.base}/sync/status`);
  }

  replicaDeletes(direction: 'local' | 'remote', allow: boolean): Promise<unknown> {
    return this.call('POST', `${this.base}/sync/replica/deletes`, { direction, allow });
  }

  syncListing(): Promise<DeviceListing[]> {
    return this.call('GET', `${this.base}/sync/listing`);
  }

  syncConflicts(): Promise<SyncConflict[]> {
    return this.call('GET', `${this.base}/sync/conflicts`);
  }

  syncCompare(copy: string): Promise<ConflictCompare> {
    return this.call('GET', `${this.base}/sync/conflicts/compare?copy=${encodeURIComponent(copy)}`);
  }

  /** Keep the note ("original") or its conflict copy; the other goes (it stays in version history). */
  syncResolve(cmp: Pick<ConflictCompare, 'copy' | 'copyHash' | 'originalHash'>, keep: 'original' | 'copy'): Promise<{ original: string; kept: string }> {
    return this.call('POST', `${this.base}/sync/conflicts/resolve`, { copy: cmp.copy, keep, copyHash: cmp.copyHash, originalHash: cmp.originalHash });
  }

  /** Finish connecting with the address Google sent the browser to. */
  driveFinish(url: string): Promise<DriveStatus> {
    return this.call('POST', `${this.base}/drive/finish`, { url });
  }

  driveCancel(): Promise<DriveStatus> {
    return this.call('POST', `${this.base}/drive/cancel`, {});
  }

  driveDisconnect(): Promise<DriveStatus> {
    return this.call('POST', `${this.base}/drive/disconnect`, {});
  }

  /** Allow the deletes the sync held back, or keep the files. */
  driveDeletes(direction: 'local' | 'remote', allow: boolean): Promise<DriveStatus> {
    return this.call('POST', `${this.base}/drive/deletes`, { direction, allow });
  }

  /** Put a file the sync removed back in the notebook. */
  driveRestore(id: string): Promise<DriveStatus & { restored: string }> {
    return this.call('POST', `${this.base}/drive/restore`, { id });
  }

  /** Choose what the app may reach in the Drive; changing it while connected disconnects. */
  driveScope(scope: 'file' | 'full'): Promise<DriveStatus> {
    return this.call('POST', `${this.base}/drive/scope`, { scope });
  }

  /** Folders to choose from: in a folder, or the top of My Drive and Shared with me; or by name. */
  driveFolders(where: { parent?: string; q?: string } = {}): Promise<{ folders: DriveFolder[] }> {
    const params = new URLSearchParams();
    if (where.q !== undefined) params.set('q', where.q);
    else if (where.parent) params.set('parent', where.parent);
    const query = params.toString();
    return this.call('GET', `${this.base}/drive/folders${query ? `?${query}` : ''}`);
  }

  /** Sync this notebook with a folder already in the Drive (full access). */
  driveChooseFolder(id: string): Promise<DriveStatus> {
    return this.call('POST', `${this.base}/drive/folder`, { id });
  }

  /** Sync now; answers when it is done. */
  driveSync(): Promise<DriveStatus> {
    return this.call('POST', `${this.base}/drive/sync`, {});
  }

  historyStatus(): Promise<HistoryStatus> {
    return this.call('GET', `${this.base}/history`);
  }

  /** Turn version history on or off on this computer. Off keeps the history saved so far. */
  setHistoryEnabled(enabled: boolean): Promise<HistoryStatus> {
    return this.call('PUT', `${this.base}/history`, { enabled });
  }

  versions(path: string): Promise<{ versions: Version[] }> {
    return this.call('GET', `${this.base}/history/notes/${encodePath(path)}`);
  }

  version(id: string, path: string): Promise<{ content: string }> {
    return this.call('GET', `${this.base}/history/version?${new URLSearchParams({ id, path }).toString()}`);
  }

  /** What changed in a version, against the version before it (or nothing, for the first). */
  diff(version: { id: string; path: string }, before: { id: string; path: string } | null): Promise<{ diff: string; cut: boolean }> {
    const q = new URLSearchParams({ id: version.id, path: version.path, ...(before ? { beforeId: before.id, beforePath: before.path } : {}) });
    return this.call('GET', `${this.base}/history/diff?${q.toString()}`);
  }

  /** Deleted notes, a page at a time: `before` is the previous page's `next`. */
  deletedNotes(before?: string): Promise<{ notes: DeletedNote[]; next: string | null }> {
    return this.call('GET', `${this.base}/history/deleted${before ? `?${new URLSearchParams({ before }).toString()}` : ''}`);
  }

  /** Save a version of the whole notebook now. */
  saveVersion(): Promise<{ saved: boolean }> {
    return this.call('POST', `${this.base}/history/save`, {});
  }

  /** Bring in the versions of an older install's history (the notebook's .git folder): how many. */
  importOlderHistory(): Promise<{ versions: number }> {
    return this.call('POST', `${this.base}/history/older`, {});
  }
}
