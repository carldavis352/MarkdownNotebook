import { Component, computed, inject, output, signal } from '@angular/core';
import type { TreeFolder, TreeNote } from '../api/notebook-api';
import { UnusedAttachmentsComponent } from '../files/unused-attachments';
import { NotebookService } from '../notebook.service';
import { noteHref } from '../note-link';
import { wantsNewTab } from '../workspace/new-tab';

/** How many notes "Recently edited" lists. */
const RECENT = 12;

/**
 * The sidebar's Insights view, as in the original app: what plain notes can't answer by looking at
 * them one at a time. Chips that filter the notes (★ Starred, and each tag), which hand over to the
 * search in the Notes tab; tidying up attachments no note uses; and the notes edited most recently.
 */
@Component({
  selector: 'app-insights',
  imports: [UnusedAttachmentsComponent],
  template: `
    <div class="insights">
      <section class="filters" aria-label="Filter the notes" data-testid="filters">
        <button type="button" class="chip" title="Notes with starred: true" data-testid="starred-chip" (click)="filter.emit('is:starred')">★ Starred</button>
        @for (t of tags(); track t.tag) {
          <button type="button" class="chip" [title]="t.count + (t.count === 1 ? ' note' : ' notes')" data-testid="tag-chip" (click)="filter.emit('tag:' + t.tag)">#{{ t.tag }}</button>
        }
      </section>
      <section data-testid="attachments">
        <h4>Attachments</h4>
        <p class="muted">Nothing is ever deleted on its own. This lists the files no note uses; deleting them is a second, separate click.</p>
        <app-unused-attachments />
      </section>
      <section data-testid="recent">
        <h4>Recently edited</h4>
        @if (recent().length) {
          <ul class="recent">
            @for (n of recent(); track n.path) {
              <li>
                <a [href]="href(n.path)" (click)="open(n.path, $event)" (auxclick)="open(n.path, $event)">
                  <span class="name">{{ label(n) }}</span>
                  <span class="where">{{ place(n.path) }}</span>
                </a>
              </li>
            }
          </ul>
        } @else {
          <p class="muted">Nothing yet.</p>
        }
      </section>
    </div>
  `,
  styles: `
    :host { display: block; height: 100%; overflow: auto; background: var(--bg-sidebar); color: var(--text); }
    .insights { padding: 12px; display: flex; flex-direction: column; gap: 16px; }
    h4 { margin: 0 0 6px; font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--text-secondary); }
    .muted { margin: 0 0 6px; color: var(--text-faint); font-size: 12px; }
    .filters { display: flex; flex-wrap: wrap; gap: 6px; }
    .chip {
      border: 1px solid var(--border-strong); background: var(--chip-bg); color: var(--text);
      border-radius: 999px; padding: 4px 10px; font-size: 12px; cursor: pointer;
    }
    .chip:hover { background: var(--hover); border-color: var(--accent); }
    ul { list-style: none; margin: 0; padding: 0; }
    .recent li { border-bottom: 1px solid var(--border); }
    .recent a { display: flex; align-items: baseline; gap: 8px; padding: 6px 4px; color: var(--text); text-decoration: none; }
    .recent a:hover { background: var(--hover); }
    .name { font-weight: 600; font-size: 13px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .where { margin-left: auto; flex: none; max-width: 55%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; color: var(--accent); background: var(--count-bg); border-radius: 8px; padding: 0 6px; }
  `,
})
export class InsightsComponent {
  private readonly notebook = inject(NotebookService);
  /** A chip was clicked: search the notes for this (`is:starred`, `tag:garden`). */
  readonly filter = output<string>();
  /** Every tag in the notebook, A to Z, with how many notes have it. */
  readonly tags = signal<{ tag: string; count: number }[]>([]);

  constructor() {
    void this.loadTags();
  }

  /** Read the tags again (the view is made each time the tab is opened). */
  async loadTags(): Promise<void> {
    try {
      const tags = await this.notebook.api.tags();
      this.tags.set([...tags].sort((a, b) => a.tag.localeCompare(b.tag, undefined, { sensitivity: 'base' })));
    } catch {
      // The chips are a shortcut to the search: without them, search still works.
    }
  }

  readonly recent = computed(() => {
    const notes: TreeNote[] = [];
    const walk = (folder: TreeFolder) => {
      for (const c of folder.children) {
        if (c.type === 'folder') walk(c);
        else notes.push(c);
      }
    };
    const tree = this.notebook.tree();
    if (tree) walk(tree);
    return notes.sort((a, b) => b.modifiedMs - a.modifiedMs).slice(0, RECENT);
  });

  readonly href = noteHref;

  /** A note as the tree shows it: its title, when the tree has one, else its name. */
  label(note: TreeNote): string {
    return ('title' in note && typeof note.title === 'string' && note.title) || note.name;
  }

  /** Where a note is, as the original shows it: its path without `.md`. */
  place(path: string): string {
    return path.replace(/\.md$/i, '');
  }

  open(path: string, ev: MouseEvent): void {
    if (ev.type === 'auxclick' && ev.button !== 1) return;
    ev.preventDefault();
    this.notebook.open(path, { newTab: wantsNewTab(ev) });
  }
}
