import { readdirSync, statSync } from 'node:fs';
import { dailyPath, isDay } from './templates.js';
import { locate, nameProblem } from './paths.js';

/**
 * What the daily notes add up to, for the Insights tab, as in the original app: the streak (days
 * in a row with a daily note) and "this day last year". Worked out from the names of the daily
 * notes alone (`<dailyFolder>/YYYY-MM-DD.md`), never their text, in one pass over that folder.
 *
 * The days are kept per notebook and folder while the folder's time stays the same (adding,
 * removing or renaming a note in it changes that), so opening Insights again reads no folder.
 */

export interface Streak {
  /** Days in a row with a daily note, ending today (or yesterday, while today has none yet). */
  current: number;
  /** The longest such run there has been. */
  longest: number;
}

export interface JournalStats {
  today: string;
  /** How many daily notes there are. */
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

/** What is known of each daily folder: the days, while the folder's time stays the same. */
const known = new Map<string, { modifiedMs: number; days: string[] }>();

/** The days that have a daily note in `folder` (its notes, not its subfolders), oldest first. */
export function dailyDays(root: string, folder: string): string[] {
  const dir = locate(root, folder, 'folder', { allowRoot: true });
  const stat = statSync(dir, { throwIfNoEntry: false });
  const key = `${root}\0${folder}`;
  if (!stat?.isDirectory()) {
    known.delete(key);
    return [];
  }
  const hit = known.get(key);
  if (hit && hit.modifiedMs === stat.mtimeMs) return hit.days;
  const days: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || nameProblem(entry.name)) continue;
    const day = /^(\d{4}-\d{2}-\d{2})\.md$/i.exec(entry.name)?.[1];
    if (day && isDay(day)) days.push(day);
  }
  days.sort();
  known.set(key, { modifiedMs: stat.mtimeMs, days });
  return days;
}

/** The streak and this day last year for a notebook's daily notes. */
export function journalStats(root: string, folder: string, today: string): JournalStats {
  const days = dailyDays(root, folder);
  const lastYear = yearBefore(today);
  return {
    today,
    totalDays: days.length,
    streak: streakOf(days, today),
    thisDayLastYear: { date: lastYear, exists: days.includes(lastYear), path: dailyPath(folder, lastYear) },
  };
}
