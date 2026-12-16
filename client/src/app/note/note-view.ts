import { Component, computed, DestroyRef, effect, ElementRef, inject, input, signal, untracked, viewChild } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { ApiError } from '../api/notebook-api';
import { NoteEditorComponent } from '../editor/note-editor';
import { AttachService } from '../files/attach.service';
import { isNotePath } from '../files/files';
import { BacklinksComponent } from '../links/backlinks-panel';
import { BlocksViewComponent } from '../blocks/blocks-view';
import { LayoutSession } from '../blocks/layout-session';
import { copyCodeBlock } from '../markdown/clipboard';
import { renderNote } from '../markdown/markdown';
import { toggleTask } from '../markdown/tasks';
import { NotebookService } from '../notebook.service';
import { PropertiesPanelComponent } from '../properties/properties-panel';
import { touches } from '../live/live-changes';
import { localDrafts, pruneDrafts } from './drafts';
import { NoteSession, type SaveState } from './note-session';
import { HeaderPrefs } from './header-prefs';
import { linkTarget } from './links';
import { MODES, NoteHeaderComponent, type ViewMode } from './note-header';
import { wantsNewTab } from '../workspace/new-tab';
import { front } from '../workspace/layout';
import { VersionSteps } from './version-steps';
import { applyTemplate, type TemplateMode } from './apply-template';
import { stepKeyFor } from './step-keys';
import { noteTitle } from '../tree/tree-model';

const MODE_KEY = 'markdown-notebook.view-mode';

/** Shown beside the note's name when the note could not be saved. */
const STATE_LABEL: Record<SaveState, string> = {
  saved: '',
  unsaved: '',
  saving: '',
  conflict: 'Not saved',
  error: 'Not saved',
  gone: 'Not saved',
};

/**
 * A note open in a pane: a header with its place and the mode buttons, then the note itself. Each
 * pane has one, showing its tab in front.
 */
@Component({
  selector: 'app-note-view',
  imports: [NoteEditorComponent, PropertiesPanelComponent, NoteHeaderComponent, BacklinksComponent, BlocksViewComponent],
  templateUrl: './note-view.html',
  styleUrl: './note-view.css',
  host: { '(window:keydown)': 'onKey($event)', '(window:beforeunload)': 'onLeave($event)' },
})
export class NoteViewComponent {
  readonly notebook = inject(NotebookService);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly attacher = inject(AttachService);
  private readonly editor = viewChild(NoteEditorComponent);
  private readonly blocksView = viewChild(BlocksViewComponent);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  /** The note to show: its tab's. */
  readonly note = input<string | null>(null);
  /** Its tab is in front of the pane being worked in. */
  readonly focused = input(true);
  /** Its tab's id (see workspace/layout.ts), to tell when the tab closes or shows another note. */
  readonly tab = input(-1);
  readonly uploading = computed(() => this.attacher.busy() > 0);
  /** Files are being dragged over the preview. */
  readonly dropping = signal(false);

  private readonly prefs = inject(HeaderPrefs);
  readonly propertiesOpen = this.prefs.propertiesOpen;
  readonly autoSave = this.prefs.autoSave;
  /** Typing not saved yet. */
  readonly dirty = signal(false);
  readonly templates = this.notebook.templates;
  readonly templateBusy = signal(false);
  /** ↶ and ↷: the note's saved versions. */
  readonly steps = new VersionSteps(this.notebook.api);
  /** Closing this note's tab with unsaved text waits for Keep editing or Close without saving. */
  readonly leaving = signal<{ go: () => void } | null>(null);
  readonly mode = signal<ViewMode>(readMode());
  readonly path = signal<string | null>(null);
  /** The text as typed; the preview draws it. */
  readonly text = signal('');
  /** The text handed to the editor: set on opening, reloading and switching mode, not on typing. */
  readonly editorText = signal('');
  /** Counts replacements, so the editor takes even text it was given before (a reload, a restored version). */
  readonly editorRevision = signal(0);
  readonly state = signal<SaveState>('saved');
  readonly message = signal('');
  readonly loading = signal(false);
  readonly loadError = signal('');

