import { randomBytes } from 'node:crypto';
import { DriveProblem, GOOGLE, type FetchLike, type GoogleEndpoints } from './google.js';

/**
 * The few Drive API v3 calls the sync needs, over plain `fetch` (no Google library: it would be
 * hundreds of megabytes for a dozen endpoints).
 *
 * Every call is retried when Drive says to slow down or fails for a moment: 429, any 5xx, a 403
 * whose reason is a rate limit, or a network error. The wait doubles each time, with "full jitter"
 * (a random wait up to the limit), so many requests refused at once don't all come back together;
 * a `Retry-After` from Google is honoured. A 401 renews the access token once and tries again.
 */

export const FOLDER = 'application/vnd.google-apps.folder';

/** Google Docs, Sheets, shortcuts and the like: not files with bytes, so never synced. */
export const isGoogleNative = (mimeType: string): boolean => mimeType.startsWith('application/vnd.google-apps.') && mimeType !== FOLDER;

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  /** Absent for folders and Google-native files. */
  md5Checksum?: string;
  /** Bytes, as a string (Drive's way). */
  size?: string;
  parents?: string[];
  trashed?: boolean;
  /** Asked for only by the folder chooser. */
  shortcutDetails?: { targetId?: string; targetMimeType?: string };
  /** `canEdit: false`: the person may only view the file (shared with them so). Absent: may edit. */
  capabilities?: { canEdit?: boolean; canAddChildren?: boolean };
}

/** A shortcut in Drive: the chooser follows one to the folder it points at. */
export const SHORTCUT = 'application/vnd.google-apps.shortcut';

export interface Change {
  fileId: string;
  removed: boolean;
  file?: DriveFile;
}

export interface ChangePage {
  changes: Change[];
  nextPageToken?: string;
  newStartPageToken?: string;
}

export interface Tokens {
  get(): Promise<string>;
  invalidate(): void;
}

export interface ClientOptions {
  fetcher?: FetchLike;
  endpoints?: GoogleEndpoints;
  /** How many tries in all for one request. */
  attempts?: number;
  /** The first wait, doubled each time. */
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Waiting, replaceable in tests. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

const BASE_FIELDS = 'id,name,mimeType,md5Checksum,size,parents,trashed';
const FIELDS = `${BASE_FIELDS},capabilities(canEdit)`;
/** Up to this size a file goes in one request; larger ones use a resumable upload. */
export const MULTIPART_LIMIT = 5 * 1024 * 1024;
const RATE_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'backendError', 'internalError']);

/** A request Drive refused, with Google's status and reason. Never holds a token. */
export class DriveApiError extends DriveProblem {}

/** Bytes as a request body, without copying them. */
const bodyOf = (bytes: Buffer): Uint8Array<ArrayBuffer> => new Uint8Array(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.length);

export const escapeQuery = (value: string): string => value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

export class DriveClient {
  private readonly fetcher: FetchLike;
  private readonly api: string;
  private readonly upload: string;
  private readonly attempts: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  /** Requests made, for the status and the tests. */
  requests = 0;
  /** When it is aborted (Drive disconnected), the next request throws instead of going out. */
  signal: AbortSignal | undefined;

