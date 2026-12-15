import type { TreeFolder, TreeNode } from '../api/notebook-api';

/** Small, framework-free helpers for the folder tree. */

export type TreeSort = 'name-asc' | 'name-desc' | 'modified-new' | 'modified-old' | 'created-new' | 'created-old';

export const TREE_SORTS: readonly { id: TreeSort; label: string }[] = [
  { id: 'name-asc', label: 'Name (A to Z)' },
  { id: 'name-desc', label: 'Name (Z to A)' },
  { id: 'modified-new', label: 'Modified (newest first)' },
  { id: 'modified-old', label: 'Modified (oldest first)' },
  { id: 'created-new', label: 'Created (newest first)' },
  { id: 'created-old', label: 'Created (oldest first)' },
];

export const isTreeSort = (value: unknown): value is TreeSort => TREE_SORTS.some((s) => s.id === value);

const byName = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
/** A note named like a date (a daily note). */
const DATED = /^\d{4}-\d{2}-\d{2}/;

/**
 * Each folder's contents in the chosen order. Folders stay above notes and go by name, since a
 * folder's own times say little about what is in it. By name A to Z, notes named by date (daily
 * notes) come newest first, the way a journal reads.
 */
export function sortTree(nodes: readonly TreeNode[], sort: TreeSort): TreeNode[] {
  const down = sort === 'name-desc' || sort.endsWith('-new') ? -1 : 1;
  const time = (n: TreeNode): number => (n.type === 'note' ? (sort.startsWith('created') ? n.createdMs : n.modifiedMs) : 0);
  const order = (a: TreeNode, b: TreeNode): number => {
    if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
    if (a.type === 'folder' || sort.startsWith('name')) {
      if (sort === 'name-asc' && DATED.test(a.name) && DATED.test(b.name)) return byName(b.name, a.name);
      return byName(a.name, b.name) * (sort === 'name-desc' ? -1 : 1);
    }
    return (time(a) - time(b)) * down || byName(a.name, b.name);
  };
  return nodes.map((n) => (n.type === 'folder' ? { ...n, children: sortTree(n.children, sort) } : n)).sort(order);
}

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
