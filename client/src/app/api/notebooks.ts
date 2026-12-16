/**
 * Which notebook this page shows, and the calls that list, add, rename and remove notebooks (see
 * server/src/routes/notebooks.ts). No Angular here.
 *
 * The notebook is chosen once, when the page loads, and switching loads the page again: every
 * part of the app (the open note, its drafts, the change stream, the tree) starts clean for the
 * other notebook, and nothing from one can be written into the other.
 *
 *   - `?notebook=<id>` in the address says which one (`?notebook=acme-co&note=Kickoff.md`);
 *   - an address that opens a note or file without it (`?note=…`) means config.json's notebook,
 *     so links made before there were several notebooks still open what they did;
 *   - a bare address (`/`) opens the notebook this browser used last.
 */

export const DEFAULT_NOTEBOOK = 'default';
const LAST_KEY = 'markdown-notebook.notebook';
const ID = /^[a-z0-9-]{1,40}$/;

export const isNotebookId = (id: unknown): id is string => typeof id === 'string' && ID.test(id);

/** The notebook an address and the browser's memory say to show. */
export function chooseNotebook(search: string, last: string | null): string {
  const params = new URLSearchParams(search);
  const asked = params.get('notebook');
  if (asked !== null) return isNotebookId(asked) ? asked : DEFAULT_NOTEBOOK;
  if (params.has('note') || params.has('file')) return DEFAULT_NOTEBOOK;
  return isNotebookId(last) ? last : DEFAULT_NOTEBOOK;
}

function readLast(): string | null {
  try {
    return localStorage.getItem(LAST_KEY);
  } catch {
    return null;
  }
}

/** This page's notebook. */
export const CURRENT_NOTEBOOK: string = typeof window === 'undefined' ? DEFAULT_NOTEBOOK : chooseNotebook(window.location.search, readLast());

/** Remember the notebook this browser shows next time a bare address is opened. */
export function rememberNotebook(id: string): void {
  try {
    if (id === DEFAULT_NOTEBOOK) localStorage.removeItem(LAST_KEY);
    else localStorage.setItem(LAST_KEY, id);
  } catch {
    // private mode, storage full: the address still says which
  }
}

/** Where a notebook's API is: `/api` for config.json's, `/api/notebooks/<id>` for the others. */
export const apiBaseFor = (id: string): string => (id === DEFAULT_NOTEBOOK ? '/api' : `/api/notebooks/${encodeURIComponent(id)}`);

/** This page's notebook's API. */
export const API = apiBaseFor(CURRENT_NOTEBOOK);

/** The start of an address in this notebook: `?notebook=acme-co&` (or `?` for config.json's). */
export const notebookQuery = (id = CURRENT_NOTEBOOK): string => (id === DEFAULT_NOTEBOOK ? '?' : `?notebook=${encodeURIComponent(id)}&`);

/** The address that opens a notebook with nothing open in it. */
export const notebookHome = (id = CURRENT_NOTEBOOK): string => (id === DEFAULT_NOTEBOOK ? '/' : `/?notebook=${encodeURIComponent(id)}`);

/** A key for something the browser keeps per notebook (open folders, say). */
export const perNotebook = (key: string, id = CURRENT_NOTEBOOK): string => (id === DEFAULT_NOTEBOOK ? key : `${key}:${id}`);

export interface NotebookInfo {
  id: string;
  name: string;
  isDefault: boolean;
  /** The folder's full path on the server; null when config.json names none. */
  root: string | null;
  notes: 'ready' | 'not-set' | 'missing';
  history: boolean;
  /** How much room it takes on this computer, as last measured; null until then. */
  usage?: NotebookUsage | null;
  /** A copy of a notebook on another server (peer sync). */
  remote?: RemoteSpec;
}

export interface NotebookUsage {
  files: number;
  bytes: number;
  historyBytes: number;
  /** What other computers keep that this one only lists (sync between your own computers). */
  elsewhere: { device: string; files: number; bytes: number }[];
  partial: boolean;
  measuredAt: string;
}

/** Another Markdown Notebook's address, and the id of its notebook that a copy here follows. */
export interface RemoteSpec {
  url: string;
  notebook: string;
}