  readonly title = computed(() => noteTitle(this.path() ?? ''));
  readonly statusLabel = computed(() => STATE_LABEL[this.state()]);
  readonly statusBad = computed(() => ['conflict', 'error', 'gone'].includes(this.state()));
  readonly html = computed<SafeHtml>(() =>
    // renderNote sanitizes with DOMPurify; Angular's own sanitizer would also strip the checkboxes.
    this.sanitizer.bypassSecurityTrustHtml(
      this.mode() === 'preview'
        ? renderNote(this.text(), { note: this.path() ?? '', files: this.notebook.fileIndex(), notes: this.notebook.noteIndex() })
        : '',
    ),
  );

  private session: NoteSession | null = null;
  /** Where the note's blocks sit on its freeform board (Blocks view). */
  readonly layout = signal<LayoutSession | null>(null);
  readonly freeform = computed(() => this.layout()?.layout().view === 'freeform');
  private loads = 0;

  constructor() {
    const unregister = this.notebook.register({
      // With Auto-save off, typing is saved only when asked (Save), or with a version of everything.
      flush: (evenUnasked) => (this.session && (evenUnasked || this.autoSave()) ? this.session.flush() : Promise.resolve()),
      restore: (text) => this.replaceText(text),
      focused: () => untracked(this.focused),
      unsaved: () => (this.session?.dirty && !this.autoSave() ? this.title() : null),
      unsavedPath: () => (this.session?.dirty && !this.autoSave() ? this.session.path : null),
      holdLeave: (next, go) => {
        const session = this.session;
        if (!session || !session.dirty || this.autoSave()) return false;
        const tab = next.panes.flatMap((p) => p.tabs).find((t) => t.id === this.tab());
        if (tab?.path === session.path) return false;
        if (tab?.path) {
          // Another note asked for in this tab: as in the original, it opens in a new tab instead,
          // and this one keeps its tab and its unsaved text.
          this.notebook.workspace.openTab(tab.path);
          return true;
        }
        // Its tab closes: ask first, with the tab in front so the question shows.
        const now = this.notebook.workspace.layout();
        const pane = now.panes.findIndex((p) => p.tabs.some((t) => t.id === this.tab()));
        if (pane >= 0 && front(now.panes[pane]!).id !== this.tab()) {
          this.notebook.workspace.activate(pane, now.panes[pane]!.tabs.findIndex((t) => t.id === this.tab()));
        }
        this.leaving.set({ go });
        return true;
      },
    });
    pruneDrafts();
    effect(() => {
      // A file that is not a note opens in the file view instead.
      const open = this.note();
      const path = open && isNotePath(open) ? open : null;
      untracked(() => void this.show(path));
    });
    // Changed in another tab or another program: show the new text, or say it conflicts.
    effect(() => {
      const heard = this.notebook.heard()?.heard;
      untracked(() => {
        const session = this.session;
        // Not while it is being moved to the path another tab gave it.
        if (!heard || !session || this.note() !== session.path) return;
        if (heard.kind === 'everything' || touches(heard.change, session.path)) void session.check();
      });
    });
    // Saved from another pane showing the same note: show the new text, or say it conflicts.
    effect(() => {
      const wrote = this.notebook.wrote();
      untracked(() => {
        const session = this.session;
        if (wrote && session && wrote.by !== this && wrote.path === session.path) void session.check();
      });
    });
    // Links in this note were changed on disk (another note was renamed): show the file's text.
    effect(() => {
      const { paths } = this.notebook.rewritten();
      untracked(() => {
        if (this.session && paths.has(this.session.path)) void this.session.reload().catch((err: unknown) => this.notebook.fail(err));
      });
    });
    // Opened from [[Note#Heading]]: show that heading once the note is there.
    effect(() => {
      const want = this.notebook.pendingHeading();
      const ready = !this.loading() && this.path() === want?.path && this.focused();
      this.mode();
      if (want && ready) untracked(() => setTimeout(() => this.showHeading(want.heading), 50));
    });
    inject(DestroyRef).onDestroy(() => {
      unregister();
      // With Auto-save off, unsaved text stays in the browser as a draft, offered again next time.
      if (this.autoSave()) void this.session?.flush();
      this.session?.dispose();
      this.layout()?.dispose();
      this.steps.dispose();
    });
  }

