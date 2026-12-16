import { Component, computed, inject, input, signal } from '@angular/core';
import { fileName, isNotePath } from '../files/files';
import { NotebookService } from '../notebook.service';
import { findNode, noteTitle } from '../tree/tree-model';
import { MAX_PANES, type Pane } from './layout';
import { WorkspaceService } from './workspace.service';

/**
 * A pane's tabs, as in the original app: ＋ opens a new tab, ◫ a new pane to the right.
 *
 * Mouse: click a tab to show it, middle-click or × to close it, drag it along the strip or to
 * another pane's strip to move it (or onto a pane's edge, for a pane of its own). A note dragged
 * from the tree onto a strip opens in a new tab there. Keyboard: the strip is one stop for Tab; the arrow keys,
 * Home and End go along it, Delete closes the tab, and Shift with an arrow moves it.
 */
@Component({
  selector: 'app-tab-strip',
  host: { '[attr.data-pane]': 'index()' },
  template: `
    <div class="tabs" role="tablist" [attr.aria-label]="label()" (dragover)="dragOver($event)" (dragleave)="insertAt.set(null)" (drop)="drop($event)">
      @for (tab of pane().tabs; track tab.id; let i = $index) {
        <div
          class="tab"
          role="tab"
          draggable="true"
          [class.active]="i === pane().active"
          [class.insert]="insertAt() === i"
          [attr.aria-selected]="i === pane().active"
          [attr.tabindex]="i === pane().active ? 0 : -1"
          [title]="tab.path ?? 'New tab'"
          data-testid="tab"
          (click)="ws.activate(index(), i)"
          (mousedown)="middleDown($event)"
          (auxclick)="middleClose(i, $event)"
          (keydown)="key(i, $event)"
          (dragstart)="dragStart(i, $event)"
          (dragend)="dragEnd()"
        >
          <span class="name">{{ title(tab.path) }}</span>
          <button type="button" class="x" tabindex="-1" [attr.aria-label]="'Close ' + title(tab.path)" title="Close (Ctrl+W)" data-testid="tab-close" (click)="close(i, $event)">✕</button>
        </div>
      }
      <span class="end" [class.insert]="insertAt() === pane().tabs.length"></span>
    </div>
    <button type="button" class="tool" title="New tab" aria-label="New tab" data-testid="tab-new" (click)="ws.newTab(index())">＋</button>
    <span class="gap"></span>
    @if (panes() < max) {
      <button type="button" class="tool" title="Split right" aria-label="Split right" data-testid="split-right" (click)="ws.split(index())">◫</button>
    }
  `,
  styles: `
    /* The original app's tab strip: rounded tabs on the page colour, the one in front raised. */
    :host { display: flex; align-items: flex-end; gap: 2px; padding: 6px 6px 0; background: var(--bg); border-bottom: 1px solid var(--border); min-width: 0; }
    .tabs { display: flex; flex: 0 1 auto; min-width: 0; overflow-x: auto; scrollbar-width: none; }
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
    .tool { flex: none; border: 0; background: none; color: var(--text-muted); padding: 5px 8px; margin-bottom: 2px; font: inherit; font-size: 13px; border-radius: 4px; }
    .tool:hover { color: var(--text); background: var(--toolbar-hover); }
    .gap { flex: 1; }
    @media (max-width: 720px) {
      .tab { min-height: 44px; }
      .x { visibility: visible; min-width: 32px; min-height: 40px; }
      .tool { min-width: 40px; min-height: 44px; }
    }
  `,
})
export class TabStripComponent {
  readonly ws = inject(WorkspaceService);
  private readonly notebook = inject(NotebookService);
  readonly pane = input.required<Pane>();
  readonly index = input.required<number>();
  readonly panes = input.required<number>();
  readonly max = MAX_PANES;
  readonly insertAt = signal<number | null>(null);
  readonly label = computed(() => (this.panes() > 1 ? `Tabs in pane ${this.index() + 1}` : 'Open notes'));

  /** A tab's name: its note's title (or file name), the file's name, or "New tab". */
  title(path: string | null): string {
    if (path === null) return 'New tab';
    if (!isNotePath(path)) return fileName(path);
    const tree = this.notebook.tree();
    const node = tree ? findNode(tree, path) : null;
    const title = node && 'title' in node && typeof node.title === 'string' ? node.title : '';
    return title || noteTitle(path);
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
    ev.dataTransfer?.setData('text/plain', this.pane().tabs[tab]?.path ?? '');
    if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move';
    const drag = { tab: { pane: this.index(), tab } };
    // A moment later: changing the page during dragstart cancels the drag in Chrome.
    setTimeout(() => this.ws.drag.set(drag));
  }

  dragEnd(): void {
    this.ws.drag.set(null);
    this.insertAt.set(null);
  }

  dragOver(ev: DragEvent): void {
    if (!this.ws.drag()) return;
    ev.stopPropagation();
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
    const drag = this.ws.drag();
    const at = this.insertAt();
    this.dragEnd();
    if (!drag) return;
    ev.preventDefault();
    ev.stopPropagation();
    this.ws.dropInto(drag, this.index(), at ?? this.pane().tabs.length);
  }
}
