import { NotebookError, type ErrorCode } from '../notes/paths.js';

/**
 * The running app, reached on this computer (`http://127.0.0.1:<port>`), for the MCP server's
 * local mode.
 *
 * Why go through the app when the files are right there: the app then sees the change as its own,
 * so it saves a version in the history at once and refreshes the note in open pages straight away,
 * and its saves are conditional (a note that changed since it was read is not overwritten). When
 * the app is not running, the MCP server writes the files itself, the same way the app would; the
 * app notices those changes when it next looks (its folder watcher, or its start-up scan).
 *
 * It is used only for config.json's own notebook (the one the app serves at `/api/`), and only
 * when what answers on the port says it is Markdown Notebook with that notebook ready.
 */

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** How long "the app is running" is believed. */
const AVAILABLE_FOR_MS = 5_000;
const TIMEOUT_MS = 3_000;

export class AppApi {
  private checkedAt = 0;
  private up = false;

  constructor(
    /** `http://127.0.0.1:8870` */
    private readonly base: string,
    private readonly fetcher: FetchLike = (url, init) => fetch(url, init),
  ) {}

  private url(path: string): string {
    return `${this.base}/api/notes/${path.split('/').map(encodeURIComponent).join('/')}`;
  }

  /** Whether the app answers, and serves its notebook. Asked again every few seconds. */
  async available(): Promise<boolean> {
    if (Date.now() - this.checkedAt < AVAILABLE_FOR_MS) return this.up;
    try {
      const res = await this.fetcher(`${this.base}/api/health`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      const body = (await res.json().catch(() => ({}))) as { app?: string; notes?: string };
      this.up = res.ok && body.app === 'markdown-notebook' && body.notes === 'ready';
    } catch {
      this.up = false;
    }
    this.checkedAt = Date.now();
    return this.up;
  }

  private async call(url: string, init: RequestInit = {}): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetcher(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS * 5) });
    } catch {
      this.checkedAt = 0;
      throw new NotebookError('NO_NOTEBOOK', 'Markdown Notebook stopped answering. Try again.');
    }
    if (res.ok) return res;
    const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    const code = (body.code ?? (res.status === 404 ? 'NOT_FOUND' : 'BAD_REQUEST')) as ErrorCode;
    throw new NotebookError(code, typeof body.error === 'string' ? body.error.slice(0, 300) : `Markdown Notebook refused that (HTTP ${res.status}).`);
  }

  async read(path: string): Promise<{ content: string; hash: string }> {
    const note = (await (await this.call(this.url(path))).json()) as { content: string; hash: string };
    return { content: note.content, hash: note.hash };
  }

  async create(path: string, content: string): Promise<void> {
    await this.call(`${this.base}/api/notes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path, content }) });
  }

  async save(path: string, content: string, baseHash: string): Promise<void> {
    await this.call(this.url(path), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content, baseHash }) });
  }
}
