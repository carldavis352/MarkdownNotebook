import { Component, signal, viewChild } from '@angular/core';
import { DailyBarComponent } from '../daily/daily-bar';
import { SearchPanelComponent } from '../search/search-panel';
import { TreeSidebarComponent } from '../tree/tree-sidebar';

/** The left side: the search box, Today and the calendar, then the folder tree (or the search results). */
@Component({
  selector: 'app-sidebar',
  imports: [SearchPanelComponent, DailyBarComponent, TreeSidebarComponent],
  template: `
    <app-search-panel #search [class.grow]="searching()" (active)="searching.set($event)" />
    <app-daily-bar class="daily" [hidden]="searching()" />
    <app-tree-sidebar class="grow" [hidden]="searching()" />
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 0; height: 100%; }
    .daily { padding: 0.5rem 0.6rem 0; }
    .grow { flex: 1; min-height: 0; }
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
