import { Component, computed, DestroyRef, effect, ElementRef, inject, input, signal, untracked, viewChild } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { ApiError } from '../api/notebook-api';
import { DailyNavComponent } from '../daily/daily-nav';
import { NoteEditorComponent } from '../editor/note-editor';
import { AttachService } from '../files/attach.service';
import { ACCEPTED, isNotePath } from '../files/files';
import { BacklinksComponent } from '../links/backlinks-panel';
import { BlocksViewComponent } from '../blocks/blocks-view';
import { LayoutSession } from '../blocks/layout-session';
import { copyCodeBlock } from '../markdown/clipboard';
import { renderNote } from '../markdown/markdown';
import { toggleTask } from '../markdown/tasks';
import { NotebookService } from '../notebook.service';
import { PropertiesPanelComponent } from '../properties/properties-panel';
import { noteTitle } from '../tree/tree-model';
import { touches } from '../live/live-changes';
import { localDrafts, pruneDrafts } from './drafts';
import { NoteSession, type SaveState } from './note-session';
import { linkTarget } from './links';
import { wantsNewTab } from '../workspace/new-tab';

export type ViewMode = 'blocks' | 'preview' | 'live' | 'source';
const MODE_KEY = 'markdown-notebook.view-mode';
const MODES: { id: ViewMode; label: string; hint: string }[] = [
  { id: 'blocks', label: 'Blocks', hint: 'The note as separate cards' },
  { id: 'preview', label: 'Preview', hint: 'Read the note' },
  { id: 'live', label: 'Live', hint: 'Edit, seeing the note as it will read' },
  { id: 'source', label: 'Source', hint: 'Edit the Markdown as it is in the file' },
];

const STATE_LABEL: Record<SaveState, string> = {
  saved: 'Saved',
  unsaved: 'Editing…',
  saving: 'Saving…',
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
  imports: [NoteEditorComponent, PropertiesPanelComponent, DailyNavComponent, BacklinksComponent, BlocksViewComponent],
  templateUrl: './note-view.html',
  styleUrl: './note-view.css',
  host: { '(window:keydown)': 'onKey($event)', '(window:beforeunload)': 'onLeave()' },
})
export class NoteViewComponent {
  private readonly notebook = inject(NotebookService);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly attacher = inject(AttachService);
  private readonly editor = viewChild(NoteEditorComponent);
  private readonly blocksView = viewChild(BlocksViewComponent);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  /** The note to show: the pane's tab in front. */
  readonly note = input<string | null>(null);
  /** This pane is the one being worked in. */
  readonly focused = input(true);
  readonly accepted = ACCEPTED;
  readonly uploading = computed(() => this.attacher.busy() > 0);
  /** Files are being dragged over the preview. */
  readonly dropping = signal(false);

  readonly modes = MODES;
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
  /** The note's place, as the original shows it: its path without `.md`. */
  readonly where = computed(() => (this.path() ?? '').replace(/\.md$/i, ''));
  readonly stateLabel = computed(() => STATE_LABEL[this.state()]);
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
      flush: () => this.session?.flush() ?? Promise.resolve(),
      restore: (text) => this.replaceText(text),
      focused: () => untracked(this.focused),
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
      void this.session?.flush();
      this.session?.dispose();
      this.layout()?.dispose();
    });
  }

  private async show(path: string | null): Promise<void> {
    const current = this.session;
    if (current && current.path === path) return;
    // Renamed or moved from the sidebar: same note, same editor.
    if (current && path && this.notebook.takeMove(current.path) === path) {
      current.moved(path);
      this.layout()?.moved(path);
      this.path.set(path);
      return;
    }
    const load = ++this.loads;
    if (current) {
      await current.flush();
      current.dispose();
      this.session = null;
    }
    this.layout()?.dispose();
    this.layout.set(null);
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
        },
        {
          state: (state, message) => {
            this.state.set(state);
            this.message.set(message ?? '');
          },
          replaced: (text) => {
            this.text.set(text);
            this.editorText.set(text);
            this.editorRevision.update((n) => n + 1);
          },
        },
        undefined,
        notebookId ? localDrafts(notebookId) : undefined,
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

  setMode(mode: ViewMode): void {
    this.editorText.set(this.text());
    this.mode.set(mode);
    localStorage.setItem(MODE_KEY, mode);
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
    if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && ev.key.toLowerCase() === 's') {
      ev.preventDefault();
      this.saveNow();
    }
  }

  onLeave(): void {
    // The draft stays in the browser in case the last save can't finish.
    this.session?.writeDraft();
    // `keepalive` lets the last save finish after the page has gone.
    if (this.session?.dirty) void this.session.flush(true);
  }
}

function readMode(): ViewMode {
  const saved = localStorage.getItem(MODE_KEY);
  return MODES.some((m) => m.id === saved) ? (saved as ViewMode) : 'live';
}
