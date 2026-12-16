import { Component, computed, DestroyRef, effect, ElementRef, inject, signal, untracked } from '@angular/core';
import { FileViewComponent } from '../files/file-view';
import { isNotePath } from '../files/files';
import { NoteViewComponent } from '../note/note-view';
import { MAX_PANES, type Tab } from './layout';
import { TabStripComponent } from './tab-strip';
import { WorkspaceService } from './workspace.service';

/** How much of a pane's width, at each side, means "open beside it" when something is dropped there. */
const EDGE = 0.28;
/** No pane is dragged narrower than this. */
const MIN_PANE_PX = 220;
/** How far one arrow key moves a divider. */
const STEP = 0.05;

type Zone = 'left' | 'middle' | 'right';

/**
 * The editor area, as in the original app: up to four panes side by side, each with its strip of
 * tabs (＋ for a new tab, ◫ to split to the right), and a divider to drag between them.
 *
 * Every tab's view is drawn in one flat list and placed in its pane's column by the grid, so a tab
 * keeps its editor, where it was scrolled to and its undo history while another tab is in front,
 * and when it is dragged to another pane. A view is made the first time its tab comes to the front.
 *
 * While a tab, or a note from the tree, is dragged, each pane says where a drop will land: its left
 * or right edge opens it in a new pane on that side, the middle in that pane.
 *
 * Shortcuts: Ctrl+W closes the tab in front and Ctrl+Tab (with Shift: backwards) goes round the
 * tabs, where the browser lets the page have those keys (most keep them for their own tabs);
 * Alt+W and Alt+PageDown / Alt+PageUp always work.
 */
