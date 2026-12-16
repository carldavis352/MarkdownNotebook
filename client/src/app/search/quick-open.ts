import { Component, computed, effect, ElementRef, inject, signal, untracked, viewChild } from '@angular/core';
import { NotebookService } from '../notebook.service';
import { parentOf } from '../tree/tree-model';
import { KIND_ICON } from '../files/files';
import { allFiles, allNotes, createPath, rank, score, type Findable } from './finder';
import { markTerms, type Part } from './marks';

/** As many as the original listed. */
const LIMIT = 30;

/**
 * Find or create a note by name (Ctrl+O or Ctrl+P). Type part of a name: the best matches are
 * listed, and Enter opens the one chosen. When no note has exactly that name, the last choice
 * makes it (Shift+Enter makes it at once; Ctrl+Enter opens the choice in a new tab). Files that
 * are not notes (PDFs, pictures, text) are found by name too, and open in a tab of their own; a name with a slash, such as `Recipes/Bread`, is a
 * path from the top of the notebook, and a bare name goes in the open note's folder.
 */
@Component({
  selector: 'app-quick-open',
  template: `
    <dialog #box class="finder" aria-label="Find or create a note" (cancel)="$event.preventDefault(); close()" (click)="backdrop($event)">
      <input
        #field
        type="text"
        placeholder="Find or create a note…"
        aria-label="Note name"
        role="combobox"
        aria-controls="finder-list"
        [attr.aria-activedescendant]="'finder-' + active()"
        autocomplete="off"
        spellcheck="false"
        (input)="typed(field.value)"
        (keydown)="key($event)"
      />
      <ul id="finder-list" role="listbox" data-testid="quick-open">
        @for (n of results(); track n.path; let i = $index) {
          <li [id]="'finder-' + i" role="option" [attr.aria-selected]="i === active()" [class.on]="i === active()" (mousemove)="active.set(i)" (click)="choose(i, $event.ctrlKey || $event.metaKey)">
            <span class="icon" aria-hidden="true">{{ icon(n) }}</span>
            <span class="name">
              @for (part of marks(n.title || n.name); track $index) {@if (part.hit) {<mark>{{ part.text }}</mark>} @else {<span>{{ part.text }}</span>}}
            </span>
            <span class="where">{{ folder(n.path) }}</span>
          </li>
        }
        @if (target(); as t) {
          <li [id]="'finder-' + results().length" role="option" class="create" [attr.aria-selected]="active() === results().length" [class.on]="active() === results().length" (mousemove)="active.set(results().length)" (click)="create($event.ctrlKey || $event.metaKey)">
            <span class="icon" aria-hidden="true">＋</span>
            <span class="name">Create “{{ label(t) }}”</span>
            <span class="where">{{ folder(t) || 'Top of the notebook' }}</span>
          </li>
        }
        @if (!results().length && !target()) {
          <li class="empty">Type a name to find a note, or to make one.</li>
        }
      </ul>
      <p class="hint">
        <span><kbd>↑</kbd><kbd>↓</kbd> choose</span><span><kbd>Enter</kbd> open</span><span><kbd>Ctrl</kbd>+<kbd>Enter</kbd> new tab</span><span><kbd>Shift</kbd>+<kbd>Enter</kbd> create</span><span><kbd>Esc</kbd> close</span>
      </p>
    </dialog>
  `,
  styleUrl: './quick-open.css',
})
export class QuickOpenComponent {
  readonly notebook = inject(NotebookService);
  private readonly box = viewChild.required<ElementRef<HTMLDialogElement>>('box');
  private readonly field = viewChild<ElementRef<HTMLInputElement>>('field');

  readonly query = signal('');
  readonly active = signal(0);
  private readonly notes = computed(() => [...allNotes(this.notebook.tree()), ...allFiles(this.notebook.files())]);
  readonly results = computed(() => rank(this.notes(), this.query(), LIMIT));
  /** Where a new note would be made, unless a note already has exactly that name. */
  readonly target = computed(() => {
    const q = this.query();
    const open = this.notebook.openPath();
    // Beside the note in front; a file in front (a PDF, say) is no place for notes.
    const path = createPath(q, open && /\.md$/i.test(open) ? parentOf(open) : '');
    if (!path) return null;
    const lower = path.toLowerCase();
    const exact = this.results().some((n: Findable) => !n.file && (n.path.toLowerCase() === lower || (!q.includes('/') && score(n, q) === 100)));
    return exact ? null : path;
  });

  constructor() {
    effect(() => {
      const show = this.notebook.finderOpen();
      const box = this.box().nativeElement;
      untracked(() => {
        if (!show) {
          if (box.open) box.close();
          return;
        }
        if (!box.open) box.showModal();
        this.field()?.nativeElement.focus();
      });
    });
  }

  typed(q: string): void {
    this.query.set(q);
    this.active.set(0);
  }

  key(ev: KeyboardEvent): void {
    const count = this.results().length + (this.target() ? 1 : 0);
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (count) this.active.set((this.active() + (ev.key === 'ArrowDown' ? 1 : count - 1)) % count);
      // The list scrolls to keep the choice in sight.
      setTimeout(() => document.getElementById(`finder-${this.active()}`)?.scrollIntoView?.({ block: 'nearest' }));
    } else if (ev.key === 'Enter' && !ev.isComposing) {
      ev.preventDefault();
      if (ev.shiftKey) void this.create(ev.ctrlKey || ev.metaKey);
      else this.choose(this.active(), ev.ctrlKey || ev.metaKey);
    }
  }

  choose(i: number, newTab = false): void {
    const note = this.results()[i];
    if (note) {
      this.notebook.open(note.path, { newTab });
      this.close();
    } else if (i === this.results().length) void this.create(newTab);
  }

  /** Make the note typed: in front, or (Ctrl) in a new tab. */
  async create(newTab = false): Promise<void> {
    const path = this.target();
    if (!path) return;
    this.close();
    await this.notebook.createAt(path, '', { newTab });
  }

  /** Closed and emptied at once, so nothing typed into the next search is lost. */
  close(): void {
    this.notebook.finderOpen.set(false);
    const box = this.box().nativeElement;
    if (box.open) box.close();
    const field = this.field()?.nativeElement;
    if (field) field.value = '';
    this.query.set('');
    this.active.set(0);
  }

  /** A click on the dimmed page around the box closes it. */
  backdrop(ev: MouseEvent): void {
    if (ev.target === this.box().nativeElement) this.close();
  }

  marks(name: string): Part[] {
    return markTerms(name, this.query().trim() ? [this.query().trim().toLowerCase()] : []);
  }

  icon(item: Findable): string {
    return item.file ? KIND_ICON[item.file] : '📝';
  }

  folder(path: string): string {
    return parentOf(path);
  }

  label(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '');
  }
}
