import { basename } from 'node:path';
import { readTree, type TreeNote } from './folders.js';
import { propertyText, readProperties, tagsOf } from './frontmatter.js';
import { head, THEME_CHARS } from './note-meta.js';
import { isPrivate } from './private.js';
import { isDay } from './templates.js';

/**
 * The notes changed last, with what their properties say about them: the original app's
 * `GET /api/stats/recent`, for callers outside the app (a script, an AI tool). The folder is
 * walked once (names, times and sizes); then only the notes returned are opened, and only their
 * top (their frontmatter, at most 64 KB each). The private area is left out, as it is from
 * everything made for AI tools.
 */

/** Notes returned when no limit is asked for, and the most that may be asked for. */
export const RECENT_DEFAULT = 20;
export const RECENT_MAX = 200;
/** Tags listed per note, at most. */
const MAX_TAGS = 50;

export interface RecentNote {
  /** Notebook-relative, with `.md`. */
  path: string;
  /** The file name without `.md`. */
  name: string;
  meta: { title: string | null; date: string | null; theme: string | null; tags: string[]; starred: boolean };
  /** When the file last changed (ms since 1970). */
  mtime: number;
}

/** The `limit` asked for, as a whole number between 0 and RECENT_MAX; RECENT_DEFAULT when none (or nonsense) is. */
export function recentLimit(raw: unknown): number {
  if (typeof raw !== 'string' || !/^\d{1,6}$/.test(raw)) return RECENT_DEFAULT;
  return Math.min(RECENT_MAX, Number(raw));
}

export function recentNotes(root: string, hidden: string[], limit: number): RecentNote[] {
  const notes: { note: TreeNote; size: number; full: string }[] = [];
  readTree(root, basename(root), hidden, (note, size, full) => {
    if (!isPrivate(note.path)) notes.push({ note, size, full });
  });
  notes.sort((a, b) => b.note.modifiedMs - a.note.modifiedMs || (a.note.path < b.note.path ? -1 : 1));
  return notes.slice(0, Math.max(0, limit)).map(({ note, size, full }) => {
    const text = head(full, size);
    const properties = text.startsWith('---') ? readProperties(text) : [];
    // A line each, not a paragraph.
    const words = (key: string): string | null => [...(propertyText(properties, key)?.trim() ?? '')].slice(0, THEME_CHARS).join('') || null;
    const date = words('date');
    const day = /^(\d{4}-\d{2}-\d{2})\.md$/i.exec(basename(note.path))?.[1];
    return {
      path: note.path,
      name: note.name,
      meta: {
        title: words('title'),
        date: date && isDay(date) ? date : day && isDay(day) ? day : null,
        theme: words('theme'),
        tags: tagsOf(properties).slice(0, MAX_TAGS),
        starred: (words('starred') ?? '').toLowerCase() === 'true',
      },
      mtime: note.modifiedMs,
    };
  });
}
