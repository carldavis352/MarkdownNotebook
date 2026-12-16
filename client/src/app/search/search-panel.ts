import { Component, computed, DestroyRef, ElementRef, inject, output, signal, viewChild } from '@angular/core';
import type { NotebookFile, SearchResult } from '../api/notebook-api';
import { fileName, KIND_ICON } from '../files/files';
import { fileHits } from './file-hits';
import { NotebookService } from '../notebook.service';
import { parentOf } from '../tree/tree-model';
import { markTerms, queryTerms, type Part } from './marks';
import { noteHref } from '../note-link';
import { wantsNewTab } from '../workspace/new-tab';

const LIMIT = 50;
/**
 * The search box at the top of the sidebar. Typing searches every note's name, title, tags and
 * text (see server/src/notes/search.ts); while there is a search, its results take the folder
 * tree's place. Escape, or clearing the box, brings the tree back.
 */
@Component({
  selector: 'app-search-panel',
  templateUrl: './search-panel.html',
  styleUrl: './search-panel.css',
})
export class SearchPanelComponent {
  private readonly notebook = inject(NotebookService);
  private readonly box = viewChild.required<ElementRef<HTMLInputElement>>('box');
  /** Whether results are showing (so the tree can step aside). */
  readonly active = output<boolean>();

  readonly query = signal('');
  readonly result = signal<SearchResult | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly openPath = this.notebook.openPath;
  /** The link to a note (used when it is opened in a new tab). */
  readonly href = noteHref;
  readonly terms = computed(() => queryTerms(this.query()));
  /** The files found too, listed under the notes. */
  readonly files = computed(() => fileHits(this.notebook.files(), this.query()));
  readonly fileName = fileName;
  icon(file: NotebookFile): string {
    return KIND_ICON[file.kind];
  }

  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: AbortController | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      if (this.timer) clearTimeout(this.timer);
      this.inFlight?.abort();
    });
  }

  focus(): void {
    this.box().nativeElement.focus();
    this.box().nativeElement.select();
  }

  /** Search for exactly this (a tag clicked in a result, say). */
  searchFor(q: string): void {
    this.box().nativeElement.value = q;
    this.typed(q, 0);
  }

  typed(q: string, delayMs = 200): void {
    this.query.set(q);
    this.active.emit(q.trim() !== '');
    if (this.timer) clearTimeout(this.timer);
    if (!q.trim()) {
      this.inFlight?.abort();
      this.result.set(null);
      this.error.set('');
      return;
    }
    this.timer = setTimeout(() => void this.run(q), delayMs);
  }

  private async run(q: string): Promise<void> {
    this.inFlight?.abort();
    const ctl = new AbortController();
    this.inFlight = ctl;
    this.busy.set(true);
    try {
      const result = await this.notebook.api.search(q, LIMIT, ctl.signal);
      if (ctl.signal.aborted) return;
      this.result.set(result);
      this.error.set('');
    } catch (err) {
      if (ctl.signal.aborted) return;
      this.error.set(err instanceof Error ? err.message : String(err));
    } finally {
      if (this.inFlight === ctl) this.busy.set(false);
    }
  }

  clear(): void {
    this.searchFor('');
    this.box().nativeElement.focus();
  }

  key(ev: KeyboardEvent): void {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      this.clear();
    } else if (ev.key === 'Enter') {
      const first = this.result()?.hits[0] ?? this.files()[0];
      if (first) this.notebook.open(first.path, { newTab: ev.ctrlKey || ev.metaKey });
    }
  }

  /** Open a result; with Ctrl or the middle button, in a new tab. */
  open(path: string, ev?: MouseEvent): void {
    if (ev?.type === 'auxclick' && ev.button !== 1) return;
    ev?.preventDefault();
    this.notebook.open(path, { newTab: !!ev && wantsNewTab(ev) });
  }

  marks(text: string): Part[] {
    return markTerms(text, this.terms());
  }

  /** Where a result is, as the original shows it: its path without `.md`. */
  folder(path: string): string {
    return path.replace(/\.md$/i, '');
  }
}
