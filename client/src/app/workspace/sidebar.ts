import { Component, signal, viewChild } from '@angular/core';
import { SearchPanelComponent } from '../search/search-panel';
import { TreeSidebarComponent } from '../tree/tree-sidebar';

/** The left side: the search box, then the folder tree (or the search results). */
@Component({
  selector: 'app-sidebar',
  imports: [SearchPanelComponent, TreeSidebarComponent],
  template: `
    <app-search-panel #search [class.grow]="searching()" (active)="searching.set($event)" />
    <app-tree-sidebar class="grow" [hidden]="searching()" />
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 0; height: 100%; }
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
