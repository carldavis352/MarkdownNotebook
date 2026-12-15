import { Component, computed, inject, input } from '@angular/core';
import { NotebookService } from '../notebook.service';
import { dailyDays, dayOf, longDay, neighbours } from './dates';

/**
 * On a daily note: its day written out, and buttons to the daily notes before and after it. They
 * go to the nearest day that has a note, so stepping back through a journal never makes empty
 * notes; the calendar opens or makes any other day.
 */
@Component({
  selector: 'app-daily-nav',
  template: `
    @if (day(); as d) {
      <button type="button" class="step" [disabled]="!around().previous" [title]="around().previous ? 'Previous daily note: ' + long(around().previous!) : 'No earlier daily note'" aria-label="Previous daily note" (click)="go(around().previous)">‹</button>
      <span class="long">{{ long(d) }}</span>
      <button type="button" class="step" [disabled]="!around().next" [title]="around().next ? 'Next daily note: ' + long(around().next!) : 'No later daily note'" aria-label="Next daily note" (click)="go(around().next)">›</button>
    }
  `,
  styles: `
    :host { display: contents; }
    .step { border: 1px solid var(--border-control); background: var(--surface); padding: 0 0.5rem; font-size: 1rem; line-height: 1.5; }
    .step:disabled { opacity: 0.4; cursor: default; }
    .long { color: var(--text-secondary); font-size: 0.85rem; white-space: nowrap; }
  `,
})
export class DailyNavComponent {
  private readonly notebook = inject(NotebookService);
  /** The note shown in this pane. */
  readonly path = input<string | null>(null);
  readonly day = computed(() => dayOf(this.path(), this.notebook.settings().dailyFolder));
  readonly around = computed(() => {
    const day = this.day();
    return day ? neighbours(dailyDays(this.notebook.tree(), this.notebook.settings().dailyFolder), day) : { previous: null, next: null };
  });

  long(day: string): string {
    return longDay(day);
  }

  go(day: string | null): void {
    if (day) void this.notebook.openDay(day);
  }
}
