import { closeSync, openSync, readSync } from 'node:fs';
import { readTree, type TreeFolder } from './folders.js';
import { readProperties, type Property } from './frontmatter.js';
import { migratedMetaLookup, resolveMeta, type MigratedMeta } from './migration-meta.js';

/**
 * What the tree shows of a note besides its name: the `title` property (shown instead of the file
 * name), `starred: true` (a ★ beside it) and the `theme` property (shown in Insights' recently
 * edited list). Only the top of each note is read, and what was read
 * is kept while the file's time and size stay the same, so drawing the tree again costs a look at
 * each file's time and size. A property a note doesn't have can come from the notebook's
 * `migration-meta.json`, left by older installs (see migration-meta.ts).
 */

export interface NoteMeta {
  title: string | null;
  starred: boolean;
  theme: string | null;
}

/** A theme longer than this is cut short for the tree: it is a line, not a paragraph. */
export const THEME_CHARS = 200;

/** Frontmatter longer than this is not read for the tree (the note still opens). */
export const META_BYTES = 64 * 1024;

interface Known {
  /** The note's own properties that the tree uses. */
  own: Property[];
  modifiedMs: number;
  size: number;
}

/** The properties the tree (and migration-meta.json) cares about. */
const TREE_KEYS = /^(title|theme|starred)$/i;

/** Per notebook folder: what is known of each note, by path. */
const cache = new Map<string, Map<string, Known>>();

/** How much of a note is read first; more (up to META_BYTES) only while its frontmatter goes on. */
export const FIRST_BYTES = 4 * 1024;

/** Whether `text` (the top of a note) has frontmatter still open: `---` first, and no closing `---` yet. */
function frontmatterOpen(text: string): boolean {
  if (!text.startsWith('---')) return false;
  const lines = text.split('\n');
  // The last line may be cut short, so it can't close the frontmatter.
  return !lines.slice(1, -1).some((line) => /^---[ \t]*\r?$/.test(line));
}

/** The top of a file, as text: what holds its frontmatter. '' when it can't be read (gone since it was listed). */
function head(full: string, size: number): string {
  let fd: number | null = null;
  try {
    fd = openSync(full, 'r');
    let buf = Buffer.alloc(Math.min(size, FIRST_BYTES));
    let read = readSync(fd, buf, 0, buf.length, 0);
    if (read === buf.length && size > read && frontmatterOpen(buf.toString('utf8'))) {
      const more = Buffer.alloc(Math.min(size, META_BYTES));
      buf.copy(more);
      read += readSync(fd, more, read, more.length - read, read);
      buf = more;
    }
    return buf.subarray(0, read).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

const ownProperties = (text: string): Property[] => (text.startsWith('---') ? readProperties(text).filter((p) => TREE_KEYS.test(p.key)) : []);

function metaFrom(own: readonly Property[], migrated: MigratedMeta | null): NoteMeta {
  const { title, starred, theme } = resolveMeta(own, migrated);
  return { title, starred, theme: [...(theme ?? '')].slice(0, THEME_CHARS).join('') || null };
}

/** A note's title, star and theme, from its frontmatter text (and its migration-meta.json entry, when given). */
export function metaOf(text: string, migrated: MigratedMeta | null = null): NoteMeta {
  return metaFrom(ownProperties(text), migrated);
}

/**
 * The tree, with each note's `title` (when it has one) and `starred` (when it is). `hidden` lists
 * folders the app keeps for itself, as for readTree.
 */
export function readTreeWithMeta(root: string, name: string, hidden: string[] = []): TreeFolder {
  const known = cache.get(root);
  const seen = new Map<string, Known>();
  const migrated = migratedMetaLookup(root);
  const tree = readTree(root, name, hidden, (note, size, full) => {
    let read = known?.get(note.path);
    if (!read || read.modifiedMs !== note.modifiedMs || read.size !== size) {
      read = { own: ownProperties(head(full, size)), modifiedMs: note.modifiedMs, size };
    }
    seen.set(note.path, read);
    // Looked up each time (in a parsed copy of the file), so an edit to that file shows at once.
    const meta = metaFrom(read.own, migrated(note.path));
    if (meta.title) note.title = meta.title;
    if (meta.starred) note.starred = true;
    if (meta.theme) note.theme = meta.theme;
  });
  // Rebuilt each time, so deleted notes are let go.
  cache.set(root, seen);
  return tree;
}
