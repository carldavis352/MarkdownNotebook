import { ApiError, type NotebookApi, type Note } from '../api/notebook-api';
import { blockChange, rebaseBlock } from '../blocks/blocks';
import type { DraftStore } from './drafts';

/**
 * One open note and its saving, without Angular so it can be tested on its own.
 *
 * Typing calls `edit`; with Auto-save on (`autoSave`) the note is saved a moment after typing stops
 * (`delayMs`). It is saved at once on `saveNow` (Save, Ctrl+S), and by `flush` before a change that
 * affects it (a rename, say). With Auto-save off, typing waits for `saveNow`, or `discard`. Each save sends the hash of the
 * text it replaces. If the file changed elsewhere meanwhile the server refuses it, and the session
 * stops in the `conflict` state until the person chooses: reload the file, or keep their text.
 *
 * When the file changes on disk (`check`, called when the server says so), a note with nothing
 * unsaved simply shows the new text; one with unsaved edits goes to `conflict` at once, before a
 * save is even tried. Unsaved text is also kept as a draft in the browser (`DraftStore`) until it
 * is saved, and `restoreDraft` puts it back after a reload, for the person to keep or drop.
 *
 * In the Blocks view (`blockSaves`), as in the original, an edit to one block is saved as that block
 * alone, checked against that block's text only: a change made elsewhere to another block (another
 * program, an AI assistant adding to the note, a sync) does not stop it, and is merged in under the
 * edit (`merged`), which carries on. Only a change to the same block is a conflict.
 */

export type SaveState = 'saved' | 'unsaved' | 'saving' | 'conflict' | 'error' | 'gone';

export interface SessionEvents {
  /** The save state changed (`message` explains `error` and `gone`). */
  state(state: SaveState, message?: string): void;
  /** The text was replaced from the file (after a reload). */
  replaced(text: string): void;
  /**
   * Changes made elsewhere to other blocks were merged in, and any block being edited here kept:
   * show the new text without closing an editor. (Without it, `replaced` is called instead.)
   */
  merged?(text: string): void;
}

type Api = Pick<NotebookApi, 'save' | 'read'> & Partial<Pick<NotebookApi, 'saveBlock'>>;

const NO_DRAFTS: DraftStore = { get: () => null, set: () => undefined, clear: () => undefined };
/** How long typing must pause before the draft is written to the browser's storage. */
const DRAFT_DELAY_MS = 250;

export class NoteSession {
  private saved: Note;
  private current: string;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<void> | null = null;
  private status: SaveState = 'saved';
  /** The server's hash when it refused a save, for "keep mine". */
  private theirHash = '';
  private draftTimer: ReturnType<typeof setTimeout> | null = null;
  /** "Keep mine" after a conflict writes the whole text, over whatever changed elsewhere. */
  private wholeNext = false;

