import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { readTree } from './folders.js';
import { codeMask, indexNotes, markdownLinks, markdownTarget, resolveWikilink, wikilinks, type MarkdownLink, type NoteIndex, type WikiLink } from './links.js';
import { MAX_NOTE_BYTES } from './search.js';

/**
 * Which notes link to which. Each note's links are kept in memory while its time and size stay the
 * same, so asking "what links here" on every note opened reads only what changed.
 */

export interface NoteLinks {
  path: string;
  text: string;
  wiki: WikiLink[];
  markdown: MarkdownLink[];
}

const cache = new Map<string, { modifiedMs: number; size: number; links: NoteLinks }>();

/** Every note (outside `hidden` folders and dot folders) with its links, read fresh where it changed. */
export function allNoteLinks(root: string, hidden: string[]): NoteLinks[] {
  const out: NoteLinks[] = [];
  const seen = new Set<string>();
  readTree(root, basename(root), hidden, (note, size, full) => {
    seen.add(full);
    const hit = cache.get(full);
    if (hit && hit.modifiedMs === note.modifiedMs && hit.size === size) {
      out.push(hit.links);
      return;
    }
    let text = '';
    try {
      // A very large note is not read for links (as search doesn't read it).
      if (size <= MAX_NOTE_BYTES) text = readFileSync(full, 'utf8');
    } catch {
      return;
    }
    const mask = codeMask(text);
    const links = { path: note.path, text, wiki: wikilinks(text, mask), markdown: markdownLinks(text, mask) };
    cache.set(full, { modifiedMs: note.modifiedMs, size, links });
    out.push(links);
  });
  for (const key of cache.keys()) if (!seen.has(key)) cache.delete(key);
  return out;
}

export interface Backlink {
  /** The note that links here. */
  path: string;
  /** How many of its links lead here. */
  count: number;
  /** The line with its first such link, shortened. Plain text. */
  snippet: string;
}

const SNIPPET = 160;

/** The line around `at`, at most {@link SNIPPET} characters, centred on it. */
function lineAround(text: string, at: number): string {
  const start = text.lastIndexOf('\n', at - 1) + 1;
  let end = text.indexOf('\n', at);
  if (end < 0) end = text.length;
  const from = Math.max(start, Math.min(at - SNIPPET / 2, end - SNIPPET));
  const to = Math.min(end, from + SNIPPET);
  return `${from > start ? '…' : ''}${text.slice(from, to).trim()}${to < end ? '…' : ''}`;
}

/**
 * The note a Markdown link leads to: from the note's own folder, or failing that from the top of
 * the notebook (as Obsidian writes them). Null when it names no note there is.
 */
export function markdownNote(index: NoteIndex, href: string, from: string): { path: string; fromTop: boolean } | null {
  const near = markdownTarget(href, from);
  const found = (p: string | null) => (p === null ? undefined : index.byPath.get(p.slice(0, -3).toLowerCase()));
  const path = found(near);
  if (path) return { path, fromTop: href.startsWith('/') };
  const top = found(markdownTarget(href.startsWith('/') ? href : `/${href}`, from));
  return top ? { path: top, fromTop: true } : null;
}

/** Where each link in a note leads (notes only). */
export function targetsOf(note: NoteLinks, index: NoteIndex): { at: number; path: string }[] {
  const out: { at: number; path: string }[] = [];
  for (const w of note.wiki) {
    const path = resolveWikilink(index, w.target);
    if (path) out.push({ at: w.from, path });
  }
  for (const m of note.markdown) {
    const path = markdownNote(index, m.href, note.path)?.path;
    if (path) out.push({ at: m.from, path });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** The notes that link to `path`, most links first, then by path. A note's links to itself don't count. */
export function backlinks(root: string, path: string, hidden: string[]): Backlink[] {
  const notes = allNoteLinks(root, hidden);
  const index = indexNotes(notes.map((n) => n.path));
  const out: Backlink[] = [];
  for (const note of notes) {
    if (note.path === path) continue;
    const here = targetsOf(note, index).filter((t) => t.path === path);
    if (here.length) out.push({ path: note.path, count: here.length, snippet: lineAround(note.text, here[0]!.at) });
  }
  return out.sort((a, b) => b.count - a.count || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
