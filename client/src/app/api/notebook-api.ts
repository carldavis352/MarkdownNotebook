/** The notebook API's shapes and calls (see server/src/routes/notebook.ts). No Angular here. */
import { CLIENT_ID } from '../live/client-id';

export interface TreeNote {
  type: 'note';
  path: string;
  name: string;
  modifiedMs: number;
  createdMs: number;
}

export interface TreeFolder {
  type: 'folder';
  path: string;
  name: string;
  children: TreeNode[];
  otherFiles: number;
}

export type TreeNode = TreeFolder | TreeNote;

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

export interface Settings {
  dailyFolder: string;
  templatesFolder: string;
  /** A stable id for the notebook (not its location), for keys in the browser. */
  notebookId?: string;
}

export interface Template {
  name: string;
  path: string;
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

/** `Garden Journal/Spring planting.md` as a URL path, each part encoded on its own. */
export const encodePath = (path: string): string => path.split('/').map(encodeURIComponent).join('/');

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export class NotebookApi {
  constructor(private readonly fetcher: Fetch = (input, init) => fetch(input, init)) {}

  private async call<T>(method: string, url: string, body?: unknown, keepalive = false, signal?: AbortSignal): Promise<T> {
    let res: Response;
    try {
      res = await this.fetcher(url, {
        method,
        keepalive,
        signal,
        headers: {
          Accept: 'application/json',
          // So other pages can tell this page's changes from their own (see live/live-changes.ts).
          'X-Client-Id': CLIENT_ID,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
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
    return this.call('GET', '/api/tree');
  }

  read(path: string): Promise<Note> {
    return this.call('GET', `/api/notes/${encodePath(path)}`);
  }

  /**
   * A new note at `path`, or with a free name ("Untitled") in `folder`. It may start from a
   * template (by name), and `makeFolders` makes any folders in its path that aren't there yet.
   */
  create(target: ({ path: string; content?: string } | { folder: string }) & { template?: string; makeFolders?: boolean }): Promise<Note> {
    return this.call('POST', '/api/notes', target);
  }

  /** `keepalive` lets the save finish while the page is closing. */
  save(path: string, content: string, baseHash: string, keepalive = false): Promise<Note> {
    return this.call('PUT', `/api/notes/${encodePath(path)}`, { content, baseHash }, keepalive);
  }

  deleteNote(path: string): Promise<void> {
    return this.call('DELETE', `/api/notes/${encodePath(path)}`);
  }

  moveNote(from: string, to: string): Promise<Note> {
    return this.call('POST', '/api/notes/move', { from, to });
  }

  createFolder(path: string): Promise<{ path: string }> {
    return this.call('POST', '/api/folders', { path });
  }

  moveFolder(from: string, to: string): Promise<{ path: string }> {
    return this.call('POST', '/api/folders/move', { from, to });
  }

  /** Notes matching `q` (words, "phrases", tag:name), best first. A newer search aborts an older one. */
  search(q: string, limit: number, signal?: AbortSignal): Promise<SearchResult> {
    return this.call('GET', `/api/search?${new URLSearchParams({ q, limit: String(limit) }).toString()}`, undefined, false, signal);
  }

  tags(): Promise<{ tag: string; count: number }[]> {
    return this.call('GET', '/api/tags');
  }

  settings(): Promise<Settings> {
    return this.call('GET', '/api/settings');
  }

  templates(): Promise<Template[]> {
    return this.call('GET', '/api/templates');
  }

  /** The daily note for a day (`YYYY-MM-DD`), made if it isn't there yet. */
  daily(date: string): Promise<{ note: Note; created: boolean }> {
    return this.call('POST', '/api/daily', { date });
  }

  deleteFolder(path: string): Promise<{ path: string; notes: number; files: number }> {
    return this.call('DELETE', `/api/folders/${encodePath(path)}`);
  }
}
