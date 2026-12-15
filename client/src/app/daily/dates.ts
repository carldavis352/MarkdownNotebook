import type { TreeFolder } from '../api/notebook-api';

/**
 * Days, for daily notes: `YYYY-MM-DD` strings throughout, in the computer's own time zone. No
 * Angular here, so it can be tested on its own.
 */

const pad = (n: number): string => String(n).padStart(2, '0');

/** A date as `YYYY-MM-DD`, as the calendar on this computer shows it. */
export function isoDay(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** `YYYY-MM-DD` as a local Date at midnight, or null when it is not a real day. */
export function parseDay(day: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return isoDay(d) === day ? d : null;
}

export function addDays(day: string, n: number): string {
  const d = parseDay(day);
  if (!d) return day;
  d.setDate(d.getDate() + n);
  return isoDay(d);
}

/** The first day of the month `n` months from `day`'s month. */
export function addMonths(day: string, n: number): string {
  const d = parseDay(day);
  if (!d) return day;
  return isoDay(new Date(d.getFullYear(), d.getMonth() + n, 1));
}

/** "Saturday 14 March 2026", in the browser's language. */
export function longDay(day: string, locale?: string): string {
  const d = parseDay(day);
  return d ? d.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : day;
}

/** "March 2026". */
export function monthLabel(day: string, locale?: string): string {
  const d = parseDay(day);
  return d ? d.toLocaleDateString(locale, { month: 'long', year: 'numeric' }) : day;
}

/** The daily note's path for a day. */
export const dailyPath = (folder: string, day: string): string => (folder ? `${folder}/${day}.md` : `${day}.md`);

/** The day a path's note is for, when it is a daily note (`<folder>/YYYY-MM-DD.md`), else null. */
export function dayOf(path: string | null, folder: string): string | null {
  if (!path) return null;
  const prefix = folder ? `${folder}/` : '';
  if (!path.startsWith(prefix)) return null;
  const name = path.slice(prefix.length);
  const day = /^(\d{4}-\d{2}-\d{2})\.md$/i.exec(name)?.[1];
  return day && parseDay(day) ? day : null;
}

/** The days that have a daily note, oldest first. */
export function dailyDays(tree: TreeFolder | null, folder: string): string[] {
  if (!tree) return [];
  let at: TreeFolder | undefined = tree;
  for (const part of folder ? folder.split('/') : []) {
    at = at?.children.find((c): c is TreeFolder => c.type === 'folder' && c.name === part);
  }
  if (!at) return [];
  return at.children
    .map((c) => (c.type === 'note' ? dayOf(c.path, folder) : null))
    .filter((d): d is string => d !== null)
    .sort();
}

/** The nearest days before and after `day` that have a note. */
export function neighbours(days: readonly string[], day: string): { previous: string | null; next: string | null } {
  let previous: string | null = null;
  let next: string | null = null;
  for (const d of days) {
    if (d < day) previous = d;
    else if (d > day) {
      next = d;
      break;
    }
  }
  return { previous, next };
}

export interface CalendarDay {
  day: string;
  /** Its number in the month. */
  date: number;
  /** In the month shown (the others fill the first and last week). */
  inMonth: boolean;
}

/**
 * The weeks of `day`'s month for a calendar, each seven days long, starting on Monday (or on
 * `firstWeekday`, 0 for Sunday).
 */
export function monthGrid(day: string, firstWeekday = 1): CalendarDay[][] {
  const d = parseDay(day) ?? new Date();
  const first = new Date(d.getFullYear(), d.getMonth(), 1);
  const start = new Date(first);
  start.setDate(1 - ((first.getDay() - firstWeekday + 7) % 7));
  const weeks: CalendarDay[][] = [];
  const at = new Date(start);
  do {
    const week: CalendarDay[] = [];
    for (let i = 0; i < 7; i++) {
      week.push({ day: isoDay(at), date: at.getDate(), inMonth: at.getMonth() === first.getMonth() });
      at.setDate(at.getDate() + 1);
    }
    weeks.push(week);
  } while (at.getMonth() === first.getMonth());
  return weeks;
}

/** The short names of the weekdays, in calendar order ("Mo", "Tu", …). */
export function weekdayNames(firstWeekday = 1, locale?: string): string[] {
  // 4 January 2026 was a Sunday.
  return Array.from({ length: 7 }, (_, i) => new Date(2026, 0, 4 + ((firstWeekday + i) % 7)).toLocaleDateString(locale, { weekday: 'short' }).slice(0, 2));
}
