import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import type { Backlink } from '../api/notebook-api';
import { NotebookService } from '../notebook.service';
import { noteHref } from '../note-link';
import { wantsNewTab } from '../workspace/new-tab';
import { noteTitle, parentOf } from '../tree/tree-model';

const OPEN_KEY = 'markdown-notebook.backlinks-open';

/**
 * Below a note: the notes that link to it (with `[[its name]]` or a Markdown link), each with the
 * line its link is on. Asked again when the note changes and whenever the tree is re-read.
 */
@Component({
  selector: 'app-backlinks',
  template: `
    <section class="backlinks" data-testid="backlinks" aria-labelledby="backlinks-title">
      <button type="button" id="backlinks-title" class="head" [attr.aria-expanded]="open()" (click)="toggle()">
        <span class="chevron" [class.down]="open()" aria-hidden="true">›</span>
        Linked from {{ links() === null ? '' : links()!.length === 1 ? '1 note' : links()!.length + ' notes' }}
      </button>
      @if (open()) {
        @if (links(); as list) {
          @if (list.length === 0) {
            <p class="none">No other note links here yet. Link to it with <code>[[{{ name() }}]]</code>.</p>
          }
          <ul>
            @for (b of list; track b.path) {
              <li>
                <a [href]="href(b.path)" (click)="go(b.path, $event)" (auxclick)="go(b.path, $event)">
                  <span class="title">{{ title(b.path) }}</span>
                  @if (folder(b.path); as f) {
                    <span class="folder">{{ f }}</span>
                  }
                </a>
                <p class="snippet">{{ b.snippet }}</p>
              </li>
            }
          </ul>
        }
      }
    </section>
  `,
  styles: `
    .backlinks { max-width: var(--note-width, 46rem); margin: 0 auto; padding: 0.5rem 2rem 3rem; border-top: 1px solid var(--border); }
    .head { border: 0; background: none; padding: 0.4rem 0; font-size: 0.9rem; font-weight: 600; color: var(--text-secondary); display: flex; align-items: center; gap: 0.4rem; }
    .chevron { display: inline-block; transition: transform 0.1s; }
    .chevron.down { transform: rotate(90deg); }
    ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.5rem; }
    li { border: 1px solid var(--border); border-radius: 6px; padding: 0.5rem 0.75rem; background: var(--surface); }
    a { color: var(--accent); text-decoration: none; display: flex; gap: 0.5rem; align-items: baseline; }
    a:hover .title { text-decoration: underline; }
    .title { font-weight: 600; }
    .folder { color: var(--text-secondary); font-size: 0.8rem; }
    .snippet { margin: 0.25rem 0 0; color: var(--text-secondary); font-size: 0.85rem; overflow-wrap: anywhere; }
    .none { color: var(--text-secondary); font-size: 0.9rem; margin: 0.25rem 0; }
  `,
})
export class BacklinksComponent {
  private readonly notebook = inject(NotebookService);
  readonly path = input.required<string>();
  readonly links = signal<Backlink[] | null>(null);
  readonly open = signal(localStorage.getItem(OPEN_KEY) !== 'false');
  readonly href = noteHref;
  readonly title = noteTitle;
  readonly folder = parentOf;
  readonly name = () => noteTitle(this.path());
  private asked = 0;

  constructor() {
    effect(() => {
      const path = this.path();
      this.notebook.tree();
      untracked(() => void this.load(path));
    });
  }

  private async load(path: string): Promise<void> {
    const ask = ++this.asked;
    try {
      const links = await this.notebook.api.backlinks(path);
      if (ask === this.asked) this.links.set(links);
    } catch {
      if (ask === this.asked) this.links.set([]);
    }
  }

  toggle(): void {
    this.open.set(!this.open());
    localStorage.setItem(OPEN_KEY, String(this.open()));
  }

  /** Open a linking note; with Ctrl or the middle button, in a new tab. */
  go(path: string, ev: MouseEvent): void {
    if (ev.type === 'auxclick' && ev.button !== 1) return;
    ev.preventDefault();
    this.notebook.open(path, { newTab: wantsNewTab(ev) });
  }
}
