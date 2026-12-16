import type { NotebookFile, TreeFolder } from '../api/notebook-api';

/**
 * Ranking for the find-or-create box (Ctrl+O): type part of a note's name and the note you mean
 * should be at the top. No Angular here, so the order can be tested on its own.
 */

export interface Findable {
  /** Notebook-relative, with `.md`. */
  path: string;
  /** The file name (without `.md` for a note). */
  name: string;
  /** A note's `title` property, when it has one: found by it too, and shown. */
  title?: string;
  modifiedMs: number;
  /** A file that is not a note (a PDF, a picture): its kind, for its icon. */
  file?: NotebookFile['kind'];
}

/** Every note in the tree. */
export function allNotes(tree: TreeFolder | null): Findable[] {
  const out: Findable[] = [];
  const walk = (folder: TreeFolder): void => {
    for (const child of folder.children) {
      if (child.type === 'folder') walk(child);
      else out.push({ path: child.path, name: child.name, modifiedMs: child.modifiedMs, ...(child.title ? { title: child.title } : {}) });
    }
  };
  if (tree) walk(tree);
  return out;
}

/** The files that are not notes, as things to find by name. */
export function allFiles(files: readonly NotebookFile[]): Findable[] {
  return files.map((f) => ({ path: f.path, name: f.path.slice(f.path.lastIndexOf('/') + 1), modifiedMs: f.modifiedMs ?? 0, file: f.kind }));
}

/** Whether every letter of `q` is in `name`, in order. */
function inOrder(name: string, q: string): boolean {
  let i = 0;
  for (const c of name) if (c === q[i]) i++;
  return i === q.length;
}

/**
 * How well a note answers what was typed; 0 for not at all. Best: the exact name, then a name
 * starting with it, then one with it at the start of a word, then anywhere in the name, then a
 * name with all its words, then the folder path, then the letters merely in order.
 */
export function score(item: Findable, query: string): number {
  const byName = nameScore(item, item.name, query);
  return item.title ? Math.max(byName, nameScore(item, item.title, query)) : byName;
}

function nameScore(item: Findable, name: string, query: string): number {
  const q = query.trim().toLowerCase().replace(/\.md$/, '');
  if (!q) return 1;
  const words = q.split(/\s+/);
  const n = name.toLowerCase();
  const path = item.path.toLowerCase().replace(/\.md$/, '');
  if (n === q || path === q) return 100;
  const at = n.indexOf(q);
  if (at === 0) return 90;
  if (at > 0) return /[^\p{L}\p{N}]/u.test(n.charAt(at - 1)) ? 80 : 70;
  if (words.every((w) => n.includes(w))) return 60;
  if (words.every((w) => path.includes(w))) return 50;
  if (q.length > 2 && inOrder(n, q.replace(/\s+/g, ''))) return 20;
  return 0;
}

/** The best matches first; equal ones by most recently changed, then by path. With no query: the most recent. */
export function rank<T extends Findable>(items: readonly T[], query: string, limit: number): T[] {
  return items
    .map((item) => ({ item, s: score(item, query) }))
    .filter((r) => r.s > 0)
    .sort((a, b) => b.s - a.s || b.item.modifiedMs - a.item.modifiedMs || a.item.path.localeCompare(b.item.path))
    .slice(0, limit)
    .map((r) => r.item);
}

/**
 * The note a typed name would be made as, or null when nothing usable was typed. A name with a
 * slash is a path from the top of the notebook; a bare name goes in `folder` (the open note's).
 */
export function createPath(query: string, folder: string): string | null {
  const typed = query
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.md$/i, '')
    .split('/')
    .map((part) => part.trim())
    .join('/');
  if (!typed || typed.split('/').some((part) => !part)) return null;
  return `${typed.includes('/') || !folder ? typed : `${folder}/${typed}`}.md`;
}
