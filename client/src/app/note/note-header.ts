import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import type { Backlink, Template } from '../api/notebook-api';
import type { TemplateMode } from './apply-template';
import { DailyNavComponent } from '../daily/daily-nav';
import { copyText } from '../markdown/clipboard';
import { NotebookService } from '../notebook.service';
import { noteTitle } from '../tree/tree-model';
import { wantsNewTab } from '../workspace/new-tab';
import { HeaderPrefs } from './header-prefs';
import { frontmatterText, lineCount, PROPS_FOLD_LINES, textProperty } from './header-text';

export type ViewMode = 'blocks' | 'preview' | 'live' | 'source';

export const MODES: { id: ViewMode; label: string; hint: string }[] = [
  { id: 'blocks', label: 'Blocks', hint: 'Blocks — the note as separate cards' },
  { id: 'preview', label: 'Preview', hint: 'Preview — read the note' },
  { id: 'live', label: 'Live', hint: 'Live — write in the whole note, formatted as you type' },
  { id: 'source', label: 'Source', hint: 'Source — the raw Markdown file' },
];

/**
 * The header above an open note, as the original app has it. The first line: ▾ to fold the header
 * to that line, the note's name, its place in the notebook, ⧉ Copy path, its title and `theme`
 * properties. Under it: the frontmatter exactly as written (a click opens Source), the notes that
 * link here, and the tools.
 */
@Component({
  selector: 'app-note-header',
  imports: [DailyNavComponent],
  templateUrl: './note-header.html',
  styleUrl: './note-header.css',
})
export class NoteHeaderComponent {
  private readonly notebook = inject(NotebookService);
  readonly prefs = inject(HeaderPrefs);

  readonly path = input.required<string>();
  /** The note's whole text, as typed. */
  readonly text = input.required<string>();
  readonly mode = input.required<ViewMode>();
  readonly freeform = input(false);
  readonly uploading = input(false);
  /** Saving now, or why the note is not saved: shown beside the name; '' when all is well. */
  readonly status = input('');
  readonly statusBad = input(false);
  /** There is typing not saved yet (Save is on offer when Auto-save is off). */
  readonly dirty = input(false);
  readonly canUndo = input(false);
  readonly canRedo = input(false);
  readonly stepping = input(false);
  /** The notebook's templates, for ⧉ Template (shown only when there are some). */
  readonly templates = input<readonly Template[]>([]);
  readonly templateBusy = input(false);
  /** Version history keeps this note, so ↶ can bring back what a template replaced. */
  readonly undoable = input(false);

  readonly modeChange = output<ViewMode>();
  readonly addBlock = output<void>();
  readonly toggleFreeform = output<void>();
  readonly attach = output<void>();
  readonly save = output<void>();
  readonly undo = output<void>();
  readonly redo = output<void>();
  readonly applyTemplate = output<{ name: string; mode: TemplateMode }>();

  readonly modes = MODES;
  readonly folded = this.prefs.folded;
  readonly title = computed(() => noteTitle(this.path()));
  /** The note's place, as the original shows it: its path without `.md`. */
  readonly where = computed(() => this.path().replace(/\.md$/i, ''));
  readonly subname = computed(() => textProperty(this.text(), 'title'));
  readonly theme = computed(() => textProperty(this.text(), 'theme'));

  readonly frontmatter = computed(() => frontmatterText(this.text()));
  readonly propsLines = computed(() => lineCount(this.frontmatter()));
  readonly propsFoldable = computed(() => this.propsLines() > PROPS_FOLD_LINES);
  readonly propsExpanded = signal(false);
  readonly propsClipped = computed(() => this.propsFoldable() && !this.propsExpanded());

  /** Where the note is on the server's disk, for Copy path; null until known. */
  readonly fullPath = signal<string | null>(null);
  readonly copied = signal(false);
  readonly backlinks = signal<Backlink[]>([]);
  private asked = 0;

  constructor() {
    effect(() => {
      const path = this.path();
      untracked(() => {
        // Another note: its frontmatter starts folded again.
        this.propsExpanded.set(false);
        this.fullPath.set(null);
        this.copied.set(false);
        this.closeTemplates();
        void this.loadFullPath(path);
      });
    });
    // The notes that link here, asked again whenever the tree is re-read.
    effect(() => {
      const path = this.path();
      this.notebook.tree();
      untracked(() => void this.loadBacklinks(path));
    });
  }

  private async loadFullPath(path: string): Promise<void> {
    try {
      const { path: full } = await this.notebook.api.fullPath(path, 'note');
      if (this.path() === path) this.fullPath.set(full);
    } catch {
      // Not there yet, or the server is away: Copy path asks again when pressed.
    }
  }

  private async loadBacklinks(path: string): Promise<void> {
    const ask = ++this.asked;
    try {
      const links = await this.notebook.api.backlinks(path);
      if (ask === this.asked) this.backlinks.set(links);
    } catch {
      if (ask === this.asked) this.backlinks.set([]);
    }
  }

  setAutoSave(ev: Event): void {
    const on = (ev.target as HTMLInputElement).checked;
    this.prefs.setAutoSave(on);
    // Turned on: what is waiting is saved now.
    if (on && this.dirty()) this.save.emit();
  }

  toggleFold(): void {
    const folded = !this.folded();
    this.prefs.setFolded(folded);
    // A question left open would come back half-asked on unfolding.
    if (folded) this.closeTemplates();
  }

  // ---- ⧉ Template: apply one of the notebook's templates to this note ----

  readonly templateOpen = signal(false);
  /** The template's name; '' is none chosen yet. */
  readonly chosen = signal('');
  /** Replace asks first, in the bar. */
  readonly confirmingReplace = signal(false);

  toggleTemplates(): void {
    if (this.templateOpen()) this.closeTemplates();
    else this.templateOpen.set(true);
  }

  pickTemplate(name: string): void {
    this.chosen.set(name);
    this.confirmingReplace.set(false);
  }

  apply(mode: TemplateMode): void {
    const name = this.chosen();
    if (!name) return;
    this.applyTemplate.emit({ name, mode });
    this.closeTemplates();
  }

  closeTemplates(): void {
    this.templateOpen.set(false);
    this.confirmingReplace.set(false);
    this.chosen.set('');
  }

  toggleProps(): void {
    this.propsExpanded.set(!this.propsExpanded());
  }

  toggleProperties(): void {
    this.prefs.setPropertiesOpen(!this.prefs.propertiesOpen());
  }

  /** The frontmatter strip is the shortest way to Source, where frontmatter is edited as written. */
  openSource(): void {
    this.modeChange.emit('source');
  }

  /** Copy the note's full path on the server: what to hand a program running there. */
  async copyPath(): Promise<void> {
    const path = this.path();
    let full = this.fullPath();
    if (!full) {
      await this.loadFullPath(path);
      full = this.fullPath();
    }
    if (!full || !(await copyText(full))) {
      this.notebook.fail(new Error('Could not copy the path.'));
      return;
    }
    this.copied.set(true);
    setTimeout(() => this.copied.set(false), 1500);
  }

  linkTitle(link: Backlink): string {
    return noteTitle(link.path);
  }

  /** Open a note that links here; with Ctrl or the middle button, in a new tab. */
  openBacklink(path: string, ev: MouseEvent): void {
    if (ev.type === 'auxclick' && ev.button !== 1) return;
    ev.preventDefault();
    this.notebook.open(path, { newTab: wantsNewTab(ev) });
  }
}
