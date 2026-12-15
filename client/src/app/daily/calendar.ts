import { Component, computed, input, linkedSignal, output } from '@angular/core';
import { addMonths, isoDay, longDay, monthGrid, monthLabel, weekdayNames } from './dates';

/**
 * A month to pick a day from. Days that have a daily note are marked; today is outlined; the day
 * open now is filled in.
 */
@Component({
  selector: 'app-calendar',
  template: `
    <div class="cal" role="group" aria-label="Pick a day">
      <div class="head">
        <button type="button" class="step" aria-label="Previous month" (click)="month.set(shift(-1))">‹</button>
        <span class="month" aria-live="polite">{{ label() }}</span>
        <button type="button" class="step" aria-label="Next month" (click)="month.set(shift(1))">›</button>
      </div>
      <div class="grid" role="grid">
        @for (w of weekdays; track $index) {
          <span class="wd" aria-hidden="true">{{ w }}</span>
        }
        @for (week of weeks(); track $index) {
          @for (d of week; track d.day) {
            <button
              type="button"
              class="day"
              [class.out]="!d.inMonth"
              [class.has]="days().has(d.day)"
              [class.today]="d.day === today"
              [class.on]="d.day === selected()"
              [attr.aria-label]="long(d.day) + (days().has(d.day) ? ', has a note' : '')"
              [attr.aria-current]="d.day === today ? 'date' : null"
              (click)="picked.emit(d.day)"
            >
              {{ d.date }}
            </button>
          }
        }
      </div>
      <button type="button" class="to-today" (click)="month.set(today); picked.emit(today)">Today</button>
    </div>
  `,
  styles: `
    .cal { width: 15.5rem; padding: 0.6rem; background: var(--surface-overlay); border: 1px solid var(--border); border-radius: 8px; box-shadow: 0 8px 24px var(--shadow); }
    .head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 0.35rem; }
    .month { font-weight: 600; font-size: 0.92rem; }
    .step { border: 0; background: none; font-size: 1.1rem; padding: 0 0.5rem; }
    .grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 2px; }
    .wd { text-align: center; font-size: 0.72rem; color: var(--text-secondary); padding-bottom: 0.15rem; }
    .day { position: relative; border: 1px solid transparent; background: none; padding: 0.2rem 0; font-size: 0.82rem; border-radius: 5px; }
    .day.out { color: var(--text-muted); }
    .day.has { font-weight: 700; }
    .day.has::after { content: ''; position: absolute; left: 50%; bottom: 2px; width: 4px; height: 4px; margin-left: -2px; border-radius: 50%; background: var(--accent); }
    .day.today { border-color: var(--accent); }
    .day.on { background: var(--accent); color: var(--accent-contrast); }
    .day.on::after { background: var(--accent-contrast); }
    .to-today { display: block; width: 100%; margin-top: 0.45rem; font-size: 0.82rem; padding: 0.2rem; }
  `,
})
export class CalendarComponent {
  /** Days that have a daily note. */
  readonly days = input.required<Set<string>>();
  /** The day open now, if a daily note is open. */
  readonly selected = input<string | null>(null);
  readonly picked = output<string>();

  readonly today = isoDay(new Date());
  readonly weekdays = weekdayNames();
  /** A day in the month shown: at first the open day's month, or this month. */
  readonly month = linkedSignal(() => this.selected() ?? this.today);
  readonly weeks = computed(() => monthGrid(this.month()));
  readonly label = computed(() => monthLabel(this.month()));

  shift(n: number): string {
    return addMonths(this.month(), n);
  }

  long(day: string): string {
    return longDay(day);
  }
}