  private async show(path: string | null): Promise<void> {
    const current = this.session;
    if (current && current.path === path) return;
    // Renamed or moved from the sidebar: same note, same editor.
    if (current && path && this.notebook.takeMove(current.path) === path) {
      current.moved(path);
      this.layout()?.moved(path);
      this.steps.moved(path);
      this.path.set(path);
      return;
    }
    const load = ++this.loads;
    this.leaving.set(null);
    // A "Create it at …?" from the note being left is not a question any more.
    if (this.focused()) this.notebook.pendingLink.set(null);
    this.steps.dispose();
    if (current) {
      // With Auto-save off, unsaved text is never saved unasked: its tab asked first (see
      // holdLeave); left anyway (the note was deleted, say), it is kept in the browser as a draft.
      if (this.autoSave()) await current.flush();
      current.dispose();
      this.session = null;
      this.dirty.set(false);
    }
    this.layout()?.dispose();
    this.layout.set(null);
    // Source is for the note it was opened on: another note opens the usual way.
    if (this.mode() === 'source' && path) this.mode.set(readMode());
    this.path.set(path);
    this.loadError.set('');
    if (!path) return;
    this.loading.set(true);
    try {
      const note = await this.notebook.api.read(path);
      await this.notebook.settingsReady;
      if (load !== this.loads) return;
      const notebookId = this.notebook.settings().notebookId;
      const api = this.notebook.api;
      this.session = new NoteSession(
        note,
        {
          read: (p) => api.read(p),
          save: async (...args: Parameters<typeof api.save>) => {
            const saved = await api.save(...args);
            this.notebook.noteWritten(saved.path, this);
            return saved;
          },
          saveBlock: async (...args: Parameters<typeof api.saveBlock>) => {
            const saved = await api.saveBlock(...args);
            this.notebook.noteWritten(saved.path, this);
            return saved;
          },
        },
        {
          state: (state, message) => {
            this.state.set(state);
            this.message.set(message ?? '');
            this.dirty.set(this.session?.dirty ?? false);
            // Changed other than by ↶ ↷: those start again from the note as it is now.
            if (state === 'saved') this.steps.reset();
          },
          replaced: (text) => {
            this.text.set(text);
            this.editorText.set(text);
            this.editorRevision.update((n) => n + 1);
          },
          // Other blocks changed elsewhere (Blocks view): the cards show it, an open editor stays.
          merged: (text) => {
            // At once, so typing before the next redraw goes into the merged text, not the old one.
            this.blocksView()?.merged(text);
            this.text.set(text);
            this.editorText.set(text);
          },
        },
        undefined,
        notebookId ? localDrafts(notebookId) : undefined,
        () => this.autoSave(),
        () => this.mode() === 'blocks',
      );
      const layout = new LayoutSession(path, api);
      this.layout.set(layout);
      void layout.load();
      this.text.set(note.content);
      this.editorText.set(note.content);
      this.state.set('saved');
      this.message.set('');
      // Text typed here before a reload, that never reached the file.
      this.session.restoreDraft();
      void this.steps.load(path);
    } catch (err) {
      if (load !== this.loads) return;
      this.loadError.set(err instanceof ApiError && err.code === 'NOT_FOUND' ? 'This note is not there any more.' : err instanceof Error ? err.message : String(err));
    } finally {
      if (load === this.loads) this.loading.set(false);
    }
  }

  /** Scroll to the heading whose text is `heading` (any case). */
  private showHeading(heading: string): void {
    this.notebook.pendingHeading.set(null);
    const want = heading.trim().toLowerCase();
    if (this.mode() === 'preview' || this.mode() === 'blocks') {
      const found = Array.from(this.host.nativeElement.querySelectorAll<HTMLElement>(':is([data-testid=preview], [data-testid=blocks]) :is(h1, h2, h3, h4, h5, h6)')).find((h) => h.textContent?.trim().toLowerCase() === want);
      found?.scrollIntoView({ block: 'start' });
      return;
    }
    const text = this.text();
    let at = 0;
    for (const line of text.split('\n')) {
      const m = /^#{1,6}[ \t]+(.*?)[ \t#]*\r?$/.exec(line);
      if (m && m[1]!.trim().toLowerCase() === want) {
        this.editor()?.goTo(at);
        return;
      }
      at += line.length + 1;
    }
  }