export interface NotebookList {
  notebooks: NotebookInfo[];
  max: number;
  canAdd: boolean;
}

/** What adding a notebook would do, from the server: its real full folder path, and whether it is new. */
export interface NotebookPlan {
  id: string;
  name: string;
  root: string;
  create: boolean;
  /** The folder is new or has nothing in it, so the recommended layout can be offered. */
  empty: boolean;
  remote?: RemoteSpec;
}

/** What AI apps (the MCP server) may read, and read and change, in a notebook. */
export interface AiRules {
  read: string[];
  write: string[];
}

/** The rules the recommended layout comes with. */
export const RECOMMENDED_AI: AiRules = { read: ['Atlas', 'Calendar', 'Efforts', 'AIOS'], write: ['AIOS'] };

/** What the recommended layout would add to a notebook. */
export interface LayoutState {
  /** Nothing in it yet. */
  empty: boolean;
  /** Folders (ending in /) and starter templates it lacks, from the top. */
  missing: string[];
}

/** A notebook's own settings (the notebook settings dialog). */
export interface NotebookSettings {
  history: boolean;
  dailyFolder: string;
  templatesFolder: string;
  attachmentsDir: string;
  /** Paths or patterns never synced to other places. */
  syncExclude: string[];
  /** What AI apps may reach; null: no limits of its own. */
  ai: AiRules | null;
}

export interface NotebookConfig {
  settings: NotebookSettings;
  /** What it would have without settings of its own: config.json's. */
  defaults: NotebookSettings;
  /** Whether they can be changed here (the app has its state folder). */
  editable: boolean;
}

export class NotebooksError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'NotebooksError';
  }
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export class NotebooksApi {
  constructor(private readonly fetcher: Fetch = (input, init) => fetch(input, init)) {}

  private async call<T>(method: string, url: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.fetcher(url, {
        method,
        headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new NotebooksError('The Markdown Notebook server does not answer. Is it running?', 0);
    }
    if (res.status === 204) return undefined as T;
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new NotebooksError(typeof data['error'] === 'string' ? data['error'] : `The server answered ${res.status}.`, res.status);
    return data as T;
  }

  list(): Promise<NotebookList> {
    return this.call('GET', '/api/notebooks');
  }

  /** What adding would do, changing nothing. */
  check(name: string, root: string, remote?: RemoteSpec): Promise<NotebookPlan> {
    return this.call('POST', '/api/notebooks/check', remote ? { name, remote } : root ? { name, root } : { name });
  }

  async add(name: string, root: string, remote?: RemoteSpec, layout = false): Promise<NotebookInfo> {
    const body = remote ? { name, remote } : { name, ...(root ? { root } : {}), ...(layout ? { layout: true } : {}) };
    return (await this.call<{ notebook: NotebookInfo }>('POST', '/api/notebooks', body)).notebook;
  }

  /** What the recommended layout would add to a notebook. */
  layout(id: string): Promise<LayoutState> {
    return this.call('GET', `/api/notebooks/${encodeURIComponent(id)}/layout`);
  }

  /** Add the recommended folders it lacks; `settings` (an empty notebook only) also takes the layout's settings. */
  applyLayout(id: string, settings: boolean): Promise<LayoutState & { made: string[]; settings: boolean }> {
    return this.call('POST', `/api/notebooks/${encodeURIComponent(id)}/layout`, settings ? { settings: true } : {});
  }

  async rename(id: string, name: string): Promise<NotebookInfo> {
    return (await this.call<{ notebook: NotebookInfo }>('PATCH', `/api/notebooks/${encodeURIComponent(id)}`, { name })).notebook;
  }

  config(id: string): Promise<NotebookConfig> {
    return this.call('GET', `/api/notebooks/${encodeURIComponent(id)}/config`);
  }

  saveConfig(id: string, settings: Partial<NotebookSettings>): Promise<NotebookConfig> {
    return this.call('POST', `/api/notebooks/${encodeURIComponent(id)}/config`, settings);
  }

  remove(id: string): Promise<void> {
    return this.call('DELETE', `/api/notebooks/${encodeURIComponent(id)}`);
  }
}
