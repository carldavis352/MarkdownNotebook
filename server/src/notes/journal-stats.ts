import { datedNotes } from './note-meta.js';
import { dailyPath, isDay } from './templates.js';

/**
 * What the journal adds up to, for the Insights tab, as in the original app: the streak (days in a
 * row with a note) and "this day last year". A note's day is its `date` property, or its name when
 * it is named as a day. Only the top of each note is read (at most 64 KB, its frontmatter), and
 * only when the file changed since the last time (see note-meta.ts), in one pass over the notebook.
 */

export interface Streak {
  /** Days in a row with a note, ending today (or yesterday, while today has none yet). */
  current: number;
  /** The longest such run there has been. */
  longest: number;
}

export interface JournalStats {
  today: string;
  /** How many notes have a day. */
  totalDays: number;
  streak: Streak;
  /** The same day a year ago (28 February for 29 February), and its daily note if there is one. */
  thisDayLastYear: { date: string; exists: boolean; path: string };
}

/** Whole days since 1970 for a `YYYY-MM-DD` (as UTC, so no time zone or summer time shifts it). */
const dayNumber = (day: string): number => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))) / 86_400_000;

/** Today on this computer's clock, as `YYYY-MM-DD`. */
export function localDay(now: Date = new Date()): string {
  const pad = (v: number) => String(v).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * The current and longest streaks in `days` (each a real `YYYY-MM-DD`). The current one stays alive
 * through the day after the last note: there is still today to write one. Linear in the days.
 */
export function streakOf(days: readonly string[], today: string): Streak {
  const set = new Set(days.filter(isDay));
  if (!set.size) return { current: 0, longest: 0 };
  const numbers = new Set([...set].map(dayNumber));
  let longest = 0;
  for (const n of numbers) {
    // Count only from the start of each run, so every day is visited a fixed number of times.
    if (numbers.has(n - 1)) continue;
    let run = 1;
    while (numbers.has(n + run)) run++;
    if (run > longest) longest = run;
  }
  let current = 0;
  if (isDay(today)) {
    const t = dayNumber(today);
    let n = numbers.has(t) ? t : numbers.has(t - 1) ? t - 1 : null;
    while (n !== null && numbers.has(n)) {
      current++;
      n--;
    }
  }
  return { current, longest };
}

/** The earliest year isDay takes (JavaScript dates read years 0 to 99 as 1900 to 1999). */
const FIRST_YEAR = 100;

/** The same day a year before `today`; 29 February becomes 28 February. Never before the year 100. */
export function yearBefore(today: string): string {
  const year = Math.max(FIRST_YEAR, Number(today.slice(0, 4)) - 1);
  const day = `${String(year).padStart(4, '0')}${today.slice(4)}`;
  const month = day.slice(0, 8);
  return isDay(day) ? day : `${month}28`;
}

/**
 * The streak and this day last year for a notebook: every note with a day counts (its `date`
 * property, or a name such as `2026-03-14.md`, wherever it is), as in the original app. This day
 * last year is a note from that day, the daily note first; when there is none, the daily note it
 * would be.
 */
export function journalStats(root: string, folder: string, today: string): JournalStats {
  const notes = datedNotes(root);
  const lastYear = yearBefore(today);
  const daily = dailyPath(folder, lastYear);
  const then = notes.filter((n) => n.day === lastYear).map((n) => n.path);
  return {
    today,
    totalDays: notes.length,
    streak: streakOf(
      notes.map((n) => n.day),
      today,
    ),
    thisDayLastYear: { date: lastYear, exists: then.length > 0, path: then.includes(daily) ? daily : (then.sort()[0] ?? daily) },
  };
}
