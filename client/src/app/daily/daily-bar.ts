import { Component, computed, ElementRef, inject, signal } from '@angular/core';
import { NotebookService } from '../notebook.service';
import { CalendarComponent } from './calendar';
import { dailyDays, dayOf, isoDay } from './dates';

/** "Today" and a calendar to open any day's daily note, above the folder tree. */
@Component({
  selector: 'app-daily-bar',
  imports: [CalendarComponent],
  template: `
    <button type="button" class="today" title="Open today's daily note, making it if it isn't there yet" (click)="openToday()">Today</button>
    <button
      type="button"
      class="pick"
      aria-haspopup="dialog"
      [attr.aria-expanded]="open()"
      title="Pick a day"
      aria-label="Pick a day"
      (click)="toggle($event)"
    >
      <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
        <rect x="1.5" y="2.5" width="13" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.3" />
        <path d="M1.5 6h13M5 1v3M11 1v3" stroke="currentColor" stroke-width="1.3" />
      </svg>
    </button>
    @if (open()) {
      <div class="pop" (click)="$event.stopPropagation()">
        <app-calendar [days]="days()" [selected]="openDay()" (picked)="pick($event)" />
      </div>
    }
  `,
  styles: `
    :host { position: relative; display: flex; gap: 0.35rem; align-items: center; }
    button { padding: 0.2rem 0.55rem; font-size: 0.85rem; }
    .pick { display: inline-flex; align-items: center; padding: 0.25rem 0.45rem; color: var(--text-secondary); }
    .pop { position: absolute; top: calc(100% + 0.3rem); left: 0; z-index: 20; }
  `,
  host: { '(document:click)': 'open.set(false)', '(document:keydown.escape)': 'open.set(false)' },
})
export class DailyBarComponent {
  private readonly notebook = inject(NotebookService);
  private readonly self = inject(ElementRef<HTMLElement>);
  readonly open = signal(false);
  readonly days = computed(() => new Set(dailyDays(this.notebook.tree(), this.notebook.settings().dailyFolder)));
  readonly openDay = computed(() => dayOf(this.notebook.openPath(), this.notebook.settings().dailyFolder));

  openToday(): void {
    void this.notebook.openDay(isoDay(new Date()));
  }

  toggle(ev: Event): void {
    ev.stopPropagation();
    this.open.set(!this.open());
  }

  pick(day: string): void {
    this.open.set(false);
    void this.notebook.openDay(day);
    (this.self.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.pick')?.focus();
  }
}
