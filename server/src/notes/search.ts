import { readFileSync } from 'node:fs';
import { readTree } from './folders.js';
import { bodyOf, propertyText, readProperties, tagsOf, type Property } from './frontmatter.js';
import { migratedMetaLookup, resolveMeta, type MigratedMeta } from './migration-meta.js';

/**
 * Search across every note: names, titles, tags and text. There is no database: notes are read
 * from the disk, and what search needs of each is kept in memory while the file's time and size
 * stay the same. The first search reads the notebook; after that a search costs a look at each
 * file's time and size, and re-reads only the notes that changed (in this app or anywhere else).
 *
 * A query is words, all of which must be found (in any case), with optional parts:
 *
 *   "exact phrase"   these words, together
 *   tag:garden       only notes tagged `garden` (or `garden/...`); `#garden` works too;
 *                    a tag with spaces in quotes: tag:"seed swap"
 *   is:starred       only notes with `starred: true` in their properties
 *
 * Best matches first: a note whose name is what was typed, then one whose name or title holds
 * it, then one whose name or title has every word, then matches in tags, and then notes that
 * only mention it in their text, the most mentions first. Equal matches: the newest first.
 */

export interface SearchHit {
  /** Notebook-relative, with `.md`. */
  path: string;
  /** The file name without `.md`. */
  name: string;
  /** The `title` property, when the note has one. */
  title: string | null;
  tags: string[];
  /** A line or two of the text around the first match (or the note's opening). */
  snippet: string;
  /** Where the best match was. */
  match: 'name' | 'title' | 'tag' | 'text';
  modifiedMs: number;
}

export interface SearchResult {
  hits: SearchHit[];
  /** How many notes matched, of which `hits` are the best `limit`. */
  total: number;
}

export interface Query {
  /** Lower-case words and phrases, each of which must be found. */
  terms: string[];
  /** Lower-case tags the note must have. */
  tags: string[];
  /** Only notes with `starred: true` (`is:starred`). Left out when not asked for. */
  starred?: true;
}

/** What search keeps of one note. */
interface Entry {
  modifiedMs: number;
  size: number;
  title: string | null;
  tags: string[];
  lowerTags: string[];
  starred: boolean;
  /** The text below the frontmatter, and in lower case for matching. */
  body: string;
  lower: string;
  /** The note's own title, tags and star properties, for filling in from migration-meta.json. */
  own: Property[];
  /** For an entry filled in from migration-meta.json: the note's own, as read from the file. */
  base?: Entry;
}

/** Per notebook folder: each note by path, and when the folder was last looked through. */
const cache = new Map<string, { notes: Map<string, Entry>; listedAt: number }>();

/**
 * Something in the notebook was changed through this app: the next search looks again at once.
 * (Changes made elsewhere are seen once `fresh` has passed.)
 */
export function notesChanged(): void {
  for (const c of cache.values()) c.listedAt = 0;
}

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;
const SNIPPET = 160;
/** A snippet is made from this much of the note around the match, however long the note is. */
const WINDOW = 2048;
/** Bigger notes are found by their name only: their text isn't read or kept in memory. */
export const MAX_NOTE_BYTES = 5 * 1024 * 1024;

