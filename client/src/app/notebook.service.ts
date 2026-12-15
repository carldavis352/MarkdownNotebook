import { notebookHome } from './api/notebooks';
import { computed, inject, Injectable, signal } from '@angular/core';
import { NotebookApi, type NotebookFile, type Settings, type Template, type TreeFolder } from './api/notebook-api';
import { dailyPath } from './daily/dates';
import { LiveChanges, movedTo, type Heard } from './live/live-changes';
import { FileIndex } from './files/files';
import { NoteIndex, notePaths } from './links/wikilinks';
import { noteHref, openFromSearch } from './note-link';
import { DialogService } from './shared/dialog';
import { join, movedPath, nameOf, noteTitle, parentOf } from './tree/tree-model';

/**
 * The notebook as the app sees it: the folder tree, which note is open, and the changes made from
 * the sidebar. The open note is part of the address (`?note=Folder/Note.md`), so a reload or a
 * bookmark opens it again, and Back goes to the note before.
 */
@Injectable({ providedIn: 'root' })
export class NotebookService {
  readonly api = new NotebookApi();
  private readonly dialogs = inject(DialogService);
  readonly tree = signal<TreeFolder | null>(null);
  /** The notes, for finding the one a `[[wikilink]]` names. */
  readonly noteIndex = computed(() => new NoteIndex(notePaths(this.tree())));
  /** Notes whose text was changed on disk by the app (links updated): an open one reloads. */
  readonly rewritten = signal<{ paths: ReadonlySet<string> }>({ paths: new Set() });
  /** A heading to show once the note being opened is open (from `[[Note#Heading]]`). */
  readonly pendingHeading = signal<{ path: string; heading: string } | null>(null);
  readonly openPath = signal<string | null>(null);
  /** A short message for the person: what failed, or what happened. */
  readonly notice = signal<{ text: string; tone: 'info' | 'error' } | null>(null);
  /** Where daily notes and templates go. */
  readonly settings = signal<Settings>({ dailyFolder: 'Daily', templatesFolder: 'Templates', attachmentsDir: 'attachments', maxUploadMB: 50 });
  /** The files in the notebook that are not notes (pictures, PDFs), for showing them in notes. */
  readonly files = signal<NotebookFile[]>([]);
  readonly fileIndex = computed(() => new FileIndex(this.files()));
  /** The notes in the templates folder. */
  readonly templates = signal<Template[]>([]);
  /** The find-or-create box (Ctrl+O) is showing. */
  readonly finderOpen = signal(false);
  /** The latest change made elsewhere (another tab, another program); the open note checks it. */
  readonly heard = signal<{ heard: Heard; seq: number } | null>(null);
  private readonly live = new LiveChanges((h) => this.onHeard(h));
  private heardSeq = 0;
  private treeTimer: ReturnType<typeof setTimeout> | null = null;

  /** The version history panel is showing. */
  readonly historyOpen = signal(false);

  /** Set by the open note: replace its text with `text` and save it (restoring a version). */
  restoreOpen: (text: string) => void = () => undefined;
  /** Set by the open note: save whatever is pending before a change could affect it. */
  flushOpen: () => Promise<void> = async () => undefined;
  /** Renames and moves of the open note, so its editor follows it instead of reopening it. */
  private readonly moves = new Map<string, string>();

  constructor() {
    if (typeof window === 'undefined') return;
    const fromUrl = () => openFromSearch(window.location.search);
    this.openPath.set(fromUrl());
    window.addEventListener('popstate', () => this.openPath.set(fromUrl()));
  }