@Component({
  selector: 'app-workspace',
  imports: [TabStripComponent, NoteViewComponent, FileViewComponent],
  template: `
    <div class="grid" [class.split]="layout().panes.length > 1" [class.solo]="solo()" [style.grid-template-columns]="columns()">
      @for (pane of layout().panes; track pane.id; let i = $index) {
        @if (i > 0) {
          <div
            class="divider"
            role="separator"
            tabindex="0"
            aria-orientation="vertical"
            aria-label="Resize the panes"
            [style.--i]="i"
            title="Drag to resize (or use the arrow keys)"
            data-testid="pane-divider"
            (pointerdown)="resizeStart(i, $event)"
            (pointermove)="resizeMove($event)"
            (pointerup)="resizeEnd($event)"
            (pointercancel)="resizeEnd($event)"
            (keydown)="resizeKey(i, $event)"
          ></div>
        }
        <app-tab-strip class="strip" [class.focused]="i === layout().focus" [style.--i]="i" [pane]="pane" [index]="i" [panes]="layout().panes.length" (pointerdown)="ws.focus(i)" />
        <!-- Over the pane while something is dragged: it says where a drop will land, and keeps a
             PDF or an editor underneath from taking the drag. -->
        @if (ws.drag()) {
          <div
            class="drop"
            [style.--i]="i"
            [attr.data-zone]="over()?.pane === i ? over()!.zone : null"
            data-testid="pane-drop"
            (dragover)="paneDragOver(i, $event)"
            (dragleave)="over.set(null)"
            (drop)="paneDrop(i, $event)"
          ><span></span></div>
        }
      }
      @for (b of bodies(); track b.tab.id) {
        <section
          class="body"
          [class.hidden]="!b.front"
          [style.--i]="b.pane"
          [attr.aria-hidden]="b.front ? null : 'true'"
          [attr.aria-label]="layout().panes.length > 1 && b.front ? 'Pane ' + (b.pane + 1) : null"
          [attr.data-testid]="b.front ? 'pane' : null"
          (pointerdown)="ws.focus(b.pane)"
          (focusin)="b.front && ws.focus(b.pane)"
        >
          @if (b.tab.path !== null && !isNote(b.tab.path)) {
            <app-file-view class="view" [path]="b.tab.path" (closed)="closeTab(b.tab.id)" />
          } @else {
            <app-note-view class="view" [note]="b.tab.path" [tab]="b.tab.id" [focused]="b.front && b.pane === layout().focus" />
          }
        </section>
      }
    </div>
  `,
  styles: `
    :host { display: block; min-height: 0; height: 100%; }
    .grid { display: grid; height: 100%; grid-template-rows: auto minmax(0, 1fr); }
    /* Columns are pane, divider, pane, …; rows are the tab strip, then the note. */
    .strip, .drop, .body { grid-column: calc(var(--i) * 2 + 1); min-width: 0; }
    .strip { grid-row: 1; }
    .drop, .body { grid-row: 2; min-height: 0; }
    .divider { grid-column: calc(var(--i) * 2); grid-row: 1 / -1; cursor: col-resize; background: var(--border); touch-action: none; }
    .divider:hover, .divider:focus-visible { background: var(--accent); }
    .divider:focus-visible { outline-offset: 0; }
    .body { display: flex; flex-direction: column; overflow: hidden; }
    /* A tab in the background keeps its place (and where it was scrolled to), unseen. */
    .body.hidden { visibility: hidden; pointer-events: none; }
    .view { flex: 1; min-height: 0; }
    .split .strip.focused ::ng-deep .tab.active { box-shadow: inset 0 2px 0 var(--accent); }
    .drop { position: relative; z-index: 4; }
    .drop span { position: absolute; inset: 0; pointer-events: none; display: none; background: var(--accent); opacity: 0.2; }
    .drop[data-zone] span { display: block; }
    .drop[data-zone='left'] span { right: 50%; }
    .drop[data-zone='right'] span { left: 50%; }
    /* No room side by side on a phone: the panes stack. */
    @media (max-width: 720px) {
      .grid { grid-template-columns: minmax(0, 1fr) !important; grid-template-rows: none; grid-auto-rows: auto minmax(0, 1fr); }
      .strip, .drop, .body { grid-column: 1; }
      .strip { grid-row: calc(var(--i) * 2 + 1); }
      .drop, .body { grid-row: calc(var(--i) * 2 + 2); }
      .divider { display: none; }
      /* With one tab the bar above already names the note. */
      .solo .strip { display: none; }
    }
  `,
})
export class WorkspaceComponent {
  readonly ws = inject(WorkspaceService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly layout = this.ws.layout;
  /** Where a drop would land, while something is dragged over a pane. */
  readonly over = signal<{ pane: number; zone: Zone } | null>(null);
  /** The tabs that have been in front: they have a view, kept while they are open. */
  private readonly seen = signal<ReadonlySet<number>>(new Set());
  readonly isNote = isNotePath;
  readonly solo = computed(() => this.layout().panes.length === 1 && this.layout().panes[0]!.tabs.length === 1);
  readonly columns = computed(() =>
    this.layout()
      .panes.map((p) => `minmax(0, ${p.grow}fr)`)
      .join(' 5px '),
  );
  /** Every tab with a view: which pane it is in, and whether it is the one in front there. */
  readonly bodies = computed(() => {
    const seen = this.seen();
    const out: { tab: Tab; pane: number; front: boolean }[] = [];
    this.layout().panes.forEach((pane, i) =>
      pane.tabs.forEach((tab, t) => {
        if (t === pane.active || seen.has(tab.id)) out.push({ tab, pane: i, front: t === pane.active });
      }),
    );
    return out;
  });

  /** Close a tab by its id (the file view's ✕). */
  closeTab(id: number): void {
    this.layout().panes.forEach((pane, p) => {
      const t = pane.tabs.findIndex((tab) => tab.id === id);
      if (t >= 0) this.ws.close(p, t);
    });
  }

  constructor() {
    // Remember the tabs that have come to the front; forget the ones closed.
    effect(() => {
      const panes = this.layout().panes;
      untracked(() => {
        const open = new Set(panes.flatMap((p) => p.tabs.map((t) => t.id)));
        const next = new Set([...this.seen()].filter((id) => open.has(id)));
        for (const p of panes) next.add(p.tabs[p.active]!.id);
        if (next.size !== this.seen().size || [...next].some((id) => !this.seen().has(id))) this.seen.set(next);
      });
    });
    // Before the editor sees the keys.
    const onKey = (ev: KeyboardEvent) => this.shortcut(ev);
    window.addEventListener('keydown', onKey, true);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('keydown', onKey, true));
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

  // ---- dropping on a pane ----

  private zone(ev: DragEvent): Zone {
    if (this.layout().panes.length >= MAX_PANES) return 'middle';
    const box = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    const at = (ev.clientX - box.left) / box.width;
    return at < EDGE ? 'left' : at > 1 - EDGE ? 'right' : 'middle';
  }

  paneDragOver(pane: number, ev: DragEvent): void {
    if (!this.ws.drag()) return;
    accept(ev);
    this.over.set({ pane, zone: this.zone(ev) });
  }

  paneDrop(pane: number, ev: DragEvent): void {
    const drag = this.ws.drag();
    const zone = this.zone(ev);
    accept(ev);
    this.ws.drag.set(null);
    this.over.set(null);
    if (!drag) return;
    if (zone === 'middle') this.ws.dropInto(drag, pane);
    else this.ws.dropBeside(drag, pane, zone);
  }

  // ---- resizing ----

  private resizing: { index: number; x: number; leftPx: number; rightPx: number } | null = null;

  resizeStart(index: number, ev: PointerEvent): void {
    ev.preventDefault();
    const strips = this.host.nativeElement.querySelectorAll<HTMLElement>('.strip');
    this.resizing = { index, x: ev.clientX, leftPx: strips[index - 1]!.offsetWidth, rightPx: strips[index]!.offsetWidth };
    (ev.target as HTMLElement).setPointerCapture?.(ev.pointerId);
  }

  resizeMove(ev: PointerEvent): void {
    const r = this.resizing;
    if (!r) return;
    const px = r.leftPx + r.rightPx;
    const min = Math.min(MIN_PANE_PX, px / 2);
    this.ws.resize(r.index, Math.min(px - min, Math.max(min, r.leftPx + ev.clientX - r.x)) / px);
  }

  resizeEnd(ev: PointerEvent): void {
    this.resizing = null;
    (ev.target as HTMLElement).releasePointerCapture?.(ev.pointerId);
  }

  resizeKey(index: number, ev: KeyboardEvent): void {
    const panes = this.layout().panes;
    const [left, right] = [panes[index - 1], panes[index]];
    if (!left || !right) return;
    const share = left.grow / (left.grow + right.grow);
    const next: Record<string, number> = { ArrowLeft: share - STEP, ArrowRight: share + STEP, Home: 0, End: 1 };
    if (!(ev.key in next)) return;
    ev.preventDefault();
    this.ws.resize(index, next[ev.key]!);
  }
}

function accept(ev: DragEvent): void {
  ev.preventDefault();
  ev.stopPropagation();
  if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
}