  findNote(): void {
    this.notebook.finderOpen.set(true);
  }

  /** Blocks, Preview or Live is remembered, so notes keep opening the way they are read; Source is not. */
  setMode(mode: ViewMode): void {
    this.editorText.set(this.text());
    this.mode.set(mode);
    if (mode !== 'source') localStorage.setItem(MODE_KEY, mode);
  }

  edited(text: string): void {
    this.text.set(text);
    this.session?.edit(text);
  }

  /** The text changed from outside the editor (the properties panel): show it, and save it now. */
  replaceText(text: string): void {
    this.editorText.set(text);
    this.editorRevision.update((n) => n + 1);
    this.edited(text);
    this.saveNow();
  }

  saveNow(): void {
    void this.session?.saveNow();
  }

  /** ↶ (1) or ↷ (-1): the note's previous or next saved version becomes its text, saved. */
  step(delta: 1 | -1): void {
    const session = this.session;
    if (!session || session.dirty) return;
    void this.steps.step(delta, (text) => session.replaceAndSave(text)).catch((err: unknown) => this.notebook.fail(err));
  }

  /**
   * ⧉ Template: the template, filled in for this note, added to it (`append`) or written over it
   * (`replace`), and saved at once. Saved like typing, with the hash of the text it replaces, so a
   * change made elsewhere meanwhile is never overwritten. Not with unsaved typing (the button waits).
   */
  async applyTemplate(name: string, mode: TemplateMode): Promise<void> {
    const session = this.session;
    if (!session || session.dirty || this.templateBusy()) return;
    this.templateBusy.set(true);
    try {
      const { content: template } = await this.notebook.api.fillTemplate(name, session.path);
      if (this.session !== session || session.dirty) return;
      const next = applyTemplate(session.text, template, mode);
      // A template with nothing the note lacks changes nothing.
      if (next !== session.text) await session.replaceAndSave(next);
    } catch (err) {
      this.notebook.fail(err);
    } finally {
      this.templateBusy.set(false);
    }
  }

  /** Closing a tab with unsaved text, answered Close without saving: drop the typing, then close. */
  discardAndLeave(): void {
    const ask = this.leaving();
    this.leaving.set(null);
    this.session?.discard();
    if (ask && !this.session?.dirty) ask.go();
  }

  keepMine(): void {
    void this.session?.keepMine();
  }

  reload(): void {
    void this.session?.reload().catch((err: unknown) => this.notebook.fail(err));
  }

  /** Files chosen with the Attach button. */
  async attachChosen(input: HTMLInputElement): Promise<void> {
    const files = Array.from(input.files ?? []);
    input.value = '';
    await this.attachFiles(files);
  }

  /**
   * Attach files to the open note: where the cursor is when editing; at the end of the note in
   * Preview, which has no cursor.
   */
  async attachFiles(files: File[]): Promise<void> {
    const path = this.path();
    if (!files.length || !path) return;
    const markdown = await this.attacher.attach(files, path);
    if (!markdown || this.path() !== path) return;
    const editor = this.editor();
    if (this.mode() !== 'preview' && editor) {
      editor.insert(markdown);
      return;
    }
    const text = this.text();
    const sep = text === '' || text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n';
    this.replaceText(`${text}${sep}${markdown}\n`);
  }

  previewDragOver(ev: DragEvent): void {
    if (!ev.dataTransfer?.types.includes('Files')) return;
    ev.preventDefault();
    this.dropping.set(true);
  }

  previewDrop(ev: DragEvent): void {
    this.dropping.set(false);
    const files = Array.from(ev.dataTransfer?.files ?? []);
    if (!files.length) return;
    ev.preventDefault();
    void this.attachFiles(files);
  }

