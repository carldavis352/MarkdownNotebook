import type { TreeFolder } from '../api/notebook-api';

/**
 * Wikilinks in the browser: `[[Tomato soup]]`, `[[Recipes/Tomato soup]]`, `[[Tomato soup|the
 * soup]]`, `[[Tomato soup#Method]]`. Found the way Obsidian (and the server, in
 * server/src/notes/links.ts, which keeps the same rules) finds them: the full path, then a path that
 * ends with it, then the name alone; case ignored; the shortest path wins when several fit.
 * Resolved here, from the folder tree the app already has, so a note full of links draws at once.
 */

/** A target tidied for comparing: trimmed, forward slashes, no `./`, no trailing `/` or `.md`. */
export function normalizeTarget(raw: string): string {
  let t = raw.trim().replace(/\\/g, '/');
  while (t.startsWith('./')) t = t.slice(2);
  while (t.endsWith('/')) t = t.slice(0, -1);
  if (t.toLowerCase().endsWith('.md')) t = t.slice(0, -3);
  return t.trim();
}

/** `Target#heading|label`, in Obsidian's order (the label may hold a `#`). */
export function splitLink(inner: string): { target: string; heading: string; label: string } {
  const pipe = inner.indexOf('|');
  const head = pipe < 0 ? inner : inner.slice(0, pipe);
  const hash = head.indexOf('#');
  return {
    target: normalizeTarget(hash < 0 ? head : head.slice(0, hash)),
    heading: hash < 0 ? '' : head.slice(hash + 1).trim(),
    label: pipe < 0 ? '' : inner.slice(pipe + 1).trim(),
  };
}

export interface FoundLink {
  /** `[[` to `]]`, as offsets into the text searched. */
  from: number;
  to: number;
  target: string;
  heading: string;
  label: string;
  embed: boolean;
}

/** Link suggestions shown at once, as in the original. */
export const MAX_SUGGESTIONS = 8;

const MAX_LINK = 1000;

/**
 * The wikilinks in a piece of text (a line, say), in one pass: each `[[` is followed only until a
 * new line, another `[`, or its `]]`.
 */
export function findWikilinks(text: string): FoundLink[] {
  const out: FoundLink[] = [];
  for (let p = text.indexOf('[['); p >= 0; p = text.indexOf('[[', p)) {
    let q = p + 2;
    let end = -1;
    for (; q < text.length && q - p <= MAX_LINK; q++) {
      const c = text.charCodeAt(q);
      if (c === 10 || c === 91) break;
      if (c === 93) {
        if (text.charCodeAt(q + 1) === 93) end = q;
        break;
      }
    }
    if (end < 0) {
      p = Math.max(q, p + 2);
      continue;
    }
    const link = splitLink(text.slice(p + 2, end));
    if (link.target) out.push({ from: p, to: end + 2, ...link, embed: p > 0 && text.charCodeAt(p - 1) === 33 });
    p = end + 2;
  }
  return out;
}

const stem = (path: string): string => path.replace(/\.md$/i, '');
export const noteName = (path: string): string => stem(path).slice(path.lastIndexOf('/') + 1);

function byDepth(a: string, b: string): number {
  return a.split('/').length - b.split('/').length || a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

/** Every note path in a tree. */
export function notePaths(tree: TreeFolder | null): string[] {
  const out: string[] = [];
  const walk = (folder: TreeFolder): void => {
    for (const c of folder.children) {
      if (c.type === 'note') out.push(c.path);
      else walk(c);
    }
  };
  if (tree) walk(tree);
  return out;
}

export interface Suggestion {
  name: string;
  path: string;
  /** What to write between the brackets: the name, or the path when the name would find another note. */
  insert: string;
}

/** The notebook's notes, for finding the one a link names. */
export class NoteIndex {
  private readonly byPath = new Map<string, string>();
  private readonly byName = new Map<string, string[]>();

  constructor(readonly paths: readonly string[] = []) {
    for (const path of paths) {
      this.byPath.set(stem(path).toLowerCase(), path);
      const key = noteName(path).toLowerCase();
      const list = this.byName.get(key);
      if (list) list.push(path);
      else this.byName.set(key, [path]);
    }
    for (const list of this.byName.values()) list.sort(byDepth);
  }

  /** The note a wikilink target names, or null. */
  resolve(target: string): string | null {
    const key = normalizeTarget(target).toLowerCase();
    if (!key) return null;
    if (key.includes('/')) {
      const exact = this.byPath.get(key);
      if (exact) return exact;
      const tail = `/${key}`;
      return this.paths.filter((p) => stem(p).toLowerCase().endsWith(tail)).sort(byDepth)[0] ?? null;
    }
    return this.byName.get(key)?.[0] ?? null;
  }

  /** Notes for a half-typed `[[`: names starting with it first, then names holding it, then paths. */
  suggest(query: string, limit = MAX_SUGGESTIONS): Suggestion[] {
    const needle = normalizeTarget(query).toLowerCase();
    const scored: { path: string; rank: number }[] = [];
    for (const path of this.paths) {
      const name = noteName(path).toLowerCase();
      const rank = !needle || name.startsWith(needle) ? 0 : name.includes(needle) ? 1 : stem(path).toLowerCase().includes(needle) ? 2 : -1;
      if (rank >= 0) scored.push({ path, rank });
    }
    scored.sort((a, b) => a.rank - b.rank || byDepth(a.path, b.path));
    return scored.slice(0, limit).map(({ path }) => {
      const name = noteName(path);
      return { name, path, insert: this.resolve(name) === path ? name : stem(path) };
    });
  }
}

/** The `[[` being typed before the cursor on its line (`[[Tom`), or null. */
export function typedLink(lineBefore: string): { from: number; query: string } | null {
  const open = lineBefore.lastIndexOf('[[');
  if (open < 0) return null;
  const query = lineBefore.slice(open + 2);
  if (query.length > 100 || /[[\]|#]/.test(query)) return null;
  return { from: open + 2, query };
}

/** Where a new note for an unresolved link goes: a path as written, or beside the note it's in. */
export function newNotePath(target: string, fromNote: string): string {
  const t = normalizeTarget(target);
  if (t.includes('/')) return `${t}.md`;
  const folder = fromNote.slice(0, Math.max(0, fromNote.lastIndexOf('/')));
  return folder ? `${folder}/${t}.md` : `${t}.md`;
}

/** Characters a wikilink can't hold in its target: such a note is linked with Markdown instead. */
export const NOT_IN_WIKILINK = /[[\]#|^]/;

/** A Markdown link from one note to another, relative and percent-encoded: `[Soup #2](../Soup%20%232.md)`. */
export function markdownLinkTo(from: string, to: string, label: string): string {
  const base = from.split('/').slice(0, -1);
  const target = to.split('/');
  let same = 0;
  while (same < base.length && same < target.length - 1 && base[same] === target[same]) same++;
  const href = [...base.slice(same).map(() => '..'), ...target.slice(same).map((p) => encodeURIComponent(p).replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))].join('/');
  return `[${label.replace(/[[\]\\]/g, '\\$&')}](${href})`;
}

