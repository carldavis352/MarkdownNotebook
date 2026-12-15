import { Component, signal, viewChild } from '@angular/core';
import { DailyBarComponent } from '../daily/daily-bar';
import { DrivePanelComponent } from '../drive/drive-panel';
import { UnusedAttachmentsComponent } from '../files/unused-attachments';
import { SearchPanelComponent } from '../search/search-panel';
import { TreeSidebarComponent } from '../tree/tree-sidebar';

/**
 * The left side: the search box, Today and the calendar, then the folder tree (or the search
 * results), and at the foot, tidying up unused attachments and Google Drive.
 */
@Component({
  selector: 'app-sidebar',
  imports: [SearchPanelComponent, DailyBarComponent, TreeSidebarComponent, UnusedAttachmentsComponent, DrivePanelComponent],
  template: `
    <app-search-panel #search [class.grow]="searching()" (active)="searching.set($event)" />
    <app-daily-bar class="daily" [hidden]="searching()" />
    <app-tree-sidebar class="grow" [hidden]="searching()" />
    <div class="tools" [hidden]="searching()">
      <app-unused-attachments />
      <app-drive-panel />
    </div>
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 0; height: 100%; }
    .daily { padding: 0.5rem 0.6rem 0; }
    .grow { flex: 1; min-height: 0; }
    .tools { border-top: 1px solid var(--border); padding: 0.15rem 0.25rem; }
    .tools > * { display: block; }
    [hidden] { display: none !important; }
  `,
})
export class SidebarComponent {
  readonly searching = signal(false);
  private readonly search = viewChild.required<SearchPanelComponent>('search');

  focusSearch(): void {
    this.search().focus();
  }
}