  /** ⠿ Freeform / ☰ Column, in the Blocks view: saved at once, for this note only. */
  toggleFreeform(): void {
    const layout = this.layout();
    if (!layout) return;
    layout.change({ ...layout.layout(), view: this.freeform() ? 'column' : 'freeform' }, true);
  }

  /** ＋ Add block, in the Blocks view. */
  addBlock(): void {
    this.blocksView()?.add();
  }

  /** Clicks in the preview: tick a task, copy a code block, follow a link (Ctrl or the middle button: in a new tab). */
  previewClick(ev: MouseEvent): void {
    const target = ev.target as HTMLElement;
    if (ev.type === 'auxclick' && (ev.button !== 1 || !target.closest('a'))) return;
    const newTab = wantsNewTab(ev);
    if (copyCodeBlock(target)) return;
    if (ev.type === 'click' && target instanceof HTMLInputElement && target.dataset['task'] !== undefined) {
      // The box shows what the file says: the click changes the file, and the box follows.
      ev.preventDefault();
      const next = toggleTask(this.text(), Number(target.dataset['task']));
      if (next !== this.text()) {
        this.edited(next);
        this.saveNow();
      }
      return;
    }
    const link = target.closest('a');
    // A file the app found (its data-file is set after sanitizing, never by the note).
    const file = link?.getAttribute('data-file');
    if (file) {
      ev.preventDefault();
      this.notebook.open(file, { newTab });
      return;
    }
    // A [[wikilink]]: its note (data-note), or one not made yet (data-new). Both are set after
    // sanitizing, never by the note's own HTML.
    const note = link?.getAttribute('data-note');
    const created = link?.getAttribute('data-new');
    if (note || created) {
      ev.preventDefault();
      void this.notebook.openLink(note ? { path: note, heading: link?.getAttribute('data-heading') ?? '' } : { create: created! }, newTab);
      return;
    }
    const href = link?.getAttribute('href');
    if (href && !/^(https?:|mailto:)/i.test(href)) {
      ev.preventDefault();
      this.openLink(href, newTab);
    }
  }

  openLink(href: string, newTab = false): void {
    const target = linkTarget(href, this.path() ?? '');
    if (target.kind === 'web') window.open(target.url, '_blank', 'noopener,noreferrer');
    else if (target.kind === 'note') this.notebook.open(target.path, { newTab });
    else {
      // A link to a picture or a PDF in the notebook opens it in the file view.
      const file = this.notebook.fileIndex().link(href, this.path() ?? '');
      if (file && this.notebook.fileIndex().get(file)) this.notebook.open(file, { newTab });
    }
  }

  onKey(ev: KeyboardEvent): void {
    if (!(ev.ctrlKey || ev.metaKey) || ev.altKey || !this.focused()) return;
    const key = ev.key.toLowerCase();
    if (key === 's') {
      ev.preventDefault();
      this.saveNow();
      return;
    }
    // Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y step through saved versions, but only outside anything typed
    // in (a block's editor, Live, Source, a property), which keeps its own undo for typing.
    const redo = key === 'y' || (key === 'z' && ev.shiftKey);
    if (key !== 'z' && !redo) return;
    if (this.mode() !== 'blocks' && this.mode() !== 'preview') return;
    if (!stepKeyFor(ev.target, this.host.nativeElement.querySelector('.page'), document, this.notebook.historyOpen())) return;
    ev.preventDefault();
    this.step(redo ? -1 : 1);
  }

  onLeave(ev?: BeforeUnloadEvent): void {
    // The draft stays in the browser in case the last save can't finish.
    this.session?.writeDraft();
    if (!this.session?.dirty) return;
    if (this.autoSave()) {
      // `keepalive` lets the last save finish after the page has gone.
      void this.session.flush(true);
    } else if (ev && !this.notebook.leaving) {
      // Not saved, by choice: the browser asks whether to leave (the draft is kept either way).
      ev.preventDefault();
      ev.returnValue = '';
    }
  }
}

/** How a note opens: as it was last read (Blocks, Preview or Live), at first as blocks, as in the original. */
function readMode(): ViewMode {
  const saved = localStorage.getItem(MODE_KEY);
  return saved !== 'source' && MODES.some((m) => m.id === saved) ? (saved as ViewMode) : 'blocks';
}