  async refresh(): Promise<void> {
    try {
      this.tree.set(await this.api.tree());
      this.templates.set(await this.api.templates());
      this.files.set(await this.api.files());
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

  /** Read the list of files again (after an upload, say). */
  async refreshFiles(): Promise<void> {
    try {
      this.files.set(await this.api.files());
    } catch (err) {
      this.fail(err);
    }
  }

  /** Open a note, or another file (a PDF, a picture) in the file view. */
  open(path: string | null, { replace = false } = {}): void {
    if (path === this.openPath()) return;
    this.openPath.set(path);
    const url = path ? noteHref(path) : notebookHome();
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

  /** Bring a deleted note back with its last saved text, and open it. */
  async restoreDeleted(path: string, content: string): Promise<boolean> {
    const note = await this.change(() => this.api.create({ path, content, makeFolders: true }));
    if (note) this.open(note.path);
    return note !== null;
  }

  async createFolder(parent: string, name: string): Promise<void> {
    await this.change(() => this.api.createFolder(join(parent, name)));
  }

  /**
   * Before a rename or move: which notes' links would change. When some would, the person is asked
   * first (null: they said no). Links are only ever changed with their say-so.
   */
  private async askLinks(from: string, to: string, folder: boolean): Promise<boolean | null> {
    let changes: { path: string; links: number }[];
    try {
      await this.flushOpen();
      changes = await this.api.linkChanges(from, to, folder);
    } catch (err) {
      this.fail(err);
      return null;
    }
    if (!changes.length) return false;
    const links = changes.reduce((n, c) => n + c.links, 0);
    const notes = changes.length;
    const listed = changes
      .slice(0, 5)
      .map((c) => noteTitle(c.path))
      .join(', ');
    const ok = await this.dialogs.confirm({
      title: `Update ${links} link${links === 1 ? '' : 's'} in ${notes} note${notes === 1 ? '' : 's'}?`,
      message: `${listed}${notes > 5 ? ` and ${notes - 5} more` : ''} ${notes === 1 ? 'links' : 'link'} to ${folder ? 'notes in it' : 'it'}. Their links are changed to match, so they keep working.`,
      confirm: folder ? 'Move and update links' : 'Rename and update links',
    });
    return ok ? true : null;
  }

  /** After a move that changed links: notes the app rewrote. */
  private rewroteLinks(paths: readonly string[] | undefined): void {
    if (paths?.length) this.rewritten.set({ paths: new Set(paths) });
  }

  /** Rename or move a note, keeping links to it right (after asking, when there are any). */
  async moveNote(from: string, to: string): Promise<void> {
    if (from === to) return;
    const updateLinks = await this.askLinks(from, to, false);
    if (updateLinks === null) return;
    const note = await this.change(() => this.api.moveNote(from, to, updateLinks));
    if (note && this.openPath() === from) {
      this.moves.set(from, note.path);
      this.open(note.path, { replace: true });
    }
    this.rewroteLinks(note?.updatedLinks);
  }

  /** Rename or move a folder; an open note inside it goes with it. Links to its notes are kept right. */
  async moveFolder(from: string, to: string): Promise<void> {
    if (from === to) return;
    const updateLinks = await this.askLinks(from, to, true);
    if (updateLinks === null) return;
    const done = await this.change(() => this.api.moveFolder(from, to, updateLinks));
    const open = this.openPath();
    if (done && open && movedPath(open, from, to) !== open) {
      this.moves.set(open, movedPath(open, from, to));
      this.open(movedPath(open, from, to), { replace: true });
    }
    this.rewroteLinks(done?.updatedLinks);
  }

  /** Follow a `[[wikilink]]`: open its note (at its heading); for a note not made yet, offer to make it. */
  async openLink(link: { path: string; heading?: string } | { create: string }): Promise<void> {
    if ('create' in link) {
      const ok = await this.dialogs.confirm({
        title: `Make "${noteTitle(link.create)}"?`,
        message: `There is no note called that yet. It will be made at ${link.create}.`,
        confirm: 'Make note',
      });
      if (ok) await this.createAt(link.create);
      return;
    }
    if (link.heading) this.pendingHeading.set({ path: link.path, heading: link.heading });
    this.open(link.path);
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
