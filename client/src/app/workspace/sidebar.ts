import { Component, computed, inject, input, signal, viewChild } from '@angular/core';
import { DailyBarComponent } from '../daily/daily-bar';
import { DrivePanelComponent } from '../drive/drive-panel';
import { HistoryHealthService, historyStopped } from '../history/history-health';
import { InsightsComponent } from '../insights/insights';
import { NotebookSwitcherComponent } from '../notebooks/notebook-switcher';
import { SearchPanelComponent } from '../search/search-panel';
import { UiPrefsService } from '../settings/ui-prefs.service';
import { TreeSidebarComponent } from '../tree/tree-sidebar';

/**
 * The sidebar, laid out as in the original app: the notebook's name; the Notes and Insights tabs
 * with the icon buttons (« hide, ⇄ other side, ☾/☀ light or dark, ◈ Google Drive); a warning when
 * version history has stopped; then Today, the calendar and the search box over the folder tree
 * (or the search results), or the Insights view.
 */
@Component({
  selector: 'app-sidebar',
  imports: [NotebookSwitcherComponent, SearchPanelComponent, DailyBarComponent, TreeSidebarComponent, DrivePanelComponent, InsightsComponent],
  template: `
    <div class="nb-row" [title]="'Notebook: ' + notebookName()">
      <span class="nb-icon" aria-hidden="true">▤</span>
      <app-notebook-switcher class="nb-name" [fallbackName]="notebookName() || null" />
    </div>
    <nav class="tabs" aria-label="Sidebar">
      <button type="button" class="tab" [class.active]="view() === 'tree'" [attr.aria-pressed]="view() === 'tree'" data-testid="tab-tree" (click)="view.set('tree')">Notes</button>
      <button type="button" class="tab" [class.active]="view() === 'insights'" [attr.aria-pressed]="view() === 'insights'" data-testid="tab-insights" (click)="view.set('insights')">Insights</button>
      <button type="button" class="icon-btn" title="Hide the menu (Ctrl+\\)" aria-label="Hide the menu" data-testid="sidebar-hide" (click)="prefs.setSidebarHidden(true)">
        {{ prefs.sidebarSide() === 'left' ? '«' : '»' }}
      </button>
      <button
        type="button"
        class="icon-btn"
        [title]="prefs.sidebarSide() === 'left' ? 'Move the sidebar to the right' : 'Move the sidebar to the left'"
        [attr.aria-label]="prefs.sidebarSide() === 'left' ? 'Move the sidebar to the right' : 'Move the sidebar to the left'"
        data-testid="sidebar-side-toggle"
        (click)="prefs.setSidebarSide(prefs.sidebarSide() === 'left' ? 'right' : 'left')"
      >
        ⇄
      </button>
      <button
        type="button"
        class="icon-btn"
        [title]="prefs.dark() ? 'Switch to light mode' : 'Switch to dark mode'"
        [attr.aria-label]="prefs.dark() ? 'Switch to light mode' : 'Switch to dark mode'"
        data-testid="theme-toggle"
        (click)="prefs.toggleDark()"
      >
        {{ prefs.dark() ? '☀' : '☾' }}
      </button>
      @if (driveOn()) {
        <button
          type="button"
          class="icon-btn"
          [class.attention]="driveAttention()"
          [title]="'Google Drive: ' + driveLabel()"
          [attr.aria-label]="driveAttention() ? 'Google Drive sync needs attention' : 'Google Drive sync'"
          data-testid="drive-toggle"
          (click)="drive()?.show()"
        >
          {{ driveAttention() ? '◈!' : '◈' }}
        </button>
      }
    </nav>
    @if (historyStopped()) {
      <p class="history-warning" role="status" data-testid="history-warning">
        <strong>Version history is not running.</strong>
        {{ history.status()?.message }}
      </p>
    }
    <div class="notes" [hidden]="view() !== 'tree'">
      <app-daily-bar class="daily" />
      <app-search-panel #search [class.grow]="searching()" (active)="searching.set($event)" />
      <app-tree-sidebar class="grow" [hidden]="searching()" />
    </div>
    @if (view() === 'insights') {
      <app-insights class="grow" (filter)="filterNotes($event)" />
    }
    <app-drive-panel class="drive" />
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 0; height: 100%; }
    .nb-row {
      display: flex; align-items: center; gap: 8px; flex: none; min-height: 46px; box-sizing: border-box;
      padding: 8px 14px; border-bottom: 1px solid var(--border); font-weight: 700; font-size: 17px;
    }
    .nb-icon { color: var(--accent); font-size: 15px; }
    /* No overflow: hidden here: the notebook menu opens below it (the name itself is cut short in the switcher). */
    .nb-name { min-width: 0; }
    /* The original's tab row: two tabs that share the width, then the icon buttons. */
    .tabs { display: flex; flex: none; border-bottom: 1px solid var(--border); }
    .tab {
      flex: 1; border: 0; border-radius: 0; background: transparent; padding: 10px; font-size: 13px;
      color: var(--text-secondary); border-bottom: 2px solid transparent;
    }
    .tab:hover { background: transparent; color: var(--text); }
    .tab.active { color: var(--accent); font-weight: 600; border-bottom-color: var(--accent); }
    .icon-btn { border: 0; border-radius: 0; background: transparent; color: var(--text-secondary); font-size: 15px; padding: 0 12px; }
    .icon-btn:hover { color: var(--accent); background: transparent; }
    .icon-btn.attention { color: var(--warn); }
    /* Loud and rare: it shows only when the versions the notebook relies on are not being saved. */
    .history-warning {
      flex: none; margin: 0; padding: 8px 10px; font-size: 12px; line-height: 1.45;
      color: var(--text); background: var(--danger-bg); border-bottom: 1px solid var(--border); overflow-wrap: anywhere;
    }
    .history-warning strong { display: block; color: var(--danger); }
    .notes { display: flex; flex-direction: column; flex: 1; min-height: 0; }
    .daily { padding: 10px 10px 0; }
    .grow { flex: 1; min-height: 0; }
    /* Drive opens from ◈ in the tab row, as in the original; its own button is not shown. */
    .drive { display: contents; }
    .drive ::ng-deep > .open { display: none; }
    [hidden] { display: none !important; }
    /* On a phone the sidebar is a drawer: hiding it and choosing its side mean nothing there. */
    @media (max-width: 720px) {
      [data-testid='sidebar-hide'], [data-testid='sidebar-side-toggle'] { display: none; }
      .icon-btn { min-width: 44px; min-height: 44px; }
    }
  `,
})
export class SidebarComponent {
  readonly prefs = inject(UiPrefsService);
  readonly history = inject(HistoryHealthService);
  /** The notebook's name, shown at the top. */
  readonly notebookName = input('');
  readonly view = signal<'tree' | 'insights'>('tree');
  readonly searching = signal(false);
  readonly historyStopped = computed(() => historyStopped(this.history.status()));
  private readonly search = viewChild.required<SearchPanelComponent>('search');
  readonly drive = viewChild(DrivePanelComponent);
  readonly driveOn = computed(() => {
    const s = this.drive()?.status();
    return !!s && s.state !== 'off';
  });
  /** The state of the sync in a word or two, for ◈'s tooltip: synced, syncing…, needs attention. */
  readonly driveLabel = computed(() => {
    const d = this.drive();
    const s = d?.status();
    return d && s ? d.label(s) : '';
  });
  readonly driveAttention = computed(() => {
    const d = this.drive();
    const s = d?.status();
    return !!d && !!s && d.attention(s);
  });

  constructor() {
    this.history.start();
  }

  /** A chip in Insights: back to the Notes tab, showing the notes it picks. */
  filterNotes(query: string): void {
    this.view.set('tree');
    this.search().searchFor(query);
  }

  focusSearch(): void {
    this.view.set('tree');
    setTimeout(() => this.search().focus());
  }
}
