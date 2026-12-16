import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from './atomicWrite.js';
import { propertyText, tagsOf, type Property } from './frontmatter.js';
import { checkPath } from './paths.js';
import { isPrivate } from './private.js';

/**
 * `migration-meta.json`: titles and other details kept beside the notes by older installs.
 *
 * Notebooks made by the app this one replaces can hold a `migration-meta.json` at the top of the
 * notebook. It maps a note's path (`Garden Journal/seed-swap.md`) to what that app showed for it:
 *
 *   { "Garden Journal/seed-swap.md": { "subname": "Seed swap", "date": "", "theme": "",
 *                                      "tags": [], "starred": false } }
 *
 * Notes listed there often have no frontmatter at all, so without this file they show their file
 * name instead of their title. The file is read as a fallback, one property at a time: whatever a
 * note's own frontmatter says wins, and the file fills in only the properties the note doesn't
 * have. Notes are never rewritten to add frontmatter.
 *
 * The file is a guest here: it is read with a size limit, a broken one is ignored (never
 * repaired), and only its own entries are changed: when a note or folder is renamed or moved its
 * keys follow it (made private, they are dropped: the file isn't private), and when a folder is deleted its keys go too, as the old app
 * did. A single note's delete leaves its entry, also as the old app did, so the title comes back if
 * the note is restored from history. Keys that aren't usable note paths are kept as they are, and
 * never looked up.
 */

export const MIGRATION_META_FILE = 'migration-meta.json';

/** A bigger file is not read (the old app wrote a few hundred bytes per note). */
export const MIGRATION_META_MAX_BYTES = 4 * 1024 * 1024;

/** Longest title or theme taken from the file: they are a line in the tree, not a paragraph. */
const MAX_TEXT = 500;
const MAX_TAGS = 100;

export interface MigratedMeta {
  title: string | null;
  theme: string | null;
  date: string | null;
  tags: string[] | null;
  starred: boolean | null;
}

/** What the file holds: every entry in its own order (for rewriting), and the usable ones by path (a Map, so a key like `__proto__` is only a key). */
interface Parsed {
  entries: [string, unknown][];
  lookup: Map<string, MigratedMeta>;
}

const cache = new Map<string, { mtimeMs: number; size: number; parsed: Parsed | null }>();

const text = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  const t = [...v.trim()].slice(0, MAX_TEXT).join('');
  return t || null;
};