export function parseQuery(q: string): Query {
  const terms: string[] = [];
  const tags: string[] = [];
  let starred = false;
  for (const m of q.toLowerCase().matchAll(/(?:tag:|#)"([^"]*)"?|"([^"]*)"?|(\S+)/g)) {
    // A tag with spaces in it, in quotes: tag:"seed swap".
    if (m[1] !== undefined) {
      const t = m[1].trim();
      if (t) tags.push(t);
      continue;
    }
    const phrase = m[2];
    if (phrase !== undefined) {
      const t = phrase.trim().replace(/\s+/g, ' ');
      if (t) terms.push(t);
      continue;
    }
    const word = m[3] ?? '';
    const tag = /^(?:tag:|#)(.+)$/.exec(word);
    if (word === 'is:starred') starred = true;
    else if (tag?.[1]) tags.push(tag[1].replace(/^#/, ''));
    else if (word !== 'tag:') terms.push(word);
  }
  return starred ? { terms, tags, starred } : { terms, tags };
}

function read(full: string, modifiedMs: number, size: number, known: Entry | undefined): Entry | null {
  if (known && known.modifiedMs === modifiedMs && known.size === size) return known;
  if (size > MAX_NOTE_BYTES) return { modifiedMs, size, title: null, tags: [], lowerTags: [], starred: false, body: '', lower: '', own: [] };
  let text: string;
  try {
    text = readFileSync(full, 'utf8');
  } catch {
    return null; // gone since the folder was listed: one note, not the whole search
  }
  const properties = readProperties(text);
  const tags = tagsOf(properties);
  const body = bodyOf(text);
  const starred = (propertyText(properties, 'starred') ?? '').trim().toLowerCase() === 'true';
  const own = properties.filter((p) => /^(title|tags?|starred|theme)$/i.test(p.key));
  return { modifiedMs, size, title: propertyText(properties, 'title') || null, tags, lowerTags: tags.map((t) => t.toLowerCase()), starred, body, lower: body.toLowerCase(), own };
}

/** An entry with what the note's own properties leave out filled in from migration-meta.json. */
function withMigrated(entry: Entry, migrated: MigratedMeta | null): Entry {
  if (!migrated) return entry;
  const { title, tags, starred } = resolveMeta(entry.own, migrated);
  return { ...entry, title, tags, lowerTags: tags.map((t) => t.toLowerCase()), starred, base: entry };
}

/**
 * Every note with what search needs of it, refreshed where the file changed. Within `freshMs` of
 * the last look, the notes known then are used as they are: typing a search sends a request per
 * pause, and looking through thousands of files each time adds up.
 */
function entries(root: string, hidden: string[], freshMs = 0): Map<string, Entry> {
  const known = cache.get(root);
  if (known && Date.now() - known.listedAt < freshMs) return known.notes;
  const notes = new Map<string, Entry>();
  const migrated = migratedMetaLookup(root);
  readTree(root, '', hidden, (note, size, full) => {
    const before = known?.notes.get(note.path);
    const entry = read(full, note.modifiedMs, size, before?.base ?? before);
    if (entry) notes.set(note.path, withMigrated(entry, migrated(note.path)));
  });
  // Rebuilt each time, so deleted notes are let go.
  cache.set(root, { notes, listedAt: Date.now() });
  return notes;
}

const hasTag = (tags: readonly string[], wanted: string): boolean => tags.some((t) => t === wanted || t.startsWith(`${wanted}/`));

function count(haystack: string, needle: string, max = 50): number {
  let n = 0;
  for (let at = haystack.indexOf(needle); at !== -1 && n < max; at = haystack.indexOf(needle, at + needle.length)) n++;
  return n;
}

/** A table's rule line, such as `| --- | :-: |`: only `-`, `:`, `|`, spaces and tabs, with a `-`. */
const isTableRule = (line: string): boolean => /^[ \t:|-]*$/.test(line) && line.includes('-');

/**
 * Markdown as the words a reader sees: no `#`, list marks, link targets, `**` or table rules.
 *
 * Every pattern here is written so it can't backtrack far (no two parts that can match the same
 * characters, and brackets inside brackets stop a match), because notes can hold anything and a
 * slow pattern on one note would hold up every request to the server.
 */
export function plainText(markdown: string): string {
  return markdown
    .split(/\r?\n/)
    .map((line) => (/^[ \t]*(?:```|~~~)/.test(line) || isTableRule(line) ? '' : line))
    .join('\n')
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|\d+[.)][ \t]+)/gm, '')
    .replace(/!\[\[[^[\]]*\]\]|!\[[^[\]]*\]\([^()[\]]*\)/g, '')
    .replace(/\[\[(?:[^[\]|]*\|)?([^[\]]*)\]\]/g, '$1')
    .replace(/\[([^[\]]*)\]\([^()[\]]*\)/g, '$1')
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/\|/g, ' ');
}

/**
 * A short, single-line piece of `body` around the first of `terms`, or its opening. Only a window
 * of the note around the match is looked at, so a long note costs no more than a short one.
 */
export function snippetOf(body: string, terms: readonly string[], lowerBody = body.toLowerCase()): string {
  let first = -1;
  for (const t of terms) {
    const i = lowerBody.indexOf(t);
    if (i !== -1 && (first === -1 || i < first)) first = i;
  }
  const start = first === -1 ? 0 : Math.max(0, first - WINDOW / 2);
  const end = Math.min(body.length, start + WINDOW);
  const snippet = snippetIn(body.slice(start, end), terms);
  const before = start > 0 && !snippet.startsWith('…') ? '…' : '';
  const after = end < body.length && !snippet.endsWith('…') ? '…' : '';
  return `${before}${snippet}${after}`;
}

function snippetIn(body: string, terms: readonly string[]): string {
  const flat = plainText(body).replace(/\s+/g, ' ').trim();
  const lower = flat.toLowerCase();
  let at = -1;
  for (const t of terms) {
    const i = lower.indexOf(t);
    if (i !== -1 && (at === -1 || i < at)) at = i;
  }
  if (at === -1) return flat.length > SNIPPET ? `${flat.slice(0, SNIPPET).trimEnd()}…` : flat;
  let from = Math.max(0, at - SNIPPET / 3);
  // Start at a word.
  if (from > 0) from = flat.indexOf(' ', from) + 1 || from;
  const to = Math.min(flat.length, from + SNIPPET);
  return `${from > 0 ? '…' : ''}${flat.slice(from, to).trim()}${to < flat.length ? '…' : ''}`;
}

/** How well a name or title answers the words typed; 0 when it doesn't hold them all. */
function nameRank(text: string, phrase: string, terms: readonly string[]): number {
  const n = text.toLowerCase();
  if (!n || !phrase) return 0;
  if (n === phrase) return 5;
  if (n.startsWith(phrase)) return 4;
  if (n.includes(phrase)) return 3;
  return terms.every((t) => n.includes(t)) ? 2 : 0;
}

export function searchNotes(root: string, q: string, { hidden = [] as string[], limit = DEFAULT_LIMIT, freshMs = 0 } = {}): SearchResult {
  const { terms, tags, starred } = parseQuery(q);
  if (terms.length === 0 && tags.length === 0 && !starred) return { hits: [], total: 0 };
  const phrase = terms.join(' ');
  const scored: { rank: number; mentions: number; hit: SearchHit; body: string; lower: string }[] = [];

  for (const [path, e] of entries(root, hidden, freshMs)) {
    if (!tags.every((t) => hasTag(e.lowerTags, t))) continue;
    if (starred && !e.starred) continue;
    const name = path.slice(path.lastIndexOf('/') + 1, -3);
    const where = path.toLowerCase();
    const title = (e.title ?? '').toLowerCase();
    const tagText = e.lowerTags.join(' ');
    if (!terms.every((t) => where.includes(t) || title.includes(t) || tagText.includes(t) || e.lower.includes(t))) continue;

    const byName = nameRank(name, phrase, terms);
    const byTitle = nameRank(title, phrase, terms);
    const byTag = terms.length > 0 && terms.every((t) => e.lowerTags.includes(t)) ? 1 : 0;
    const best = Math.max(byName, byTitle);
    // A name beats a title that matches as well; any of them beats a tag, which beats the text.
    const rank = best > 0 ? best * 2 + (byName >= byTitle ? 1 : 0) + 1 : byTag;
    const match: SearchHit['match'] = byName > 0 && byName >= byTitle ? 'name' : byTitle > 0 ? 'title' : byTag || (terms.length === 0 && (tags.length > 0 || starred)) ? 'tag' : 'text';
    scored.push({
      rank,
      mentions: terms.reduce((n, t) => n + count(e.lower, t), 0),
      hit: { path, name, title: e.title, tags: e.tags, snippet: '', match, modifiedMs: e.modifiedMs },
      body: e.body,
      lower: e.lower,
    });
  }

  scored.sort((a, b) => b.rank - a.rank || b.mentions - a.mentions || b.hit.modifiedMs - a.hit.modifiedMs || a.hit.path.localeCompare(b.hit.path));
  const max = Math.min(Math.max(1, Math.floor(limit) || DEFAULT_LIMIT), MAX_LIMIT);
  // Snippets only for the hits that are sent.
  return { hits: scored.slice(0, max).map((s) => ({ ...s.hit, snippet: snippetOf(s.body, terms, s.lower) })), total: scored.length };
}

/** Every tag in the notebook, with how many notes have it, most used first. */
export function listTags(root: string, hidden: string[] = [], freshMs = 0): { tag: string; count: number }[] {
  const counts = new Map<string, { tag: string; count: number }>();
  for (const e of entries(root, hidden, freshMs).values()) {
    for (const tag of new Set(e.tags)) {
      const key = tag.toLowerCase();
      const seen = counts.get(key) ?? { tag, count: 0 };
      seen.count++;
      counts.set(key, seen);
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}
