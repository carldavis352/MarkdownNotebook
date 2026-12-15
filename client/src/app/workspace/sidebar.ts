import { Component, input, signal, viewChild } from '@angular/core';
import { DailyBarComponent } from '../daily/daily-bar';
import { DrivePanelComponent } from '../drive/drive-panel';
import { NotebookSwitcherComponent } from '../notebooks/notebook-switcher';
import { UnusedAttachmentsComponent } from '../files/unused-attachments';
import { SearchPanelComponent } from '../search/search-panel';
import { TreeSidebarComponent } from '../tree/tree-sidebar';

/**
 * The left side, laid out as in the original app: the notebook's name, Today and the calendar,
 * the search box, then the folder tree (or the search results), and at the foot, tidying up
 * unused attachments and Google Drive.
 */
@Component({
  selector: 'app-sidebar',
  imports: [NotebookSwitcherComponent, SearchPanelComponent, DailyBarComponent, TreeSidebarComponent, UnusedAttachmentsComponent, DrivePanelComponent],
  template: `
    <div class="nb-row" [title]="'Notebook: ' + notebookName()">
      <span class="nb-icon" aria-hidden="true">▤</span>
      <app-notebook-switcher class="nb-name" [fallbackName]="notebookName() || null" />
    </div>
    <app-daily-bar class="daily" />
    <app-search-panel #search [class.grow]="searching()" (active)="searching.set($event)" />
    <app-tree-sidebar class="grow" [hidden]="searching()" />
    <div class="tools" [hidden]="searching()">
      <app-unused-attachments />
      <app-drive-panel />
    </div>
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 0; height: 100%; }
    .nb-row {
      display: flex; align-items: center; gap: 8px; flex: none; min-height: 46px; box-sizing: border-box;
      padding: 8px 14px; border-bottom: 1px solid var(--border); font-weight: 700; font-size: 17px;
    }
    .nb-icon { color: var(--accent); font-size: 15px; }
    .nb-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .daily { padding: 10px 10px 0; }
    .grow { flex: 1; min-height: 0; }
    .tools { border-top: 1px solid var(--border); padding: 0.15rem 0.25rem; }
    .tools > * { display: block; }
    [hidden] { display: none !important; }
  `,
})
export class SidebarComponent {
  /** The notebook's name, shown at the top. */
  readonly notebookName = input('');
  readonly searching = signal(false);
  private readonly search = viewChild.required<SearchPanelComponent>('search');

  focusSearch(): void {
    this.search().focus();
  }
}