/** One entry's usable values. Anything of the wrong type is left out, never guessed at. */
function normalize(raw: unknown): MigratedMeta | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const date = typeof r['date'] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r['date']) ? r['date'] : null;
  const tags = Array.isArray(r['tags'])
    ? r['tags'].map(text).filter((t): t is string => t !== null).map((t) => t.replace(/^#/, '')).filter(Boolean).slice(0, MAX_TAGS)
    : null;
  return {
    title: text(r['subname']) ?? text(r['title']),
    theme: text(r['theme']),
    date,
    tags: tags && tags.length > 0 ? tags : null,
    starred: r['starred'] === true ? true : null,
  };
}

/** Whether `key` is a path a note could have here: the same checks every request's path gets. */
function usableKey(key: string): boolean {
  try {
    checkPath(key, 'note');
    return true;
  } catch {
    return false;
  }
}

/** The file's bytes, or null when it is missing, not a plain file, too big or unreadable. */
function readCapped(full: string): Buffer | null {
  let fd: number | null = null;
  try {
    // Not a link: a synced folder could carry one that points anywhere. Opened first, then
    // checked, so what is read is what was checked.
    fd = openSync(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MIGRATION_META_MAX_BYTES) return null;
    // Where there is no O_NOFOLLOW (Windows), the name must not be a link either.
    if (lstatSync(full).isSymbolicLink()) return null;
    const size = stat.size;
    const buf = Buffer.alloc(size);
    let read = 0;
    while (read < size) {
      const n = readSync(fd, buf, read, size - read, read);
      if (n === 0) break;
      read += n;
    }
    return buf.subarray(0, read);
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

function parse(bytes: Buffer): Parsed | null {
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString('utf8').replace(/^﻿/, ''));
  } catch {
    return null; // a hand-broken file must never stop the notebook opening
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const entries = Object.entries(raw as Record<string, unknown>);
  const lookup = new Map<string, MigratedMeta>();
  for (const [key, value] of entries) {
    if (!usableKey(key)) continue;
    const meta = normalize(value);
    if (meta) lookup.set(key, meta);
  }
  return { entries, lookup };
}

/** The file as last read, re-read when its time or size changes. Null when there is none to use. */
function load(root: string): Parsed | null {
  const full = join(root, MIGRATION_META_FILE);
  const stat = lstatSync(full, { throwIfNoEntry: false });
  if (!stat?.isFile()) {
    cache.delete(root);
    return null;
  }
  const known = cache.get(root);
  if (known && known.mtimeMs === stat.mtimeMs && known.size === stat.size) return known.parsed;
  const bytes = readCapped(full);
  const parsed = bytes ? parse(bytes) : null;
  cache.set(root, { mtimeMs: stat.mtimeMs, size: stat.size, parsed });
  return parsed;
}

/** What `migration-meta.json` says of one note, or null when it says nothing. */
export function migratedMeta(root: string, notePath: string): MigratedMeta | null {
  return load(root)?.lookup.get(notePath) ?? null;
}

/** {@link migratedMeta} for many notes at once: the file is looked at once, not once per note. */
export function migratedMetaLookup(root: string): (notePath: string) => MigratedMeta | null {
  const lookup = load(root)?.lookup;
  return lookup ? (notePath) => lookup.get(notePath) ?? null : () => null;
}

/** A note's title, theme, tags and star: its own properties first, then `migration-meta.json`. */
export interface ResolvedMeta {
  title: string | null;
  theme: string | null;
  tags: string[];
  starred: boolean;
}

/**
 * Merge a note's own properties with its `migration-meta.json` entry (when it has one). Each
 * property the note has wins, even when empty or `false`; the entry fills in the rest.
 */
export function resolveMeta(properties: readonly Property[], migrated: MigratedMeta | null): ResolvedMeta {
  const ownTitle = propertyText(properties, 'title')?.trim() || null;
  const ownTheme = propertyText(properties, 'theme');
  const ownStarred = propertyText(properties, 'starred');
  const hasTags = properties.some((p) => /^tags?$/i.test(p.key));
  return {
    title: ownTitle ?? migrated?.title ?? null,
    theme: ownTheme !== null ? ownTheme.trim() || null : (migrated?.theme ?? null),
    tags: hasTags ? tagsOf(properties) : (migrated?.tags ?? []),
    starred: ownStarred !== null ? ownStarred.trim().toLowerCase() === 'true' : migrated?.starred === true,
  };
}

/**
 * Rewrite the file's keys with `change` (which answers a key's new name, null to drop it, or the
 * key itself to keep it). Says whether the file changed. A file that couldn't be read is left
 * alone: rewriting it would lose what is in it.
 */
function rekey(root: string, change: (key: string) => string | null): boolean {
  const full = join(root, MIGRATION_META_FILE);
  const bytes = readCapped(full);
  if (!bytes) return false;
  const parsed = parse(bytes);
  if (!parsed) return false;
  let touched = false;
  const next: [string, unknown][] = [];
  for (const [key, value] of parsed.entries) {
    const to = change(key);
    if (to !== key) touched = true;
    if (to !== null) next.push([to, value]);
  }
  if (!touched) return false;
  writeFileAtomic(full, `${JSON.stringify(Object.fromEntries(next), null, 2)}\n`);
  cache.delete(root);
  return true;
}

/** Keys under `folder`, matched on whole names: `Garden` is not `Gardening`. */
const under = (key: string, folder: string): boolean => key.startsWith(`${folder}/`);

/**
 * A note was renamed or moved: its entry follows it. Made private (moved into `private/`), its
 * entry is dropped instead: the file is not private, so it must not name what is.
 */
export function moveMigratedNote(root: string, from: string, to: string): boolean {
  if (from === to) return false;
  const dest = isPrivate(to) ? null : to;
  // An entry already at `to` is for a note that isn't there: dropped, so the arriving note doesn't take its title.
  return rekey(root, (key) => (key === to ? null : key === from ? dest : key));
}

/** A folder was renamed or moved: the entries of every note in it follow. */
export function moveMigratedFolder(root: string, from: string, to: string): boolean {
  if (from === to) return false;
  // Entries already under `to` are for notes that aren't there (the folder didn't exist): dropped,
  // so the notes arriving don't take their titles.
  const priv = isPrivate(to);
  return rekey(root, (key) => (under(key, from) ? (priv ? null : `${to}${key.slice(from.length)}`) : under(key, to) ? null : key));
}

/** A folder was deleted: the entries of the notes in it go too, so a new folder there starts clean. */
export function forgetMigratedFolder(root: string, folder: string): boolean {
  return rekey(root, (key) => (under(key, folder) ? null : key));
}
