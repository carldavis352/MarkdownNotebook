import { Component, computed, inject, input, signal } from '@angular/core';
import { fileName, isNotePath } from '../files/files';
import { noteTitle } from '../tree/tree-model';
import { MAX_PANES, type Pane } from './layout';
import { WorkspaceService } from './workspace.service';

/** The tab being dragged, if any: drag data can't be read until the drop. */
let dragging: { pane: number; tab: number } | null = null;

/**
 * A pane's tabs, and the buttons to split the editor area or close the pane.
 *
 * Mouse: click a tab to show it, middle-click or × to close it, drag it along the strip (or to
 * the other pane's strip) to move it. Keyboard: the strip is one stop for Tab; the arrow keys,
 * Home and End go along it, Delete closes the tab, and Shift with an arrow moves it.
 */
@Component({
  selector: 'app-tab-strip',
  host: { '[attr.data-pane]': 'index()' },
  template: `
    <div class="tabs" role="tablist" [attr.aria-label]="label()" (dragover)="dragOver($event)" (dragleave)="insertAt.set(null)" (drop)="drop($event)">
      @for (tab of pane().tabs; track tab; let i = $index) {
        <div
          class="tab"
          role="tab"
          draggable="true"
          [class.active]="i === pane().active"
          [class.insert]="insertAt() === i"
          [attr.aria-selected]="i === pane().active"
          [attr.tabindex]="i === pane().active ? 0 : -1"
          [title]="tab"
          data-testid="tab"
          (click)="ws.activate(index(), i)"
          (mousedown)="middleDown($event)"
          (auxclick)="middleClose(i, $event)"
          (keydown)="key(i, $event)"
          (dragstart)="dragStart(i, $event)"
          (dragend)="dragEnd()"
        >
          <span class="name">{{ title(tab) }}</span>
          <button type="button" class="x" tabindex="-1" [attr.aria-label]="'Close ' + title(tab)" title="Close (Ctrl+W)" (click)="close(i, $event)">✕</button>
        </div>
      }
      <span class="end" [class.insert]="insertAt() === pane().tabs.length"></span>
    </div>
    <div class="tools">
      @if (panes() < max) {
        <button type="button" title="Split right: show a second pane beside this one" aria-label="Split right" data-testid="split-right" (click)="ws.split('row')">◫</button>
        <button type="button" class="down" title="Split down: show a second pane below this one" aria-label="Split down" data-testid="split-down" (click)="ws.split('column')">◫</button>
      } @else {
        <button type="button" title="Close this pane (its tabs move to the other pane)" aria-label="Close this pane" data-testid="close-pane" (click)="ws.closePane(index())">⊟</button>
      }
    </div>
  `,
  styles: `
    /* The original app's tab strip: rounded tabs on the page colour, the one in front raised. */
    :host { display: flex; align-items: flex-end; gap: 2px; padding: 6px 6px 0; background: var(--bg); border-bottom: 1px solid var(--border); min-width: 0; }
    .tabs { display: flex; flex: 1; min-width: 0; overflow-x: auto; scrollbar-width: none; }
    .tab {
      display: flex; align-items: center; gap: 4px; flex: 0 1 190px; min-width: 84px; box-sizing: border-box;
      padding: 6px 6px 6px 12px; border-radius: 8px 8px 0 0; border-left: 2px solid transparent;
      color: var(--text-muted); font-size: 13px; cursor: pointer; user-select: none;
    }
    .tab:hover { background: var(--hover); }
    .tab.active { background: var(--bg-sidebar); color: var(--text); }
    .tab:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
    .tab.insert, .end.insert { border-left-color: var(--accent); }
    .end { flex: none; width: 0.5rem; align-self: stretch; border-left: 2px solid transparent; }
    .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .x { flex: none; border: 0; background: none; color: inherit; padding: 2px 5px; font-size: 13px; line-height: 1; border-radius: 4px; visibility: hidden; }
    .tab:hover .x, .tab.active .x, .tab:focus-within .x { visibility: visible; }
    .x:hover { background: var(--toolbar-hover); color: var(--text); }
    .tools { display: flex; gap: 2px; padding-bottom: 2px; }
    .tools button { border: 0; background: none; color: var(--text-muted); padding: 5px 8px; font-size: 14px; border-radius: 4px; }
    .tools button:hover { color: var(--text); background: var(--toolbar-hover); }
    .tools .down { transform: rotate(90deg); }
  `,
})
export class TabStripComponent {
  readonly ws = inject(WorkspaceService);
  readonly pane = input.required<Pane>();
  readonly index = input.required<number>();
  readonly panes = input.required<number>();
  readonly max = MAX_PANES;
  readonly insertAt = signal<number | null>(null);
  readonly label = computed(() => (this.panes() > 1 ? `Tabs in pane ${this.index() + 1}` : 'Open notes'));

  title(path: string): string {
    return isNotePath(path) ? noteTitle(path) : fileName(path);
  }

  close(tab: number, ev: Event): void {
    ev.preventDefault();
    ev.stopPropagation();
    this.ws.close(this.index(), tab);
  }

  /** The middle button closes a tab; without this it would start the browser's scrolling. */
  middleDown(ev: MouseEvent): void {
    if (ev.button === 1) ev.preventDefault();
  }

  middleClose(tab: number, ev: MouseEvent): void {
    if (ev.button === 1) this.close(tab, ev);
  }

  key(tab: number, ev: KeyboardEvent): void {
    const count = this.pane().tabs.length;
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, Home: -count, End: count };
    if (ev.key === 'Delete') {
      this.close(tab, ev);
      this.focusActive();
      return;
    }
    if (!(ev.key in step) || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    ev.preventDefault();
    const to = Math.max(0, Math.min(count - 1, tab + step[ev.key]!));
    if (ev.shiftKey) this.ws.move({ pane: this.index(), tab }, { pane: this.index(), index: to > tab ? to + 1 : to });
    else this.ws.activate(this.index(), to);
    this.focusActive();
  }

  /** After the tabs are drawn again, put the keyboard on the one shown. */
  private focusActive(): void {
    setTimeout(() => document.querySelector<HTMLElement>(`app-tab-strip[data-pane="${this.index()}"] .tab.active`)?.focus());
  }

  dragStart(tab: number, ev: DragEvent): void {
    dragging = { pane: this.index(), tab };
    ev.dataTransfer?.setData('text/plain', this.pane().tabs[tab] ?? '');
    if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move';
  }

  dragEnd(): void {
    dragging = null;
    this.insertAt.set(null);
  }

  dragOver(ev: DragEvent): void {
    if (!dragging) return;
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
    const tabs = Array.from((ev.currentTarget as HTMLElement).querySelectorAll('.tab'));
    const at = tabs.findIndex((el) => {
      const box = el.getBoundingClientRect();
      return ev.clientX < box.left + box.width / 2;
    });
    this.insertAt.set(at < 0 ? tabs.length : at);
  }

  drop(ev: DragEvent): void {
    const from = dragging;
    const at = this.insertAt();
    this.dragEnd();
    if (!from) return;
    ev.preventDefault();
    this.ws.move(from, { pane: this.index(), index: at ?? this.pane().tabs.length });
  }
}
