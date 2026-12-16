import type { NotebookFile, TreeFolder, TreeNode, TreeNote } from '../api/notebook-api';

/** Small, framework-free helpers for the folder tree. */

export type TreeSort = 'default' | 'name-asc' | 'name-desc' | 'modified-new' | 'modified-old' | 'created-new' | 'created-old';

/** The orders, in the menu's order, as in the original. `group` draws a line between kinds. */
export const TREE_SORTS: readonly { id: TreeSort; label: string; group: number }[] = [
  { id: 'default', label: 'Journal first, then name', group: 0 },
  { id: 'name-asc', label: 'File name (A to Z)', group: 1 },
  { id: 'name-desc', label: 'File name (Z to A)', group: 1 },
  { id: 'modified-new', label: 'Modified time (new to old)', group: 2 },
  { id: 'modified-old', label: 'Modified time (old to new)', group: 2 },
  { id: 'created-new', label: 'Created time (new to old)', group: 3 },
  { id: 'created-old', label: 'Created time (old to new)', group: 3 },
];

export const isTreeSort = (value: unknown): value is TreeSort => TREE_SORTS.some((s) => s.id === value);

const byName = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
/** A note named as a date (a daily note). */
const DATED = /^\d{4}-\d{2}-\d{2}$/;

/** A file that is not a note, as a row in the tree. */
export interface TreeFile extends NotebookFile {
  type: 'file';
  name: string;
  /** False for a file only another device has (listed by peer sync): shown dimmed; it opens to say where it is. */
  onServer?: boolean;
  /** Which device has it, when this computer does not. */
  device?: string;
  /** Its full path on that device, for Copy path. */
  devicePath?: string;
}

/** A folder as the tree draws it: its notes and folders, then its files. */
export interface DisplayFolder {
  type: 'folder';
  path: string;
  name: string;
  children: DisplayNode[];
  otherFiles: number;
  /** Not on this computer at all: only another device has anything in it. */
  virtual?: boolean;
}

export type DisplayNode = DisplayFolder | TreeNote | TreeFile;

/**
 * The tree with the notebook's other files (PDFs, pictures, text) placed in their folders, after
 * the notes and folders. `elsewhere` are files another device has and this one doesn't: a file in a
 * folder this computer doesn't have brings that folder along, marked virtual.
 */
export function withFiles(root: TreeFolder, files: readonly NotebookFile[], elsewhere: readonly TreeFile[] = []): DisplayNode[] {
  const copy = (list: readonly TreeNode[]): DisplayNode[] => list.map((n) => (n.type === 'folder' ? { ...n, children: copy(n.children) } : n));
  const top = copy(root.children);
  const lists = new Map<string, DisplayNode[]>([['', top]]);
  const index = (list: DisplayNode[]): void => {
    for (const n of list) {
      if (n.type !== 'folder') continue;
      lists.set(n.path, n.children);
      index(n.children);
    }
  };
  index(top);
  const listFor = (dir: string): DisplayNode[] => {
    const known = lists.get(dir);
    if (known) return known;
    const parent = listFor(parentOf(dir));
    const folder: DisplayFolder = { type: 'folder', path: dir, name: nameOf(dir), children: [], otherFiles: 0, virtual: true };
    parent.push(folder);
    lists.set(dir, folder.children);
    return folder.children;
  };
  const here = new Set(files.map((f) => f.path));
  const all: TreeFile[] = [
    ...files.map((f): TreeFile => ({ ...f, type: 'file', name: nameOf(f.path) })),
    ...elsewhere.filter((f) => !here.has(f.path)).map((f): TreeFile => ({ ...f, type: 'file', onServer: false })),
  ].sort((a, b) => byName(a.path, b.path));
  // Every folder first, then every file, so a folder's files follow its subfolders.
  for (const f of all) listFor(parentOf(f.path));
  for (const f of all) listFor(parentOf(f.path)).push(f);
  return top;
}

/**
 * Each folder's contents in the chosen order. Folders stay above notes and go by name whatever the
 * order, since a folder's own times say little about what is in it. `default` reads like a journal:
 * notes named as dates first, newest first, then the rest by name, then other files. Every other
 * order mixes notes and files together.
 */
