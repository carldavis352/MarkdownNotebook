import { readdirSync, readFileSync, statSync } from 'node:fs';
import { locate, nameOf, nameProblem, NotebookError } from './paths.js';

/**
 * Templates and daily notes.
 *
 * A template is an ordinary note in the templates folder (`Templates` unless the settings say
 * otherwise). A new note can start as a copy of one, with its placeholders filled in:
 *
 *   {{title}}  the new note's name          {{date}}  the day, 2026-03-14       {{time}}  14:05
 *
 * A daily note is `<daily folder>/YYYY-MM-DD.md`. A new one starts from the template called
 * `Daily`, when there is one.
 */

/** The template a new daily note starts from, in the templates folder. */
export const DAILY_TEMPLATE = 'Daily';

export interface Template {
  /** The template's name, without `.md`. */
  name: string;
  /** Notebook-relative path. */
  path: string;
}

/** What the placeholders stand for. */
export interface Placeholders {
  title: string;
  /** `YYYY-MM-DD` */
  date: string;
  /** `HH:MM`, 24-hour */
  time: string;
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** A moment as the computer's own date and time: `{ date: '2026-03-14', time: '09:05' }`. */
export function localDateTime(now: Date): { date: string; time: string } {
  return {
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    time: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
  };
}

/** Fill in `{{title}}`, `{{date}}` and `{{time}}` (any case, spaces allowed inside the braces). Others stay. */
export function fillTemplate(template: string, values: Placeholders): string {
  return template.replace(/\{\{\s*(title|date|time)\s*\}\}/gi, (_all, name: string) => values[name.toLowerCase() as keyof Placeholders]);
}

/** Whether `date` is a real day written `YYYY-MM-DD`. */
export function isDay(date: unknown): date is string {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const day = new Date(Date.UTC(y, m - 1, d));
  return day.getUTCFullYear() === y && day.getUTCMonth() === m - 1 && day.getUTCDate() === d;
}

/** The daily note for a day: `Daily/2026-03-14.md`. */
export function dailyPath(folder: string, date: string): string {
  if (!isDay(date)) throw new NotebookError('BAD_REQUEST', `"${String(date)}" is not a date written YYYY-MM-DD.`);
  return folder ? `${folder}/${date}.md` : `${date}.md`;
}

/** The notes in the templates folder (not its subfolders), by name. None when there is no folder. */
export function listTemplates(root: string, folder: string): Template[] {
  const dir = locate(root, folder, 'folder');
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.md$/i.test(e.name) && !nameProblem(e.name))
    .map((e) => ({ name: e.name.slice(0, -3), path: `${folder}/${e.name}` }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
}

/** A template's text by name, or null when the templates folder has no such template. */
export function readTemplate(root: string, folder: string, name: string): string | null {
  const found = listTemplates(root, folder).find((t) => t.name.toLowerCase() === name.toLowerCase());
  return found ? readFileSync(locate(root, found.path, 'note'), 'utf8') : null;
}

/** The text a new note starts with, from a template (which must exist). */
export function fromTemplate(root: string, folder: string, name: string, notePath: string, now: Date, date?: string): string {
  const template = readTemplate(root, folder, name);
  if (template === null) throw new NotebookError('NOT_FOUND', `There is no template "${name}" in the ${folder} folder.`);
  const { date: today, time } = localDateTime(now);
  return fillTemplate(template, { title: nameOf(notePath).replace(/\.md$/i, ''), date: date ?? today, time });
}