  constructor(
    note: Note,
    private readonly api: Api,
    private readonly events: SessionEvents,
    private readonly delayMs = 800,
    private readonly drafts: DraftStore = NO_DRAFTS,
    /** Save while typing; read each time, so turning it off or on applies at once. */
    private readonly autoSave: () => boolean = () => true,
    /** Save an edit to one block as that block alone (the Blocks view); read at each save. */
    private readonly blockSaves: () => boolean = () => false,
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
    this.keepDraft();
    if (this.status === 'conflict' || this.status === 'gone') return; // waiting for a choice
    this.set(this.dirty ? 'unsaved' : 'saved');
    this.schedule();
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = this.dirty && this.autoSave() ? setTimeout(() => void this.saveNow(), this.delayMs) : null;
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
    // Another tab may rename the note while this save is on its way (`moved`): the answer then
    // names the old path, or the old path is gone. Either way the note is at its new path.
    const path = this.saved.path;
    const here = (note: Note): Note => (this.saved.path === path ? note : { ...note, path: this.saved.path });
    try {
      const change = !this.wholeNext && this.blockSaves() && this.api.saveBlock ? blockChange(this.saved.content, text) : null;
      this.wholeNext = false;
      if (change) {
        const note = here(await this.api.saveBlock!(path, change.index, change.content, change.base, keepalive));
        // The file may have more than this block's edit: changes made elsewhere to other blocks.
        // Typing done meanwhile goes on top, if it is still in one block; else it is a conflict.
        const next = note.content === text ? this.current : rebaseBlock(text, this.current, note.content);
        this.saved = note;
        if (next === null) {
          this.theirHash = note.hash;
          this.set('conflict');
          return;
        }
        if (next !== this.current) this.merge(next);
      } else {
        this.saved = here(await this.api.save(path, text, baseHash, keepalive));
      }
      if (!this.dirty) this.dropDraft();
      this.set(this.dirty ? 'unsaved' : 'saved');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'CONFLICT') {
        this.theirHash = typeof err.body['hash'] === 'string' ? err.body['hash'] : '';
        this.set('conflict');
      } else if (err instanceof ApiError && err.code === 'NOT_FOUND' && this.saved.path !== path) {
        await this.send(this.current, baseHash, keepalive); // renamed meanwhile: saved at its new path
      } else if (err instanceof ApiError && err.code === 'NOT_FOUND') {
        this.set('gone', 'This note was deleted or moved outside the app.');
      } else {
        this.set('error', err instanceof Error ? err.message : String(err));
        // Try again a little later; typing tries sooner. (With Auto-save off, Save tries again.)
        if (this.timer) clearTimeout(this.timer);
        this.timer = this.autoSave() ? setTimeout(() => void this.saveNow(), 5000) : null;
      }
    }
  }

  /** Save what is pending before the note is closed or renamed. */
  flush(keepalive = false): Promise<void> {
    return this.saveNow(keepalive);
  }

  /** Drop the unsaved text: the note is as it was last saved. */
  discard(): void {
    if (!this.dirty) return;
    if (this.status === 'conflict' || this.status === 'gone') return;
    this.show(this.saved);
  }

  /**
   * Make `text` the note's text and save it at once, whatever Auto-save says: stepping back or
   * forward through saved versions (↶ ↷). Saved with the hash of the file as this page last saw
   * it, so a change made elsewhere meanwhile stops it, as it would stop typing.
   */
  async replaceAndSave(text: string): Promise<boolean> {
    if (this.status === 'conflict' || this.status === 'gone') return false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.current = text;
    this.events.replaced(text);
    this.set(this.dirty ? 'unsaved' : 'saved');
    await this.saveNow();
    return !this.dirty && this.status === 'saved';
  }

  /** After a conflict: replace the file with this text. */
  async keepMine(): Promise<void> {
    if (this.status !== 'conflict') return;
    this.saved = { ...this.saved, hash: this.theirHash };
    this.wholeNext = true;
    this.set('unsaved');
    await this.saveNow();
  }

  /** After a conflict: drop this text and show the file as it is now. */
  async reload(): Promise<void> {
    this.show(await this.api.read(this.saved.path));
  }

  private show(note: Note): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.saved = note;
    this.current = note.content;
    this.dropDraft();
    this.events.replaced(note.content);
    this.set('saved');
  }

  /** Show text with changes from elsewhere merged in: without closing editors, where the view can. */
  private merge(text: string): void {
    this.current = text;
    if (this.events.merged) this.events.merged(text);
    else this.events.replaced(text);
  }

  /**
   * The file may have changed on disk (another tab, another program, a sync). With nothing
   * unsaved, show the file's text; with unsaved edits, stop and ask, as a refused save would.
   */
  async check(): Promise<void> {
    while (this.inFlight) await this.inFlight;
    const path = this.saved.path;
    let note: Note;
    try {
      note = await this.api.read(path);
    } catch (err) {
      if (this.saved.path !== path) return this.check(); // renamed meanwhile: read it at its new path
      if (err instanceof ApiError && err.code === 'NOT_FOUND') {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.set('gone', 'This note was deleted or moved outside this window.');
      }
      return;
    }
    if (this.inFlight) return; // a save started meanwhile; its answer is newer than this read
    if (this.saved.path !== path) return this.check(); // renamed meanwhile
    if (note.hash === this.saved.hash && this.status !== 'gone') return;
    // Blocks: a change elsewhere to other blocks goes under the edit here, and the editors stay open.
    const merged = this.blockSaves() && this.status !== 'conflict' && this.status !== 'gone' ? rebaseBlock(this.saved.content, this.current, note.content) : null;
    if (merged !== null && note.content !== this.current) {
      this.saved = note;
      this.merge(merged);
      if (this.dirty) {
        this.keepDraft();
        this.set('unsaved');
        this.schedule();
      } else {
        this.dropDraft();
        this.set('saved');
      }
      return;
    }
    if (note.content === this.current) {
      this.saved = note;
      this.dropDraft();
      this.set('saved');
    } else if (!this.dirty && this.status !== 'conflict') {
      this.show(note);
    } else {
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      this.theirHash = note.hash;
      this.set('conflict');
    }
  }

  /**
   * Put back text typed here before a reload that never reached the file. It is never saved by
   * itself: the person chooses, as after a conflict, between keeping it and showing the file. (A
   * draft can outlive its note: the file it was typed over may be a different note by now.)
   */
  restoreDraft(): boolean {
    const draft = this.drafts.get(this.saved.path);
    if (!draft) return false;
    if (draft.text === this.saved.content) {
      this.dropDraft();
      return false;
    }
    this.current = draft.text;
    this.events.replaced(draft.text);
    this.theirHash = this.saved.hash;
    this.set('conflict', 'draft');
    return true;
  }

  private keepDraft(): void {
    if (this.draftTimer) clearTimeout(this.draftTimer);
    this.draftTimer = setTimeout(() => this.writeDraft(), DRAFT_DELAY_MS);
  }

  /** Write the draft now (the page is closing), or drop it if there is nothing unsaved. */
  writeDraft(): void {
    if (this.draftTimer) clearTimeout(this.draftTimer);
    this.draftTimer = null;
    if (this.dirty) this.drafts.set(this.saved.path, { text: this.current, baseHash: this.saved.hash, savedAt: Date.now() });
    else this.drafts.clear(this.saved.path);
  }

  private dropDraft(): void {
    if (this.draftTimer) clearTimeout(this.draftTimer);
    this.draftTimer = null;
    this.drafts.clear(this.saved.path);
  }

  /** The note was renamed or moved (by this app); its text is unchanged. */
  moved(path: string): void {
    const draft = this.drafts.get(this.saved.path);
    this.drafts.clear(this.saved.path);
    this.saved = { ...this.saved, path };
    if (draft) this.drafts.set(path, draft);
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.draftTimer) this.writeDraft();
  }
}
