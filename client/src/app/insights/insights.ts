import { Component, computed, effect, inject, signal } from '@angular/core';
import type { JournalStats, TreeFolder, TreeNote } from '../api/notebook-api';
import { isoDay } from '../daily/dates';
import { UnusedAttachmentsComponent } from '../files/unused-attachments';
import { NotebookService } from '../notebook.service';
import { noteHref } from '../note-link';
import { wantsNewTab } from '../workspace/new-tab';

/** How many notes "Recently edited" lists. */
const RECENT = 12;

/**
 * The sidebar's Insights view, as in the original app: what plain notes can't answer by looking at
 * them one at a time. Here: the daily-note streak and this day last year, the notes edited most
 * recently, and tidying up attachments no note uses.
 */
@Component({
  selector: 'app-insights',
  imports: [UnusedAttachmentsComponent],
  template: `
    <div class="insights">
      <section class="streak" data-testid="streak">
        <div class="big">{{ stats()?.streak?.current ?? 0 }}</div>
        <div class="streak-meta">
          <div>day streak 🔥</div>
          <div class="muted">longest {{ stats()?.streak?.longest ?? 0 }} · {{ stats()?.totalDays ?? 0 }} entries</div>
        </div>
      </section>
      @if (stats()?.thisDayLastYear; as recall) {
        @if (recall.exists) {
          <button type="button" class="recall" (click)="openDay(recall.date)" data-testid="recall">📅 This day last year — {{ recall.date }}</button>
        }
      }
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
    .streak { display: flex; align-items: center; gap: 12px; }
    .streak .big { font-size: 40px; font-weight: 700; color: var(--accent); line-height: 1; }
    .streak-meta { font-size: 13px; }
    .streak-meta .muted { margin: 0; }
    .recall { text-align: left; border: 1px solid var(--border-strong); background: var(--toolbar-bg); color: var(--text); border-radius: 6px; padding: 8px 10px; cursor: pointer; font: inherit; }
    .recall:hover { background: var(--toolbar-hover); }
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

  /** The daily notes' streak and this day last year, from the server; null until it answers. */
  readonly stats = signal<JournalStats | null>(null);

  constructor() {
    // Again whenever the notes change (a new daily note, say) or the daily folder does.
    effect((onCleanup) => {
      if (!this.notebook.tree()) return;
      this.notebook.settings();
      let live = true;
      onCleanup(() => (live = false));
      this.notebook.api.dailyStats(isoDay(new Date())).then(
        (stats) => live && this.stats.set(stats),
        () => live && this.stats.set(null),
      );
    });
  }

  /** Open a day's daily note: "this day last year". */
  openDay(day: string): void {
    void this.notebook.openDay(day);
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
