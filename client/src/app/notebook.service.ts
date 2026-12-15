import { Injectable, signal } from '@angular/core';
import { NotebookApi, type TreeFolder } from './api/notebook-api';
import { join, movedPath, nameOf, parentOf } from './tree/tree-model';

/**
 * The notebook as the app sees it: the folder tree, which note is open, and the changes made from
 * the sidebar. The open note is part of the address (`?note=Folder/Note.md`), so a reload or a
 * bookmark opens it again, and Back goes to the note before.
 */
@Injectable({ providedIn: 'root' })
export class NotebookService {
  readonly api = new NotebookApi();
  readonly tree = signal<TreeFolder | null>(null);
  readonly openPath = signal<string | null>(null);
  /** A short message for the person: what failed, or what happened. */
  readonly notice = signal<{ text: string; tone: 'info' | 'error' } | null>(null);
  /** The find-or-create box (Ctrl+O) is showing. */
  readonly finderOpen = signal(false);

  /** Set by the open note: save whatever is pending before a change could affect it. */
  flushOpen: () => Promise<void> = async () => undefined;
  /** Renames and moves of the open note, so its editor follows it instead of reopening it. */
  private readonly moves = new Map<string, string>();

  constructor() {
    if (typeof window === 'undefined') return;
    const fromUrl = () => new URLSearchParams(window.location.search).get('note');
    this.openPath.set(fromUrl());
    window.addEventListener('popstate', () => this.openPath.set(fromUrl()));
  }

  async refresh(): Promise<void> {
    try {
      this.tree.set(await this.api.tree());
    } catch (err) {
      this.fail(err);
    }
  }

  open(path: string | null, { replace = false } = {}): void {
    if (path === this.openPath()) return;
    this.openPath.set(path);
    const url = path ? `?note=${encodeURIComponent(path).replace(/%2F/g, '/').replace(/%20/g, '+')}` : window.location.pathname;
    if (replace) window.history.replaceState(null, '', url);
    else window.history.pushState(null, '', url);
  }

  /** Where the open note went, if it was just renamed or moved here; forgets it once asked. */
  takeMove(from: string): string | undefined {
    const to = this.moves.get(from);
    this.moves.delete(from);
    return to;
  }

  fail(err: unknown): void {
    this.notice.set({ text: err instanceof Error ? err.message : String(err), tone: 'error' });
  }

  /** Run a change, then re-read the tree. Errors become a notice; the result is null then. */
  private async change<T>(work: () => Promise<T>): Promise<T | null> {
    this.notice.set(null);
    try {
      await this.flushOpen();
      return await work();
    } catch (err) {
      this.fail(err);
      return null;
    } finally {
      await this.refresh();
    }
  }

  /** A new, empty note named `name` in `folder`. */
  async createNote(folder: string, name: string): Promise<void> {
    await this.createAt(join(folder, `${name}.md`));
  }

  /** A new, empty note at a path; any folders in it that aren't there yet are made. */
  async createAt(path: string): Promise<void> {
    const note = await this.change(() => this.api.create({ path, content: '', makeFolders: true }));
    if (note) this.open(note.path);
  }

  async createFolder(parent: string, name: string): Promise<void> {
    await this.change(() => this.api.createFolder(join(parent, name)));
  }

  /** Rename or move a note. */
  async moveNote(from: string, to: string): Promise<void> {
    if (from === to) return;
    const note = await this.change(() => this.api.moveNote(from, to));
    if (note && this.openPath() === from) {
      this.moves.set(from, note.path);
      this.open(note.path, { replace: true });
    }
  }

  /** Rename or move a folder; an open note inside it goes with it. */
  async moveFolder(from: string, to: string): Promise<void> {
    if (from === to) return;
    const done = await this.change(() => this.api.moveFolder(from, to));
    const open = this.openPath();
    if (done && open && movedPath(open, from, to) !== open) {
      this.moves.set(open, movedPath(open, from, to));
      this.open(movedPath(open, from, to), { replace: true });
    }
  }

  async deleteNote(path: string): Promise<void> {
    const done = await this.change(async () => {
      await this.api.deleteNote(path);
      return true;
    });
    if (done && this.openPath() === path) this.open(null);
  }

  async deleteFolder(path: string): Promise<void> {
    const done = await this.change(() => this.api.deleteFolder(path));
    const open = this.openPath();
    if (done && open?.startsWith(`${path}/`)) this.open(null);
  }

  /** A note's new path when it is renamed to `name` (no `.md`) in the same folder. */
  static renamed(path: string, name: string, isNote: boolean): string {
    return join(parentOf(path), isNote ? `${name}.md` : name);
  }

  /** The path something gets when it is moved into `folder`. */
  static movedInto(path: string, folder: string): string {
    return join(folder, nameOf(path));
  }
}
