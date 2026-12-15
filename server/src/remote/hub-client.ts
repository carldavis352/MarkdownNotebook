import { createReadStream, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { receiveToTemp, tempPathFor } from './files.js';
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
      throw new HubUnavailable(`can't reach ${this.remote} (${(err as Error).message})`);
    }
    this.lastContact = this.now();
    // Busy, too old a client, or no such notebook on the poll: nothing this side can fix now.
    if (res.status >= 500 || res.status === 429 || res.status === 426 || (res.status === 404 && path === '/sync/state')) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new HubUnavailable(`${this.remote} answered ${res.status}${body.error ? `: ${body.error.slice(0, 200)}` : ''}`);
    }
    return res;
  }

  private async json<T>(path: string): Promise<T> {
    const res = await this.request('GET', path);
    if (!res.ok) throw new HubUnavailable(`GET ${path} answered ${res.status}`);
    return (await res.json()) as T;
  }

  state(): Promise<{ epoch: string; generation: number }> {
    return this.json('/sync/state');
  }

  manifest(): Promise<Manifest> {
    return this.json('/sync/manifest');
  }

  /** Fetch a file into a temporary file beside `abs`. The caller checks the hash. */
  async fetchToTemp(path: string, abs: string): Promise<{ tmp: string; hash: string; mtimeMs: number }> {
    const res = await this.request('GET', `/sync/file${q(path)}`, {}, 30 * 60_000);
    if (res.status === 404) throw new Error('gone from the server before it could be fetched');
    if (!res.ok || !res.body) throw new Error(`the server answered ${res.status}`);
    mkdirSync(dirname(abs), { recursive: true });
    const tmp = tempPathFor(abs);
    const got = await receiveToTemp(Readable.fromWeb(res.body as never), tmp);
    return { tmp, hash: got.hash, mtimeMs: Number(res.headers.get('x-mtime')) || 0 };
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
    const body = (await res.json().catch(() => ({}))) as { generation?: number; error?: string };
    if (res.status === 409) throw new Stale('changed on the server at the same moment; will try again');
    // 400 with a hash that doesn't match: it changed here while it was sent.
    if (res.status === 400) throw new Stale(body.error ?? 'changed here while it was sent; will try again');
    if (!res.ok) throw new Error(body.error ?? `the server answered ${res.status}`);
    return body.generation;
  }

  /** Delete the hub's file if it is still `expect`. Returns its new generation, if it changed. */
  async remove(path: string, expect: string): Promise<number | undefined> {
    const res = await this.request('DELETE', `/sync/file${q(path)}`, { headers: { 'X-Base-Hash': expect } });
    const body = (await res.json().catch(() => ({}))) as { generation?: number; deleted?: boolean; error?: string };
    if (res.status === 409) throw new Stale('changed on the server at the same moment; will try again');
    if (!res.ok) throw new Error(body.error ?? `the server answered ${res.status}`);
    return body.deleted ? body.generation : undefined;
  }

  /** Tell the hub what this device keeps that it only lists. */
  async sendListing(root: string, files: FileEntry[]): Promise<string | null> {
    const body = JSON.stringify({ root, files: files.map(({ path, size, mtimeMs, hash }) => ({ path, size, mtimeMs, hash })) });
    const res = await this.request('PUT', '/sync/listing', { headers: { 'Content-Type': 'application/octet-stream' }, body }, 5 * 60_000);
    if (res.ok) return null;
    const answer = (await res.json().catch(() => ({}))) as { error?: string };
    return answer.error ?? `the server answered ${res.status}`;
  }
}

/** Remove a temporary file, ignoring that it may be gone. */
export function dropTemp(tmp: string): void {
  rmSync(tmp, { force: true });
}