export function sortTree<T extends DisplayNode>(nodes: readonly T[], sort: TreeSort): T[] {
  const down = sort === 'name-desc' || sort.endsWith('-new') ? -1 : 1;
  const time = (n: DisplayNode): number => {
    if (n.type === 'folder') return 0;
    const modified = n.modifiedMs ?? 0;
    return sort.startsWith('created') ? (n.createdMs ?? modified) : modified;
  };
  const rank = (n: DisplayNode): number => (n.type === 'folder' ? 0 : n.type === 'note' && DATED.test(n.name) ? 1 : n.type === 'note' ? 2 : 3);
  const order = (a: DisplayNode, b: DisplayNode): number => {
    if (a.type === 'folder' || b.type === 'folder') {
      if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
      return byName(a.name, b.name) * (sort === 'name-desc' ? -1 : 1);
    }
    if (sort === 'default') {
      const [ra, rb] = [rank(a), rank(b)];
      if (ra !== rb) return ra - rb;
      return ra === 1 ? byName(b.name, a.name) : byName(a.name, b.name);
    }
    if (sort.startsWith('name')) return byName(a.name, b.name) * down;
    return (time(a) - time(b)) * down || byName(a.name, b.name);
  };
  return nodes.map((n) => (n.type === 'folder' ? { ...n, children: sortTree(n.children as DisplayNode[], sort) } : n)).sort(order);
}

/** What the tree shows for a row: a note's `title` property, or else its name. */
export const nodeLabel = (node: DisplayNode): string => (node.type === 'note' ? node.title || node.name : node.name);

/** The node at `path`, if the tree has one. */
export function findNode(root: TreeFolder, path: string): TreeNode | null {
  if (path === '') return root;
  for (const child of root.children) {
    if (child.path === path) return child;
    if (child.type === 'folder' && path.startsWith(`${child.path}/`)) return findNode(child, path);
  }
  return null;
}

/** Every folder's path, the notebook itself (`''`) first, in tree order. */
export function folderPaths(root: TreeFolder): string[] {
  const out: string[] = [root.path];
  for (const child of root.children) if (child.type === 'folder') out.push(...folderPaths(child));
  return out;
}

/** What deleting a folder takes with it. */
export function folderContents(folder: TreeFolder): { notes: number; folders: number; files: number } {
  let notes = 0;
  let folders = 0;
  let files = folder.otherFiles;
  for (const child of folder.children) {
    if (child.type === 'note') notes++;
    else {
      const inner = folderContents(child);
      folders += 1 + inner.folders;
      notes += inner.notes;
      files += inner.files;
    }
  }
  return { notes, folders, files };
}

/**
 * A notebook path as a full path on another device, from the folder that device syncs: with `\\`
 * when that folder is a Windows one, else `/`. Empty when the device didn't say where its folder is.
 */
export function devicePathOf(root: string, path: string): string {
  const sep = root.includes('\\') && !root.startsWith('/') ? '\\' : '/';
  let end = root.length;
  while (end > 0 && (root[end - 1] === '/' || root[end - 1] === '\\')) end--;
  return root ? `${root.slice(0, end)}${sep}${path.split('/').join(sep)}` : '';
}

export const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));
export const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
export const join = (folder: string, name: string): string => (folder ? `${folder}/${name}` : name);
/** A note's name as people see it: no folder, no `.md`. */
export const noteTitle = (path: string): string => nameOf(path).replace(/\.md$/i, '');

/** "Nothing.", "1 note", "3 notes, 1 folder and 2 other files". */
export function describeContents(c: { notes: number; folders: number; files: number }): string {
  const parts = [
    c.notes ? `${c.notes} ${c.notes === 1 ? 'note' : 'notes'}` : '',
    c.folders ? `${c.folders} ${c.folders === 1 ? 'folder' : 'folders'}` : '',
    c.files ? `${c.files} other ${c.files === 1 ? 'file' : 'files'}` : '',
  ].filter(Boolean);
  if (parts.length === 0) return 'It is empty.';
  const last = parts.pop()!;
  return `It holds ${parts.length ? `${parts.join(', ')} and ${last}` : last}.`;
}

/**
 * Why a name typed for a note or folder can't be used, or null. The server checks again; this is
 * so the dialog can say so before anything is sent.
 */
export function nameProblem(name: string): string | null {
  if (!name.trim()) return 'Type a name.';
  // eslint-disable-next-line no-control-regex
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(name)) return 'A name cannot contain \\ / : * ? " < > |';
  if (name.startsWith('.')) return 'A name cannot start with a dot.';
  if (/[. ]$/.test(name)) return 'A name cannot end with a dot or a space.';
  if (name.length > 200) return 'That name is too long.';
  return null;
}

/** Where a path ends up when the folder `from` becomes `to`, or the path unchanged. */
export function movedPath(path: string, from: string, to: string): string {
  if (path === from) return to;
  return path.startsWith(`${from}/`) ? to + path.slice(from.length) : path;
}

/** The private area's folder (see server/src/notes/private.ts): hidden from AI tools, not from you. */
export const PRIVATE_DIR = 'private';

/** Whether a path is in the private area: its first folder is `private`, in any letter case. */
export function isPrivate(path: string): boolean {
  const first = path.split('/')[0] ?? '';
  let end = first.length;
  while (end > 0 && (first[end - 1] === '.' || first[end - 1] === ' ')) end--;
  return first.slice(0, end).toLowerCase() === PRIVATE_DIR;
}