  constructor(
    private readonly tokens: Tokens,
    options: ClientOptions = {},
  ) {
    this.fetcher = options.fetcher ?? ((url, init) => fetch(url, init));
    const endpoints = options.endpoints ?? GOOGLE;
    this.api = endpoints.api;
    this.upload = endpoints.upload;
    this.attempts = options.attempts ?? 6;
    this.baseDelayMs = options.baseDelayMs ?? 500;
    this.maxDelayMs = options.maxDelayMs ?? 30_000;
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms).unref()));
    this.random = options.random ?? Math.random;
  }

  /** One request, retried as described above. */
  private async request(url: string, init: RequestInit = {}, ok: (status: number) => boolean = (s) => s >= 200 && s < 300): Promise<Response> {
    let renewed = false;
    for (let attempt = 0; ; attempt++) {
      if (this.signal?.aborted) throw new DriveApiError('The sync was stopped.', 409);
      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${await this.tokens.get()}`);
      this.requests++;
      let res: Response | null = null;
      try {
        res = await this.fetcher(url, { ...init, headers, signal: this.signal });
      } catch {
        if (this.signal?.aborted) throw new DriveApiError('The sync was stopped.', 409);
        res = null; // the network: try again
      }
      if (res && ok(res.status)) return res;
      if (res?.status === 401 && !renewed) {
        renewed = true;
        this.tokens.invalidate();
        attempt--;
        continue;
      }
      const body = res ? ((await res.json().catch(() => ({}))) as { error?: { message?: string; errors?: { reason?: string }[] } }) : {};
      const reason = body.error?.errors?.[0]?.reason;
      const status = res?.status ?? 0;
      const retry = !res || status === 429 || status >= 500 || (status === 403 && reason !== undefined && RATE_REASONS.has(reason));
      if (!retry || attempt + 1 >= this.attempts) {
        const what = res ? `HTTP ${status}${reason ? `, ${reason}` : ''}` : 'no answer';
        const message = status === 401 ? 'Google no longer accepts the app’s sign-in. Choose Sign in again in the Google Drive panel.' : `Google Drive refused a request (${what}).`;
        throw new DriveApiError(message, 502, status, reason);
      }
      const after = Number(res?.headers.get('retry-after'));
      const cap = Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** attempt);
      await this.sleep(Number.isFinite(after) && after > 0 ? Math.min(after * 1000, this.maxDelayMs) : Math.round(this.random() * cap));
    }
  }

  private async json<T>(url: string, init?: RequestInit): Promise<T> {
    return (await (await this.request(url, init)).json()) as T;
  }

  /** The app's notebook folder at the top of My Drive (one the app made: it sees no others). */
  async findFolder(name: string): Promise<DriveFile | null> {
    const q = `name = '${escapeQuery(name)}' and mimeType = '${FOLDER}' and 'root' in parents and trashed = false`;
    const res = await this.json<{ files?: DriveFile[] }>(`${this.api}/files?${new URLSearchParams({ q, fields: `files(${FIELDS})`, pageSize: '10', orderBy: 'createdTime' })}`);
    return res.files?.[0] ?? null;
  }

  /** Whether a folder has something of this name in it. */
  async hasChild(parentId: string, name: string): Promise<boolean> {
    const q = `name = '${escapeQuery(name)}' and '${escapeQuery(parentId)}' in parents and trashed = false`;
    const res = await this.json<{ files?: DriveFile[] }>(`${this.api}/files?${new URLSearchParams({ q, fields: 'files(id)', pageSize: '1' })}`);
    return (res.files?.length ?? 0) > 0;
  }

  async getFile(id: string): Promise<DriveFile | null> {
    const res = await this.request(`${this.api}/files/${encodeURIComponent(id)}?fields=${FIELDS}`, {}, (s) => s === 404 || (s >= 200 && s < 300));
    return res.status === 404 ? null : ((await res.json()) as DriveFile);
  }

  /**
   * A file with what the folder chooser needs to know (whether it is a folder or a shortcut to one,
   * where it is, whether the app may add files to it), or null when it isn't there or can't be seen.
   */
  async folderInfo(id: string): Promise<DriveFile | null> {
    const fields = `${BASE_FIELDS},shortcutDetails(targetId,targetMimeType),capabilities(canEdit,canAddChildren)`;
    const res = await this.request(`${this.api}/files/${encodeURIComponent(id)}?${new URLSearchParams({ fields })}`, {}, (s) => s === 404 || (s >= 200 && s < 300));
    return res.status === 404 ? null : ((await res.json()) as DriveFile);
  }

  /**
   * Folders (and shortcuts to folders) for the chooser: in a folder (`'root'` is My Drive), shared
   * with the person, or whose names contain some text (anywhere, Computers included). At most 200.
   */
  async folders(where: { parent: string } | { shared: true } | { search: string }): Promise<DriveFile[]> {
    const kinds = `(mimeType = '${FOLDER}' or mimeType = '${SHORTCUT}')`;
    const q =
      'parent' in where
        ? `'${escapeQuery(where.parent)}' in parents and ${kinds} and trashed = false`
        : 'shared' in where
          ? `sharedWithMe = true and ${kinds} and trashed = false`
          : `name contains '${escapeQuery(where.search)}' and mimeType = '${FOLDER}' and trashed = false`;
    const params = new URLSearchParams({ q, fields: `files(${FIELDS},shortcutDetails(targetId,targetMimeType))`, pageSize: '200', orderBy: 'name' });
    const res = await this.json<{ files?: DriveFile[] }>(`${this.api}/files?${params}`);
    return (res.files ?? []).filter((f) => f.mimeType === FOLDER || f.shortcutDetails?.targetMimeType === FOLDER);
  }

  /** What is in a folder, page by page (trashed files left out). */
  async *children(folderId: string): AsyncGenerator<DriveFile> {
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({ q: `'${escapeQuery(folderId)}' in parents and trashed = false`, fields: `nextPageToken,files(${FIELDS})`, pageSize: '1000' });
      if (pageToken) params.set('pageToken', pageToken);
      const page = await this.json<{ files?: DriveFile[]; nextPageToken?: string }>(`${this.api}/files?${params}`);
      yield* page.files ?? [];
      pageToken = page.nextPageToken;
    } while (pageToken);
  }

  async createFolder(name: string, parentId: string | null): Promise<DriveFile> {
    return this.json<DriveFile>(`${this.api}/files?fields=${FIELDS}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER, ...(parentId ? { parents: [parentId] } : {}) }),
    });
  }

  /** A file's bytes; refused when Drive says it is bigger than `maxBytes`. */
  async download(file: DriveFile, maxBytes: number): Promise<Buffer> {
    if (Number(file.size ?? 0) > maxBytes) throw new DriveApiError(`"${file.name}" is too large to sync.`, 413);
    const res = await this.request(`${this.api}/files/${encodeURIComponent(file.id)}?alt=media`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > maxBytes) throw new DriveApiError(`"${file.name}" is too large to sync.`, 413);
    return bytes;
  }

  /** A new file, or (with `id`) new bytes for one. Small files in one request, larger ones resumable. */
  async put(bytes: Buffer, mimeType: string, target: { id: string } | { name: string; parentId: string }): Promise<DriveFile> {
    const metadata = 'id' in target ? {} : { name: target.name, parents: [target.parentId] };
    const path = 'id' in target ? `/files/${encodeURIComponent(target.id)}` : '/files';
    const method = 'id' in target ? 'PATCH' : 'POST';
    if (bytes.length <= MULTIPART_LIMIT) {
      const boundary = `mn-${randomBytes(12).toString('hex')}`;
      const body = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`),
        bytes,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
      return this.json<DriveFile>(`${this.upload}${path}?uploadType=multipart&fields=${FIELDS}`, {
        method,
        headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
        body: bodyOf(body),
      });
    }
    const start = await this.request(`${this.upload}${path}?uploadType=resumable&fields=${FIELDS}`, {
      method,
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': mimeType, 'X-Upload-Content-Length': String(bytes.length) },
      body: JSON.stringify(metadata),
    });
    const session = start.headers.get('location');
    if (!session || !session.startsWith(this.upload)) throw new DriveApiError('Google Drive did not start the upload.', 502);
    return this.json<DriveFile>(session, { method: 'PUT', headers: { 'Content-Type': mimeType }, body: bodyOf(bytes) });
  }

  /** Rename a file or folder, or move it to another folder. */
  async move(id: string, change: { name?: string; addParent?: string; removeParent?: string }): Promise<DriveFile> {
    const params = new URLSearchParams({ fields: FIELDS });
    if (change.addParent) params.set('addParents', change.addParent);
    if (change.removeParent) params.set('removeParents', change.removeParent);
    return this.json<DriveFile>(`${this.api}/files/${encodeURIComponent(id)}?${params}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(change.name ? { name: change.name } : {}),
    });
  }

  /** Into Drive's trash, never deleted for good: Drive keeps it for 30 days. */
  async trash(id: string): Promise<void> {
    await this.request(`${this.api}/files/${encodeURIComponent(id)}?fields=id`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    });
  }

  /**
   * One page of files matching a Drive query, with the given fields of each (the MCP server asks
   * for `capabilities` and `modifiedTime` too). `q` is built by the caller, its values escaped.
   */
  async query<T extends DriveFile = DriveFile>(q: string, fields: string, pageSize = 100): Promise<T[]> {
    const params = new URLSearchParams({ q, fields: `files(${fields})`, pageSize: String(Math.min(Math.max(pageSize, 1), 1000)) });
    return (await this.json<{ files?: T[] }>(`${this.api}/files?${params}`)).files ?? [];
  }

  /** One file with the given fields, or null when there is none (or it can't be seen). */
  async fileWith<T extends DriveFile = DriveFile>(id: string, fields: string): Promise<T | null> {
    const res = await this.request(`${this.api}/files/${encodeURIComponent(id)}?${new URLSearchParams({ fields })}`, {}, (s) => s === 404 || (s >= 200 && s < 300));
    return res.status === 404 ? null : ((await res.json()) as T);
  }

  /** The signed-in account's address. */
  async account(): Promise<string | null> {
    const about = await this.json<{ user?: { emailAddress?: string } }>(`${this.api}/about?fields=user(emailAddress)`);
    return about.user?.emailAddress ?? null;
  }

  async startPageToken(): Promise<string> {
    return (await this.json<{ startPageToken: string }>(`${this.api}/changes/startPageToken`)).startPageToken;
  }

  /** One page of what changed since `pageToken`. */
  async changes(pageToken: string): Promise<ChangePage> {
    const params = new URLSearchParams({ pageToken, pageSize: '1000', fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FIELDS}))` });
    return this.json<ChangePage>(`${this.api}/changes?${params}`);
  }
}
