import { Injectable, signal } from '@angular/core';
import { NotebookApi, type Settings, type Template, type TreeFolder } from './api/notebook-api';
import { dailyPath } from './daily/dates';
import { LiveChanges, movedTo, type Heard } from './live/live-changes';
import { noteHref } from './note-link';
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
  /** Where daily notes and templates go. */
  readonly settings = signal<Settings>({ dailyFolder: 'Daily', templatesFolder: 'Templates' });
  /** The notes in the templates folder. */
  readonly templates = signal<Template[]>([]);
  /** The find-or-create box (Ctrl+O) is showing. */
  readonly finderOpen = signal(false);
  /** The latest change made elsewhere (another tab, another program); the open note checks it. */
  readonly heard = signal<{ heard: Heard; seq: number } | null>(null);
  private readonly live = new LiveChanges((h) => this.onHeard(h));
  private heardSeq = 0;
  private treeTimer: ReturnType<typeof setTimeout> | null = null;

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
      this.templates.set(await this.api.templates());
    } catch (err) {
      this.fail(err);
    }
  }

  private settingsDone: () => void = () => undefined;
  /** Resolves once the settings have been read (or failed to be). */
  readonly settingsReady = new Promise<void>((resolve) => (this.settingsDone = resolve));

  /** Read the settings once, when the notebook is ready. */
  async load(): Promise<void> {
    try {
      this.settings.set(await this.api.settings());
    } catch (err) {
      this.fail(err);
    } finally {
      this.settingsDone();
    }
    await this.refresh();
    this.live.start();
  }

  /** A change made elsewhere: follow a move of the open note, re-read the tree, tell the note. */
  private onHeard(heard: Heard): void {
    const open = this.openPath();
    const to = open && heard.kind === 'change' ? movedTo(heard.change, open) : null;
    if (open && to) {
      this.moves.set(open, to);
      this.open(to, { replace: true });
    }
    this.heard.set({ heard, seq: ++this.heardSeq });
    // A sync program brings changes in bursts: one re-read for the lot.
    if (this.treeTimer) clearTimeout(this.treeTimer);
    this.treeTimer = setTimeout(() => {
      this.treeTimer = null;
      void this.refresh();
    }, 150);
  }

  open(path: string | null, { replace = false } = {}): void {
    if (path === this.openPath()) return;
    this.openPath.set(path);
    const url = path ? noteHref(path) : window.location.pathname;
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

  /** A new note named `name` in `folder`, empty or from a template (by name). */
  async createNote(folder: string, name: string, template = ''): Promise<void> {
    await this.createAt(join(folder, `${name}.md`), template);
  }

  /** A new note at a path; any folders in it that aren't there yet are made. */
  async createAt(path: string, template = ''): Promise<void> {
    const note = await this.change(() => this.api.create({ path, ...(template ? { template } : { content: '' }), makeFolders: true }));
    if (note) this.open(note.path);
  }

  /** Open a day's daily note, making it (from the Daily template, if there is one) when it isn't there. */
  async openDay(day: string): Promise<void> {
    const path = dailyPath(this.settings().dailyFolder, day);
    if (this.openPath() === path) return;
    const exists = this.tree() !== null && findPath(this.tree()!, path);
    if (exists) {
      this.open(path);
      return;
    }
    const made = await this.change(() => this.api.daily(day));
    if (made) this.open(made.note.path);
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

/** Whether the tree has a note at `path`. */
function findPath(folder: TreeFolder, path: string): boolean {
  return folder.children.some((c) => c.path === path || (c.type === 'folder' && path.startsWith(`${c.path}/`) && findPath(c, path)));
}
