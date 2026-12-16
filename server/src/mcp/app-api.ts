import { randomBytes } from 'node:crypto';
import { NotebookError, type ErrorCode } from '../notes/paths.js';
import { proofOf, readLocalKey, sameProof } from '../platform/localKey.js';

/**
 * The running app, reached on this computer (`http://127.0.0.1:<port>`), for the MCP server's
 * local mode.
 *
 * Why go through the app when the files are right there: the app then sees the change as its own,
 * so it saves a version in the history at once and refreshes the note in open pages straight away,
 * and its saves are conditional (a note that changed since it was read is not overwritten). When
 * the app is not running, the MCP server writes the files itself, the same way the app would; the
 * app picks those changes up like any made in another editor.
 *
 * It is used only for config.json's own notebook (the one the app serves at `/api/`), and only
 * when what answers on the port proves it is this person's running app: it must answer a random
 * challenge with an HMAC under the key the app wrote to its state folder for this run, naming the
 * very address and port that was dialled (see platform/localKey.ts), so a relay on another
 * address can't pass the app's answer on. Another program that took the port can't, and is never sent a note. The
 * key itself is never sent. What the app answers is never passed on to the AI app as it is: only
 * a fixed message for each kind of refusal.
 */

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** How long a proof is believed. */
const PROVEN_FOR_MS = 2_000;
const TIMEOUT_MS = 3_000;

const MESSAGES: Partial<Record<ErrorCode, string>> = {
  NOT_FOUND: 'That note or its folder is not there.',
  EXISTS: 'already exists.',
  CONFLICT: 'The note changed while it was being saved.',
  BAD_PATH: 'Markdown Notebook refused that path.',
  TOO_LARGE: 'That is too large for Markdown Notebook.',
  NO_NOTEBOOK: 'The notebook folder is not available.',
};

export class AppApi {
  private checkedAt = 0;
  private up = false;

  private readonly base: string;

  constructor(
    /** The address dialled: one the app listens on (`bind`), `127.0.0.1` or `::1`. */
    private readonly address: string,
    private readonly port: number,
    /** The app's state folder, where it writes this run's key. */
    private readonly stateFolder: string,
    private readonly fetcher: FetchLike = (url, init) => fetch(url, init),
  ) {
    this.base = `http://${address.includes(':') ? `[${address}]` : address}:${port}`;
  }

  private url(path: string): string {
    return `${this.base}/api/notes/${path.split('/').map(encodeURIComponent).join('/')}`;
  }

  /** Whether this person's app is what answers, proved afresh every few seconds. */
  async available(): Promise<boolean> {
    if (Date.now() - this.checkedAt < PROVEN_FOR_MS) return this.up;
    this.up = await this.prove();
    this.checkedAt = Date.now();
    return this.up;
  }

  private async prove(): Promise<boolean> {
    const key = readLocalKey(this.stateFolder);
    if (!key) return false;
    const nonce = randomBytes(24).toString('base64url');
    try {
      const res = await this.fetcher(`${this.base}/api/local-proof`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nonce }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const body = (await res.json().catch(() => ({}))) as { proof?: unknown };
      return res.ok && typeof body.proof === 'string' && sameProof(body.proof, proofOf(key, nonce, this.address, this.port));
    } catch {
      return false;
    }
  }

  private async call(url: string, path: string, init: RequestInit = {}): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetcher(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS * 5) });
    } catch {
      this.checkedAt = 0;
      throw new NotebookError('NO_NOTEBOOK', 'Markdown Notebook stopped answering. Try again.');
    }
    if (res.ok) return res;
    // Only the kind of refusal is used, never the text.
    const body = (await res.json().catch(() => ({}))) as { code?: unknown };
    const code = (typeof body.code === 'string' && body.code in MESSAGES ? body.code : res.status === 404 ? 'NOT_FOUND' : 'BAD_REQUEST') as ErrorCode;
    const message = code === 'EXISTS' ? `"${path}" already exists.` : (MESSAGES[code] ?? 'Markdown Notebook refused that change.');
    throw new NotebookError(code, message);
  }

  async read(path: string): Promise<{ content: string; hash: string }> {
    const note = (await (await this.call(this.url(path), path)).json()) as { content?: unknown; hash?: unknown };
    if (typeof note.content !== 'string' || typeof note.hash !== 'string') throw new NotebookError('BAD_REQUEST', 'Markdown Notebook answered with something unexpected.');
    return { content: note.content, hash: note.hash };
  }

  async create(path: string, content: string): Promise<void> {
    await this.call(`${this.base}/api/notes`, path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path, content }) });
  }

  async save(path: string, content: string, baseHash: string): Promise<void> {
    await this.call(this.url(path), path, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content, baseHash }) });
  }
}
