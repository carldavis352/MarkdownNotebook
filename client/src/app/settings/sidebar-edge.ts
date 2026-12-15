import { Component, inject } from '@angular/core';
import { SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN } from './prefs';
import { UiPrefsService } from './ui-prefs.service';

/** How far one arrow key moves the edge, in pixels. */
const STEP = 16;

/** The sidebar's right edge: drag it (or focus it and use the arrow keys) to resize the sidebar. */
@Component({
  selector: 'app-sidebar-edge',
  host: {
    role: 'separator',
    tabindex: '0',
    'aria-orientation': 'vertical',
    'aria-label': 'Resize the sidebar',
    'aria-valuemin': `${SIDEBAR_MIN}`,
    'aria-valuemax': `${SIDEBAR_MAX}`,
    '[attr.aria-valuenow]': 'prefs.sidebarWidth()',
    title: 'Drag to resize the sidebar; double-click for its usual width',
    'data-testid': 'sidebar-edge',
    '(pointerdown)': 'start($event)',
    '(pointermove)': 'move($event)',
    '(pointerup)': 'end($event)',
    '(pointercancel)': 'end($event)',
    '(dblclick)': 'reset()',
    '(keydown)': 'key($event)',
  },
  template: '',
  styles: `
    /* The original's resizer: a 6px bar between the sidebar and the notes. */
    :host { display: block; width: 6px; cursor: col-resize; touch-action: none; background: var(--border); transition: background 0.12s; }
    :host(:hover), :host(:focus-visible) { background: var(--accent); }
    :host(:focus-visible) { outline-offset: 0; }
  `,
})
export class SidebarEdgeComponent {
  readonly prefs = inject(UiPrefsService);
  private drag: { x: number; width: number } | null = null;

  start(ev: PointerEvent): void {
    ev.preventDefault();
    this.drag = { x: ev.clientX, width: this.prefs.sidebarWidth() };
    (ev.target as HTMLElement).setPointerCapture?.(ev.pointerId);
  }

  move(ev: PointerEvent): void {
    // On the right, dragging left widens it.
    const sign = this.prefs.sidebarSide() === 'left' ? 1 : -1;
    if (this.drag) this.prefs.setSidebarWidth(this.drag.width + sign * (ev.clientX - this.drag.x));
  }

  end(ev: PointerEvent): void {
    if (!this.drag) return;
    this.drag = null;
    (ev.target as HTMLElement).releasePointerCapture?.(ev.pointerId);
    this.prefs.saveSidebarWidth();
  }

  reset(): void {
    this.prefs.setSidebarWidth(SIDEBAR_DEFAULT);
    this.prefs.saveSidebarWidth();
  }

  key(ev: KeyboardEvent): void {
    const now = this.prefs.sidebarWidth();
    const step = this.prefs.sidebarSide() === 'left' ? STEP : -STEP;
    const next: Record<string, number> = { ArrowLeft: now - step, ArrowRight: now + step, Home: SIDEBAR_MIN, End: SIDEBAR_MAX };
    if (!(ev.key in next)) return;
    ev.preventDefault();
    this.prefs.setSidebarWidth(next[ev.key]!);
    this.prefs.saveSidebarWidth();
  }
}
