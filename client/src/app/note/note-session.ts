import { ApiError, type NotebookApi, type Note } from '../api/notebook-api';

/**
 * One open note and its saving, without Angular so it can be tested on its own.
 *
 * Typing calls `edit`; the note is saved a moment after typing stops (`delayMs`), at once on
 * `saveNow` (Ctrl+S), and before the note is closed (`flush`). Each save sends the hash of the
 * text it replaces. If the file changed elsewhere meanwhile the server refuses it, and the session
 * stops in the `conflict` state until the person chooses: reload the file, or keep their text.
 */

export type SaveState = 'saved' | 'unsaved' | 'saving' | 'conflict' | 'error' | 'gone';

export interface SessionEvents {
  /** The save state changed (`message` explains `error` and `gone`). */
  state(state: SaveState, message?: string): void;
  /** The text was replaced from the file (after a reload). */
  replaced(text: string): void;
}

type Api = Pick<NotebookApi, 'save' | 'read'>;

export class NoteSession {
  private saved: Note;
  private current: string;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<void> | null = null;
  private status: SaveState = 'saved';
  /** The server's hash when it refused a save, for "keep mine". */
  private theirHash = '';

  constructor(
    note: Note,
    private readonly api: Api,
    private readonly events: SessionEvents,
    private readonly delayMs = 800,
  ) {
    this.saved = note;
    this.current = note.content;
  }

  get path(): string {
    return this.saved.path;
  }
  get text(): string {
    return this.current;
  }
  get state(): SaveState {
    return this.status;
  }
  get dirty(): boolean {
    return this.current !== this.saved.content;
  }

  private set(state: SaveState, message?: string): void {
    this.status = state;
    this.events.state(state, message);
  }

  edit(text: string): void {
    if (text === this.current) return;
    this.current = text;
    if (this.status === 'conflict' || this.status === 'gone') return; // waiting for a choice
    this.set(this.dirty ? 'unsaved' : 'saved');
    this.schedule();
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = this.dirty ? setTimeout(() => void this.saveNow(), this.delayMs) : null;
  }

  /** Save now if there is anything to save. Resolves once the text on disk is the text here. */
  async saveNow(keepalive = false): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    // One save at a time: a second one waits, then sends whatever is newest.
    while (this.inFlight) await this.inFlight;
    if (!this.dirty || this.status === 'conflict' || this.status === 'gone') return;
    this.inFlight = this.send(this.current, this.saved.hash, keepalive);
    try {
      await this.inFlight;
    } finally {
      this.inFlight = null;
    }
    if (this.dirty && this.status === 'unsaved') this.schedule();
  }

  private async send(text: string, baseHash: string, keepalive: boolean): Promise<void> {
    this.set('saving');
    try {
      this.saved = await this.api.save(this.saved.path, text, baseHash, keepalive);
      this.set(this.dirty ? 'unsaved' : 'saved');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'CONFLICT') {
        this.theirHash = typeof err.body['hash'] === 'string' ? err.body['hash'] : '';
        this.set('conflict');
      } else if (err instanceof ApiError && err.code === 'NOT_FOUND') {
        this.set('gone', 'This note was deleted or moved outside the app.');
      } else {
        this.set('error', err instanceof Error ? err.message : String(err));
        // Try again a little later; typing tries sooner.
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.saveNow(), 5000);
      }
    }
  }

  /** Save what is pending before the note is closed or renamed. */
  flush(keepalive = false): Promise<void> {
    return this.saveNow(keepalive);
  }

  /** After a conflict: replace the file with this text. */
  async keepMine(): Promise<void> {
    if (this.status !== 'conflict') return;
    this.saved = { ...this.saved, hash: this.theirHash };
    this.set('unsaved');
    await this.saveNow();
  }

  /** After a conflict: drop this text and show the file as it is now. */
  async reload(): Promise<void> {
    const note = await this.api.read(this.saved.path);
    this.saved = note;
    this.current = note.content;
    this.events.replaced(note.content);
    this.set('saved');
  }

  /** The note was renamed or moved (by this app); its text is unchanged. */
  moved(path: string): void {
    this.saved = { ...this.saved, path };
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
