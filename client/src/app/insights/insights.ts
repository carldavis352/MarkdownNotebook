import { Component, computed, inject } from '@angular/core';
import type { TreeFolder, TreeNote } from '../api/notebook-api';
import { UnusedAttachmentsComponent } from '../files/unused-attachments';
import { NotebookService } from '../notebook.service';
import { noteHref } from '../note-link';
import { wantsNewTab } from '../workspace/new-tab';

/** How many notes "Recently edited" lists. */
const RECENT = 12;

/**
 * The sidebar's Insights view, as in the original app: what plain notes can't answer by looking at
 * them one at a time. Here: the notes edited most recently, and tidying up attachments no note uses.
 */
@Component({
  selector: 'app-insights',
  imports: [UnusedAttachmentsComponent],
  template: `
    <div class="insights">
      <section data-testid="recent">
        <h4>Recently edited</h4>
        @if (recent().length) {
          <ul class="recent">
            @for (n of recent(); track n.path) {
              <li>
                <a [href]="href(n.path)" (click)="open(n.path, $event)" (auxclick)="open(n.path, $event)">
                  <span class="name">{{ n.name }}</span>
                  <span class="where">{{ place(n.path) }}</span>
                </a>
              </li>
            }
          </ul>
        } @else {
          <p class="muted">No notes yet.</p>
        }
      </section>
      <section data-testid="attachments">
        <h4>Attachments</h4>
        <p class="muted">Nothing is ever deleted on its own. This lists the files no note uses; deleting them is a second, separate click.</p>
        <app-unused-attachments />
      </section>
    </div>
  `,
  styles: `
    :host { display: block; height: 100%; overflow: auto; background: var(--bg-sidebar); color: var(--text); }
    .insights { padding: 12px; display: flex; flex-direction: column; gap: 16px; }
    h4 { margin: 0 0 6px; font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--text-secondary); }
    .muted { margin: 0 0 6px; color: var(--text-faint); font-size: 12px; }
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

  /** Where a note is: its folder, or the top of the notebook. */
  place(path: string): string {
    const at = path.lastIndexOf('/');
    return at < 0 ? 'top' : path.slice(0, at);
  }

  open(path: string, ev: MouseEvent): void {
    if (ev.type === 'auxclick' && ev.button !== 1) return;
    ev.preventDefault();
    this.notebook.open(path, { newTab: wantsNewTab(ev) });
  }
}
