import { computed, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { notebookHome, notebookQuery } from './api/notebooks';
import { NotebookApi, type NotebookFile, type Settings, type Template, type TreeFolder } from './api/notebook-api';
import { dailyPath } from './daily/dates';
import { LiveChanges, type Heard } from './live/live-changes';
import { FileIndex } from './files/files';
import { NoteIndex, notePaths } from './links/wikilinks';
import { noteHref, openFromSearch } from './note-link';
import { DialogService } from './shared/dialog';
import { join, nameOf, noteTitle, parentOf, PRIVATE_DIR } from './tree/tree-model';
import { linkQuestion } from './links/link-question';
import { PendingLink } from './links/pending-link';
import type { Layout } from './workspace/layout';
import { WorkspaceService } from './workspace/workspace.service';
import { layoutFromSearch, layoutQuery } from './workspace/layout-address';

/** A note open in a pane, as the notebook sees it (see NoteViewComponent). */
export interface OpenNote {
  /**
   * Save whatever is pending. Typing that waits for Save (Auto-save off) is saved only with
   * `evenUnasked` (a version of everything is being saved).
   */
  flush(evenUnasked?: boolean): Promise<void>;
  /** Replace the text and save it (restoring a version). */
  restore(text: string): void;
  /** In the focused pane. */
  focused(): boolean;
  /** Its name, when it has typing that waits for Save (Auto-save off); else null. */
  unsaved?(): string | null;
  /** Its path, when it has typing that waits for Save (Auto-save off); else null. */
  unsavedPath?(): string | null;
  /** Hold back a change to the tabs that would stop showing it with unsaved text: true when held. */
  holdLeave?(next: Layout, go: () => void): boolean;
}

/**
 * The notebook as the app sees it: the folder tree, which notes are open (in tabs and panes, see
 * WorkspaceService), and the changes made from the sidebar. The note in front is part of the
 * address (`?note=Folder/Note.md`), so a reload or a bookmark opens it again, and Back goes to the
 * note before.
 */
@Injectable({ providedIn: 'root' })
export class NotebookService {
  readonly api = new NotebookApi();
  private readonly dialogs = inject(DialogService);
  readonly workspace = inject(WorkspaceService);
  readonly tree = signal<TreeFolder | null>(null);
  /** The notes, for finding the one a `[[wikilink]]` names. */
  readonly noteIndex = computed(() => new NoteIndex(notePaths(this.tree())));
  /** Notes whose text was changed on disk by the app (links updated): an open one reloads. */
  readonly rewritten = signal<{ paths: ReadonlySet<string> }>({ paths: new Set() });
  /** A heading to show once the note being opened is open (from `[[Note#Heading]]`). */
  readonly pendingHeading = signal<{ path: string; heading: string } | null>(null);
  /** The note (or file) in front: the one shown in the focused pane. */
  readonly openPath = this.workspace.activePath;
  /** The last note saved from this page, and by which pane: another pane showing it re-reads it. */
  readonly wrote = signal<{ path: string; by: object } | null>(null);
  /** A short message for the person: what failed, or what happened. */
  readonly notice = signal<{ text: string; tone: 'info' | 'error' } | null>(null);
  /** Where daily notes and templates go. */
  readonly settings = signal<Settings>({ dailyFolder: 'Daily', templatesFolder: 'Templates', attachmentsDir: 'attachments', maxUploadMB: 50 });
  /** The files in the notebook that are not notes (pictures, PDFs), for showing them in notes. */
  readonly files = signal<NotebookFile[]>([]);
  readonly fileIndex = computed(() => new FileIndex(this.files(), this.settings().attachmentsDir));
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

  /** The notes open in panes. */
  private readonly views = new Set<OpenNote>();
  /** Renames and moves of open notes, so their editors follow them instead of reopening them. */
  private readonly moves = new Map<string, string>();
  /** The next change of the note in front replaces the address instead of adding to Back. */
  private replaceUrl = true;
  /** Whether the address follows the tabs yet (from load(), once they are back). */
  private addressOn = false;
  private urlTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    // A note with unsaved text (Auto-save off) asks before its tab shows something else or closes.
    this.workspace.leaveGuard = (next, go) => ![...this.views].some((v) => v.holdLeave?.(next, go));
    // A note, or another file in the notebook, dragged from the tree can be dropped on a pane.
    this.workspace.isOpenable = (path) => /\.md$/i.test(path) || this.fileIndex().get(path) !== undefined;
    if (typeof window === 'undefined') return;
    const fromUrl = () => openFromSearch(window.location.search);
    const first = fromUrl();
    if (first) this.workspace.show(first);
    window.addEventListener('popstate', () => {
      const path = fromUrl();
      if (path) this.workspace.show(path);
      // The address names the tabs as they are, whether Back changed them or not (an entry with
      // no note in front, or a note with unsaved text that stays): a reload then keeps them.
      this.replaceUrl = true;
      this.syncUrl(this.openPath(), this.workspace.layout());
    });
    // The address follows the note in front, however it came to the front, and names the other
    // tabs and panes (see workspace/layout-address.ts).
    effect(() => {
      const path = this.openPath();
      const layout = this.workspace.layout();
      untracked(() => this.syncUrl(path, layout));
    });
  }

  private syncUrl(path: string | null, layout: Layout): void {
    // Until load() has brought the tabs back, the address still holds the ones a link asked for.
    if (!this.addressOn) return;
    const replace = this.replaceUrl;
    this.replaceUrl = false;
    const tabs = layoutQuery(layout);
    const url = path ? noteHref(path) + tabs : tabs ? `${notebookQuery()}${tabs.slice(1)}` : notebookHome();
    if (this.urlTimer) clearTimeout(this.urlTimer);
    this.urlTimer = null;
    if (new URL(url, window.location.href).search === window.location.search) return;
    if (replace) return window.history.replaceState(null, '', url);
    // Back goes to the note before, not to every change of the tabs.
    if (openFromSearch(window.location.search) !== path) return window.history.pushState(null, '', url);
    // The tabs alone changed: written once they settle, as dragging a divider changes them on
    // every step and browsers refuse an address changed too often.
    this.urlTimer = setTimeout(() => {
      this.urlTimer = null;
      window.history.replaceState(null, '', url);
    }, 300);
  }

  /** A [[link]] to a note not made yet, clicked: "Create it at …?" waits for an answer. */
  private readonly pending = new PendingLink();
  readonly pendingLink = this.pending.asked;

  /** "Create note": made only in the notebook the question was asked in. */
  async createPending(): Promise<void> {
    if (this.leaving) return this.pending.clear();
    const path = this.pending.take(this.settings().notebookId);
    if (path) await this.createAt(path);
  }

  /** A note view in a pane comes and goes. */
  register(view: OpenNote): () => void {
    this.views.add(view);
    return () => this.views.delete(view);
  }

  /**
   * Save whatever is pending in every open note, before a change could affect them. Typing that
   * waits for Save (Auto-save off) is left unsaved, unless `evenUnasked` (saving a version).
   */
  async flushOpen(evenUnasked = false): Promise<void> {
    await Promise.all([...this.views].map((v) => v.flush(evenUnasked)));
  }

  /** The page is about to be left on purpose (another notebook): the browser need not ask again. */
  leaving = false;

  /**
   * Before the page goes to another notebook: save what is open, as before, except typing that
   * waits for Save (Auto-save off), which is asked about first and never saved unasked. False: stay.
   * The typing is kept in the browser as a draft either way.
   */
  async readyToLeave(): Promise<boolean> {
    const names = [...this.views].map((v) => v.unsaved?.() ?? null).filter((n): n is string => !!n);
    if (names.length) {
      const ok = await this.dialogs.confirm({
        title: 'Leave without saving?',
        message: `“${names.join('”, “')}” ${names.length === 1 ? 'has' : 'have'} text that isn’t saved. It stays in this browser and is offered again when you open the note.`,
        confirm: 'Leave without saving',
        danger: true,
      });
      if (!ok) return false;
    } else {
      await this.flushOpen();
    }
    this.leaving = true;
    this.pending.clear();
    return true;
  }

  /** Replace the text of the note in front and save it (restoring a version). */
  restoreOpen(text: string): void {
    [...this.views].find((v) => v.focused())?.restore(text);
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
      // A question asked about another notebook's link is not one for this notebook.
      this.pending.clear();
    } catch (err) {
      this.fail(err);
    } finally {
      this.settingsDone();
    }
    this.replaceUrl = true;
    const wanted = openFromSearch(window.location.search);
    this.workspace.restore(this.settings().notebookId, wanted, layoutFromSearch(window.location.search));
    this.addressOn = true;
    this.syncUrl(this.openPath(), this.workspace.layout());
    await this.refresh();
    // Tabs from last time whose notes have gone since; a note asked for in the address stays,
    // so a broken link says so.
    const tree = this.tree();
    if (tree) {
      const files = new Set(this.files().map((f) => f.path));
      this.workspace.keepOnly((p) => p === wanted || files.has(p) || findPath(tree, p));
    }
    this.live.start();
  }

  /** A change made elsewhere: open notes follow a move, the tree is re-read, the notes are told. */
  private onHeard(heard: Heard): void {
    if (heard.kind === 'change') for (const { from, to } of heard.change.moves ?? []) this.relocate(from, to);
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

  /**
   * Open a note, or another file (a PDF, a picture), in the focused pane: in place of the tab
   * shown there, or with `newTab` in a tab of its own.
   */
  open(path: string, { replace = false, newTab = false } = {}): void {
    if (path === this.openPath()) return;
    this.replaceUrl = replace;
    if (newTab) this.workspace.openTab(path);
    else this.workspace.show(path);
  }

  /** A note or folder moved: tabs showing it (or notes in it) follow, keeping their editors. */
  private relocate(from: string, to: string): void {
    const moved = this.workspace.rename(from, to);
    if (moved.some(([old]) => old === this.openPath())) this.replaceUrl = true;
    for (const [old, now] of moved) {
      this.moves.set(old, now);
      // Every pane showing it asks in the moment after; then it is forgotten.
      setTimeout(() => this.moves.delete(old), 2_000);
    }
  }

  /** Where an open note went, if it was just renamed or moved here. */
  takeMove(from: string): string | undefined {
    return this.moves.get(from);
  }

  /** A pane saved a note: other panes showing it re-read it. */
  noteWritten(path: string, by: object): void {
    this.wrote.set({ path, by });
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

  /** A new note at a path; any folders in it that aren't there yet are made. It opens in front, or in a new tab. */
  async createAt(path: string, template = '', { newTab = false } = {}): Promise<void> {
    const note = await this.change(() => this.api.create({ path, ...(template ? { template } : { content: '' }), makeFolders: true }));
    if (note) this.open(note.path, { newTab });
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
    // An open note with typing that waits for Save, whose links would change: asked about, and
    // saved first on yes, so the change to its links is not undone by its next save.
    const unsaved = [...this.views].map((v) => v.unsavedPath?.() ?? null).filter((p): p is string => !!p);
    const question = linkQuestion(changes, folder, unsaved);
    const ok = await this.dialogs.confirm({ title: question.title, message: question.message, confirm: question.confirm });
    if (!ok) return null;
    if (question.save.length) {
      try {
        await Promise.all([...this.views].filter((v) => question.save.includes(v.unsavedPath?.() ?? '')).map((v) => v.flush(true)));
      } catch (err) {
        this.fail(err);
        return null;
      }
    }
    return true;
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
    if (note) this.relocate(from, note.path);
    this.rewroteLinks(note?.updatedLinks);
  }

  /** Rename or move a folder; an open note inside it goes with it. Links to its notes are kept right. */
  async moveFolder(from: string, to: string): Promise<void> {
    if (from === to) return;
    const updateLinks = await this.askLinks(from, to, true);
    if (updateLinks === null) return;
    const done = await this.change(() => this.api.moveFolder(from, to, updateLinks));
    if (done) this.relocate(from, to);
    this.rewroteLinks(done?.updatedLinks);
  }

  /**
   * Make a note or folder private: the server moves it to `private/` and its own path, keeping
   * links to it right (after asking, when there are any). An open note goes with it.
   */
  async makePrivate(path: string, kind: 'note' | 'folder'): Promise<void> {
    const updateLinks = await this.askLinks(path, `${PRIVATE_DIR}/${path}`, kind === 'folder');
    if (updateLinks === null) return;
    const done = await this.change(() => this.api.makePrivate(path, kind, updateLinks));
    if (done) {
      this.relocate(path, done.to);
      this.notice.set({ text: `Moved to ${done.to}. AI tools skip it now.`, tone: 'info' });
    }
    this.rewroteLinks(done?.updatedLinks);
  }

  /** Follow a `[[wikilink]]`: open its note (at its heading); for a note not made yet, offer to make it. */
  async openLink(link: { path: string; heading?: string } | { create: string }, newTab = false): Promise<void> {
    if ('create' in link) {
      // Asked under the note's header (the file is written on the answer, not on the click), naming
      // the exact place, so the folder it goes in is seen before it is made.
      this.pending.ask(link.create, noteTitle(link.create), this.settings().notebookId);
      return;
    }
    this.pendingLink.set(null);
    if (link.heading) this.pendingHeading.set({ path: link.path, heading: link.heading });
    this.open(link.path, { newTab });
  }

  async deleteNote(path: string): Promise<void> {
    const done = await this.change(async () => {
      await this.api.deleteNote(path);
      return true;
    });
    if (done) this.workspace.remove(path);
  }

  async deleteFolder(path: string): Promise<void> {
    const done = await this.change(() => this.api.deleteFolder(path));
    if (done) this.workspace.remove(path);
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
