import { Component, computed, effect, inject, output, signal } from '@angular/core';
import type { JournalStats, TreeFolder, TreeNote } from '../api/notebook-api';
import { isoDay } from '../daily/dates';
import { UnusedAttachmentsComponent } from '../files/unused-attachments';
import { NotebookService } from '../notebook.service';
import { noteHref } from '../note-link';
import { wantsNewTab } from '../workspace/new-tab';

/** How many notes "Recently edited" lists. */
const RECENT = 12;
/** How many tag chips show before "Show all": the most used ones. */
export const TAG_CHIPS = 100;

/** The search for a tag, quoted when it has spaces in it; null for one a search can't name (with a `"`). */
export function tagQuery(tag: string): string | null {
  if (tag.includes('"')) return null;
  return /\s/.test(tag) ? `tag:"${tag}"` : `tag:${tag}`;
}

/** The chips to show: the `max` most used tags (all with `all`), A to Z, leaving out any a search can't name. */
export function tagChips(tags: readonly { tag: string; count: number }[], all: boolean, max = TAG_CHIPS): { tag: string; count: number; query: string }[] {
  const usable = tags.flatMap((t) => {
    const query = tagQuery(t.tag);
    return query === null ? [] : [{ ...t, query }];
  });
  const shown = all ? usable : [...usable].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)).slice(0, max);
  return shown.sort((a, b) => a.tag.localeCompare(b.tag, undefined, { sensitivity: 'base' }));
}

/**
 * The sidebar's Insights view, as in the original app: what plain notes can't answer by looking at
 * them one at a time. The daily-note streak and this day last year; chips that filter the notes
 * (★ Starred, and each tag), which hand over to the search in the Notes tab; tidying up attachments no note uses; and the notes edited most recently,
 * each with its folder and, when it has one, its `theme`.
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
          <button type="button" class="recall" (click)="openRecall(recall.path)" data-testid="recall">📅 This day last year — {{ recall.date }}</button>
        }
      }
      <section class="filters" aria-label="Filter the notes" data-testid="filters">
        <button type="button" class="chip" title="Notes with starred: true" data-testid="starred-chip" (click)="filter.emit('is:starred')">★ Starred</button>
        @for (t of chips(); track t.tag) {
          <button type="button" class="chip" [title]="t.count + (t.count === 1 ? ' note' : ' notes')" data-testid="tag-chip" (click)="filter.emit(t.query)">#{{ t.tag }}</button>
        }
        @if (!allTags() && tags().length > chips().length) {
          <button type="button" class="chip more" data-testid="all-tags" (click)="allTags.set(true)">Show all {{ tags().length }}</button>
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
                  @if (n.theme) {
                    <span class="theme" [title]="n.theme" data-testid="recent-theme">{{ n.theme }}</span>
                  }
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
    .streak { display: flex; align-items: center; gap: 12px; }
    .streak .big { font-size: 40px; font-weight: 700; color: var(--accent); line-height: 1; }
    .streak-meta { font-size: 13px; }
    .streak-meta .muted { margin: 0; }
    .recall { text-align: left; border: 1px solid var(--border-strong); background: var(--toolbar-bg); color: var(--text); border-radius: 6px; padding: 8px 10px; cursor: pointer; font: inherit; }
    .recall:hover { background: var(--toolbar-hover); }
    .filters { display: flex; flex-wrap: wrap; gap: 6px; }
    .chip {
      border: 1px solid var(--border-strong); background: var(--chip-bg); color: var(--text);
      border-radius: 999px; padding: 4px 10px; font-size: 12px; cursor: pointer;
    }
    .chip:hover { background: var(--hover); border-color: var(--accent); }
    .chip.more { background: none; border-style: dashed; color: var(--text-secondary); }
    ul { list-style: none; margin: 0; padding: 0; }
    .recent li { border-bottom: 1px solid var(--border); }
    .recent a { display: flex; align-items: baseline; gap: 8px; padding: 6px 4px; color: var(--text); text-decoration: none; }
    .recent a:hover { background: var(--hover); }
    .name { font-weight: 600; font-size: 13px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .theme { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: var(--text-muted); font-style: italic; }
    .where { flex: none; max-width: 55%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; color: var(--accent); background: var(--count-bg); border-radius: 8px; padding: 0 6px; }
  `,
})
export class InsightsComponent {
  private readonly notebook = inject(NotebookService);
  /** A chip was clicked: search the notes for this (`is:starred`, `tag:garden`). */
  readonly filter = output<string>();
  /** Every tag in the notebook, with how many notes have it. */
  readonly tags = signal<{ tag: string; count: number }[]>([]);
  /** Every tag's chip, not only the most used. */
  readonly allTags = signal(false);
  readonly chips = computed(() => tagChips(this.tags(), this.allTags()));

  /** The daily notes' streak and this day last year, from the server; null until it answers. */
  readonly stats = signal<JournalStats | null>(null);

  constructor() {
    void this.loadTags();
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
  /** That day's note: the daily note, or another note with that date. */
  openRecall(path: string): void {
    this.notebook.open(path);
  }

  /** Read the tags again (the view is made each time the tab is opened). */
  async loadTags(): Promise<void> {
    try {
      const tags = await this.notebook.api.tags();
      this.tags.set(tags);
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
