import { Component, computed, DestroyRef, ElementRef, inject } from '@angular/core';
import { FileViewComponent } from '../files/file-view';
import { isNotePath } from '../files/files';
import { NoteViewComponent } from '../note/note-view';
import { shown, type Pane } from './layout';
import { TabStripComponent } from './tab-strip';
import { WorkspaceService } from './workspace.service';

/** How far one arrow key moves the divider. */
const STEP = 0.05;

/**
 * The editor area: one pane, or two side by side or one above the other with a divider to drag
 * between them. Each pane has its tabs and shows the one in front: a note, or another file.
 *
 * Shortcuts: Ctrl+W closes the tab in front and Ctrl+Tab (with Shift: backwards) goes round the
 * tabs, where the browser lets the page have those keys (most keep them for their own tabs);
 * Alt+W and Alt+PageDown / Alt+PageUp always work.
 */
@Component({
  selector: 'app-workspace',
  imports: [TabStripComponent, NoteViewComponent, FileViewComponent],
  template: `
    <div class="panes" [class.column]="layout().split === 'column'" [class.split]="layout().panes.length > 1" [style.--first]="first()" [style.--second]="second()">
      @for (pane of layout().panes; track pane.id; let i = $index) {
        @if (i > 0) {
          <div
            class="divider"
            role="separator"
            tabindex="0"
            [attr.aria-orientation]="layout().split === 'column' ? 'horizontal' : 'vertical'"
            aria-label="Resize the panes"
            aria-valuemin="15"
            aria-valuemax="85"
            [attr.aria-valuenow]="percent()"
            title="Drag to resize (or use the arrow keys)"
            data-testid="pane-divider"
            (pointerdown)="resizeStart($event)"
            (pointermove)="resizeMove($event)"
            (pointerup)="resizeEnd($event)"
            (pointercancel)="resizeEnd($event)"
            (keydown)="resizeKey($event)"
          ></div>
        }
        <section class="pane" [class.focused]="i === layout().focus" [attr.aria-label]="layout().panes.length > 1 ? 'Pane ' + (i + 1) : null" data-testid="pane" (pointerdown)="ws.focus(i)" (focusin)="ws.focus(i)">
          <app-tab-strip [pane]="pane" [index]="i" [panes]="layout().panes.length" />
          @if (fileShown(pane); as file) {
            <app-file-view class="view" [path]="file" />
          } @else {
            <app-note-view class="view" [note]="noteShown(pane)" [pane]="pane.id" [focused]="i === layout().focus" />
          }
        </section>
      }
    </div>
  `,
  styles: `
    :host { display: block; min-height: 0; height: 100%; }
    .panes { display: grid; height: 100%; grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); }
    .panes.split { grid-template-columns: minmax(0, var(--first)) 6px minmax(0, var(--second)); }
    .panes.split.column { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, var(--first)) 6px minmax(0, var(--second)); }
    .pane { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
    .view { flex: 1; min-height: 0; }
    .split .pane.focused ::ng-deep .tab.active { box-shadow: inset 0 2px 0 var(--accent); }
    .divider { background: var(--border); cursor: col-resize; touch-action: none; }
    .column .divider { cursor: row-resize; }
    .divider:hover, .divider:focus-visible { background: var(--accent); }
    .divider:focus-visible { outline-offset: 0; }
    /* No room side by side on a phone: the panes stack. */
    @media (max-width: 720px) {
      .panes.split { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, var(--first)) 6px minmax(0, var(--second)); }
      .panes.split .divider { cursor: row-resize; }
    }
  `,
})
export class WorkspaceComponent {
  readonly ws = inject(WorkspaceService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly layout = this.ws.layout;
  readonly first = computed(() => `${this.layout().ratio}fr`);
  readonly second = computed(() => `${1 - this.layout().ratio}fr`);
  readonly percent = computed(() => Math.round(this.layout().ratio * 100));
  private resizing = false;

  constructor() {
    // Before the editor sees the keys.
    const onKey = (ev: KeyboardEvent) => this.shortcut(ev);
    window.addEventListener('keydown', onKey, true);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('keydown', onKey, true));
  }

  fileShown(pane: Pane): string | null {
    const path = shown(pane);
    return path && !isNotePath(path) ? path : null;
  }

  noteShown(pane: Pane): string | null {
    const path = shown(pane);
    return path && isNotePath(path) ? path : null;
  }

  shortcut(ev: KeyboardEvent): void {
    if (document.querySelector('dialog[open]')) return;
    const ctrl = (ev.ctrlKey || ev.metaKey) && !ev.altKey;
    const alt = ev.altKey && !ev.ctrlKey && !ev.metaKey;
    const key = ev.key.toLowerCase();
    let act: (() => void) | null = null;
    if ((ctrl && !ev.shiftKey && key === 'w') || (alt && !ev.shiftKey && key === 'w')) act = () => this.ws.closeActive();
    else if (ctrl && ev.key === 'Tab') act = () => this.ws.cycle(ev.shiftKey ? -1 : 1);
    else if (alt && (ev.key === 'PageDown' || ev.key === 'PageUp')) act = () => this.ws.cycle(ev.key === 'PageDown' ? 1 : -1);
    if (!act) return;
    ev.preventDefault();
    ev.stopPropagation();
    act();
  }

  resizeStart(ev: PointerEvent): void {
    ev.preventDefault();
    this.resizing = true;
    (ev.target as HTMLElement).setPointerCapture?.(ev.pointerId);
  }

  resizeMove(ev: PointerEvent): void {
    if (!this.resizing) return;
    const box = this.host.nativeElement.getBoundingClientRect();
    const column = getComputedStyle(this.host.nativeElement.firstElementChild!).gridTemplateRows.trim().split(/\s+/).length > 1;
    this.ws.setRatio(column ? (ev.clientY - box.top) / box.height : (ev.clientX - box.left) / box.width);
  }

  resizeEnd(ev: PointerEvent): void {
    this.resizing = false;
    (ev.target as HTMLElement).releasePointerCapture?.(ev.pointerId);
  }

  resizeKey(ev: KeyboardEvent): void {
    const ratio = this.layout().ratio;
    const next: Record<string, number> = { ArrowLeft: ratio - STEP, ArrowUp: ratio - STEP, ArrowRight: ratio + STEP, ArrowDown: ratio + STEP, Home: 0, End: 1 };
    if (!(ev.key in next)) return;
    ev.preventDefault();
    this.ws.setRatio(next[ev.key]!);
  }
}
