import { createReadStream, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { receiveToTemp, tempPathFor, TooLarge } from './files.js';
import { SYNC_PROTOCOL, type FileEntry } from './manifest.js';
import type { StoragePolicy } from './storage.js';

/**
 * A replica's side of the wire: requests to the hub's sync routes (routes/sync.ts) for one
 * notebook. It talks only to the address it was given: redirects are refused, so a hub (or
 * anything pretending to be one) can't send it somewhere else.
 */

/** The hub could not be reached, or can't answer now: stop the pass, try again later. */
export class HubUnavailable extends Error {}

/** The hub refused a write because its file is not the version named (409). */
export class Stale extends Error {}

export interface Manifest {
  notebook?: string;
  epoch: string;
  generation: number;
  files: FileEntry[];
  /** On the hub but not synced: kinds or sizes it only lists. */
  held?: FileEntry[];
  /** What the hub stores. */
  policy?: StoragePolicy;
  /**
   * What the hub leaves out of sync (its notebook's `syncExclude` patterns, and its own folders),
   * so missing from `files`: a device leaves its own copies of those alone.
   */
  exclude?: { patterns?: string[]; paths?: string[] };
}

/** A hub's address for a notebook, checked: `http(s)://host[:port]` and the notebook's API path. */
export function notebookUrl(server: string, notebook: string | null): string {
  const url = checkServerUrl(server);
  return notebook === null ? `${url}/api` : `${url}/api/notebooks/${encodeURIComponent(notebook)}`;
}

/** `http://100.64.0.10:8870` as given, without a trailing slash; anything else is refused. */
export function checkServerUrl(server: string): string {
  let url: URL;
  try {
    url = new URL(server.trim());
  } catch {
    throw new Error('the server must be an address such as http://100.64.0.10:8870');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('the server address must start with http:// or https://');
  if (url.username || url.password) throw new Error('the server address must not hold a user name or password');
  if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) throw new Error('the server address is just http(s)://host:port, with nothing after it');
  return `${url.protocol}//${url.host}`;
}

const q = (path: string): string => `?path=${encodeURIComponent(path)}`;

export class HubClient {
  /** When the hub last answered at all. */
  lastContact: Date | null = null;

  constructor(
    /** The notebook's API, e.g. `http://100.64.0.10:8870/api/notebooks/garden-journal`. */
    readonly remote: string,
    private readonly device: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async request(method: string, path: string, init: RequestInit & { duplex?: 'half' } = {}, timeoutMs = 30_000): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.remote}${path}`, {
        ...init,
        method,
        redirect: 'error',
        headers: { 'X-Sync-Device': this.device, 'X-Sync-Protocol': String(SYNC_PROTOCOL), ...(init.headers as Record<string, string> | undefined) },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      // Only what went wrong on this side (a refused connection, a timeout, a refused redirect).
      const cause = (err as { cause?: { code?: unknown } }).cause?.code;
      throw new HubUnavailable(`can't reach ${this.remote}${typeof cause === 'string' ? ` (${cause})` : ''}`);
    }
    this.lastContact = this.now();
    // Busy, too old a client, or no such notebook on the poll: nothing this side can fix now. The
    // server's own words are never repeated: a status code says enough, and can't mislead.
    if (res.status >= 500 || res.status === 429 || res.status === 426 || (res.status === 404 && path === '/sync/state')) {
      await res.body?.cancel().catch(() => undefined);
      throw new HubUnavailable(`${this.remote} answered ${res.status}${res.status === 426 ? ': this client is too old for that server; update it' : ''}`);
    }
    return res;
  }

  private async json<T>(path: string, maxBytes: number): Promise<T> {
    const res = await this.request('GET', path);
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new HubUnavailable(`GET ${path} answered ${res.status}`);
    }
    const value = await readJson(res, maxBytes);
    if (value === undefined) throw new HubUnavailable(`GET ${path}: the answer is too large or not JSON`);
    return value as T;
  }

  state(): Promise<{ epoch: string; generation: number }> {
    return this.json('/sync/state', 64 * 1024);
  }

  manifest(): Promise<Manifest> {
    return this.json('/sync/manifest', MANIFEST_MAX_BYTES);
  }

  /**
   * Fetch a file into a temporary file beside `abs`, stopping as soon as it is larger than
   * `maxBytes` (the size the manifest gave). The caller checks the hash.
   */
  async fetchToTemp(path: string, abs: string, maxBytes: number): Promise<{ tmp: string; hash: string; mtimeMs: number }> {
    const res = await this.request('GET', `/sync/file${q(path)}`, {}, 30 * 60_000);
    if (res.status === 404 || !res.ok || !res.body) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(res.status === 404 ? 'gone from the server before it could be fetched' : `the server answered ${res.status}`);
    }
    const length = Number(res.headers.get('content-length'));
    if (Number.isFinite(length) && length > maxBytes) {
      await res.body.cancel().catch(() => undefined);
      throw new Stale('larger on the server than its list said; will try again');
    }
    mkdirSync(dirname(abs), { recursive: true });
    const tmp = tempPathFor(abs);
    try {
      const got = await receiveToTemp(Readable.fromWeb(res.body as never), tmp, maxBytes);
      return { tmp, hash: got.hash, mtimeMs: Number(res.headers.get('x-mtime')) || 0 };
    } catch (err) {
      if (err instanceof TooLarge) throw new Stale('larger on the server than its list said; will try again');
      throw err;
    }
  }

  /** Send a file, replacing the version `expect` (null: a new file). Returns the hub's new generation. */
  async upload(path: string, abs: string, here: FileEntry, expect: string | null): Promise<number | undefined> {
    const res = await this.request(
      'PUT',
      `/sync/file${q(path)}`,
      {
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Base-Hash': expect ?? 'none',
          'X-Content-Hash': here.hash,
          'X-Mtime': String(Math.round(here.mtimeMs)),
        },
        body: Readable.toWeb(createReadStream(abs)) as unknown as RequestInit['body'],
        duplex: 'half',
      },
      30 * 60_000,
    );
    const body = ((await readJson(res, SMALL_JSON)) ?? {}) as { generation?: unknown };
    if (res.status === 409) throw new Stale('changed on the server at the same moment; will try again');
    // 400 with a hash that doesn't match: it changed here while it was sent.
    if (res.status === 400) throw new Stale('refused by the server (changed here while it was sent?); will try again');
    if (!res.ok) throw new Error(refused(res.status));
    return typeof body.generation === 'number' ? body.generation : undefined;
  }

  /** Delete the hub's file if it is still `expect`. Returns its new generation, if it changed. */
  async remove(path: string, expect: string): Promise<number | undefined> {
    const res = await this.request('DELETE', `/sync/file${q(path)}`, { headers: { 'X-Base-Hash': expect } });
    const body = ((await readJson(res, SMALL_JSON)) ?? {}) as { generation?: unknown; deleted?: unknown };
    if (res.status === 409) throw new Stale('changed on the server at the same moment; will try again');
    if (!res.ok) throw new Error(refused(res.status));
    return body.deleted === true && typeof body.generation === 'number' ? body.generation : undefined;
  }

  /** Tell the hub what this device keeps that it only lists. */
  async sendListing(root: string, files: FileEntry[]): Promise<string | null> {
    const body = JSON.stringify({ root, files: files.map(({ path, size, mtimeMs, hash }) => ({ path, size, mtimeMs, hash })) });
    const res = await this.request('PUT', '/sync/listing', { headers: { 'Content-Type': 'application/octet-stream' }, body }, 5 * 60_000);
    await res.body?.cancel().catch(() => undefined);
    return res.ok ? null : refused(res.status);
  }
}

/** The largest manifest read (a notebook of 200,000 files fits). */
const MANIFEST_MAX_BYTES = 96 * 1024 * 1024;
/** Answers to a write: a few numbers. */
const SMALL_JSON = 64 * 1024;

/** Why the server refused, in this side's own words. */
function refused(status: number): string {
  const why: Record<number, string> = {
    403: 'the server does not sync this file',
    413: 'too large for the server',
    415: 'refused by the server',
    507: 'the server is full',
  };
  return why[status] ?? `the server answered ${status}`;
}

/** A response's body as JSON, read up to `maxBytes`; undefined when it is larger, or not JSON. */
export async function readJson(res: Response, maxBytes: number): Promise<unknown> {
  if (!res.body) return undefined;
  const length = Number(res.headers.get('content-length'));
  if (Number.isFinite(length) && length > maxBytes) {
    await res.body.cancel().catch(() => undefined);
    return undefined;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return undefined;
  }
}

/** Remove a temporary file, ignoring that it may be gone. */
export function dropTemp(tmp: string): void {
  rmSync(tmp, { force: true });
}
