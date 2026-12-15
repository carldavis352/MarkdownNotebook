import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import type { TreeFolder, TreeNode } from '../api/notebook-api';
import { perNotebook } from '../api/notebooks';
import { NotebookService } from '../notebook.service';
import { noteHref } from '../note-link';
import { wantsNewTab } from '../workspace/new-tab';
import { DialogService } from '../shared/dialog';
import {
  describeContents,
  findNode,
  folderContents,
  folderPaths,
  isPrivate,
  isTreeSort,
  join,
  nameProblem,
  parentOf,
  PRIVATE_DIR,
  sortTree,
  TREE_SORTS,
  type TreeSort,
} from './tree-model';

const SORT_KEY = 'markdown-notebook.tree-sort';
/** Which folders are open, per notebook. */
const OPEN_KEY = perNotebook('markdown-notebook.open-folders');

/**
 * The folder tree: open a note by clicking it; make, rename, move and delete notes and folders
 * from each row's menu (or by dragging a row onto a folder); choose the order.
 */
@Component({
  selector: 'app-tree-sidebar',
  imports: [NgTemplateOutlet],
  templateUrl: './tree-sidebar.html',
  styleUrl: './tree-sidebar.css',
  host: { '(document:click)': 'menu.set(null)', '(document:keydown.escape)': 'menu.set(null)' },
})
export class TreeSidebarComponent {
  private readonly notebook = inject(NotebookService);
  private readonly dialogs = inject(DialogService);

  readonly sorts = TREE_SORTS;
  readonly sort = signal<TreeSort>(readSort());
  readonly expanded = signal<Set<string>>(readOpenFolders());
  /** The row whose menu is showing. */
  readonly menu = signal<string | null>(null);
  /** The folder a row is being dragged over. */
  readonly dropTarget = signal<string | null>(null);
  readonly openPath = this.notebook.openPath;
  /** The link to a note (used when it is opened in a new tab). */
  readonly href = noteHref;
  readonly root = computed(() => {
    const tree = this.notebook.tree();
    return tree ? { ...tree, children: sortTree(tree.children, this.sort()) } : null;
  });
  private dragging: TreeNode | null = null;

  constructor() {
    // Show where the open note is, however it was opened (a search, Today, a link).
    effect(() => {
      const open = this.notebook.openPath();
      if (open) untracked(() => this.reveal(open));
    });
  }

  isOpen(folder: TreeFolder): boolean {
    return this.expanded().has(folder.path);
  }

  toggle(folder: TreeFolder): void {
    const next = new Set(this.expanded());
    if (!next.delete(folder.path)) next.add(folder.path);
    this.saveOpenFolders(next);
  }

  private reveal(path: string): void {
    const next = new Set(this.expanded());
    for (let p = parentOf(path); p; p = parentOf(p)) next.add(p);
    this.saveOpenFolders(next);
  }

  private saveOpenFolders(next: Set<string>): void {
    this.expanded.set(next);
    localStorage.setItem(OPEN_KEY, JSON.stringify([...next]));
  }

  setSort(value: string): void {
    if (!isTreeSort(value)) return;
    this.sort.set(value);
    localStorage.setItem(SORT_KEY, value);
  }

  /** Open a note; with Ctrl or the middle button, in a new tab. */
  openNote(path: string, ev?: MouseEvent): void {
    if (ev?.type === 'auxclick' && ev.button !== 1) return;
    ev?.preventDefault();
    this.notebook.open(path, { newTab: !!ev && wantsNewTab(ev) });
  }

  toggleMenu(ev: Event, path: string): void {
    ev.stopPropagation();
    this.menu.set(this.menu() === path ? null : path);
  }

  /** The folder a new note goes in: the open note's, or the top of the notebook. */
  private currentFolder(): string {
    const open = this.notebook.openPath();
    return open ? parentOf(open) : '';
  }

  async newNote(folder = this.currentFolder()): Promise<void> {
    this.menu.set(null);
    const ask = {
      title: 'New note',
      label: 'Name',
      value: 'Untitled',
      confirm: 'Create',
      message: folder ? `In ${folder}` : undefined,
      validate: (v: string) => nameProblem(v) ?? this.taken(folder, `${v.trim()}.md`),
    };
    // With templates in the notebook, the note can start from one.
    const templates = this.notebook.templates();
    const answer = templates.length
      ? await this.dialogs.promptWithChoice({
          ...ask,
          extra: { label: 'Start from', options: [{ value: '', label: 'A blank note' }, ...templates.map((t) => ({ value: t.name, label: `Template: ${t.name}` }))] },
        })
      : await this.dialogs.prompt(ask).then((value) => (value === null ? null : { value, choice: '' }));
    if (answer === null) return;
    if (folder) this.reveal(`${folder}/x`);
    await this.notebook.createNote(folder, answer.value, answer.choice);
  }

  async newFolder(parent = ''): Promise<void> {
    this.menu.set(null);
    const name = await this.dialogs.prompt({
      title: 'New folder',
      label: 'Name',
      value: 'New folder',
      confirm: 'Create',
      message: parent ? `In ${parent}` : undefined,
      validate: (v) => nameProblem(v) ?? this.taken(parent, v.trim()),
    });
    if (name === null) return;
    if (parent) this.reveal(`${parent}/x`);
    await this.notebook.createFolder(parent, name);
  }

  async rename(node: TreeNode): Promise<void> {
    this.menu.set(null);
    const isNote = node.type === 'note';
    const name = await this.dialogs.prompt({
      title: isNote ? 'Rename note' : 'Rename folder',
      label: 'Name',
      value: node.name,
      confirm: 'Rename',
      validate: (v) => {
        const next = v.trim();
        if (next === node.name) return null;
        // Changing only the case of a name is allowed: it is the same file.
        const clash = next.toLowerCase() === node.name.toLowerCase() ? null : this.taken(parentOf(node.path), isNote ? `${next}.md` : next);
        return nameProblem(v) ?? clash;
      },
    });
    if (name === null || name === node.name) return;
    const to = NotebookService.renamed(node.path, name, isNote);
    if (isNote) await this.notebook.moveNote(node.path, to);
    else await this.notebook.moveFolder(node.path, to);
  }

  async move(node: TreeNode): Promise<void> {
    this.menu.set(null);
    const root = this.notebook.tree();
    if (!root) return;
    // A folder can't go into itself, or into a folder inside it.
    const options = folderPaths(root)
      .filter((p) => node.type === 'note' || (p !== node.path && !p.startsWith(`${node.path}/`)))
      .map((p) => ({ value: p, label: p === '' ? `${root.name} (top level)` : p }));
    const folder = await this.dialogs.choose({ title: `Move “${node.name}”`, label: 'Move to folder', options, value: parentOf(node.path), confirm: 'Move' });
    if (folder !== null) await this.moveInto(node, folder);
  }

  private async moveInto(node: TreeNode, folder: string): Promise<void> {
    if (parentOf(node.path) === folder) return;
    const to = NotebookService.movedInto(node.path, folder);
    if (folder) this.reveal(`${folder}/x`);
    if (node.type === 'note') await this.notebook.moveNote(node.path, to);
    else await this.notebook.moveFolder(node.path, to);
  }

  readonly isPrivate = isPrivate;

  /** Move a note or folder into `private/`, where AI tools don't read it. It stays in the app. */
  async makePrivate(node: TreeNode): Promise<void> {
    this.menu.set(null);
    const what = node.type === 'note' ? 'note' : 'folder and everything in it';
    const sure = await this.dialogs.confirm({
      title: `Make “${node.name}” private?`,
      message: `This ${what} will be hidden from AI assistants. It moves to ${PRIVATE_DIR}/${node.path}: still here, still yours to read and edit, and still synced. Tools that read your notes for an AI (the export for AI tools, and the MCP server) skip that folder. Move it back out to undo.`,
      confirm: 'Hide from AI',
    });
    if (!sure) return;
    this.reveal(`${PRIVATE_DIR}/${node.path}`);
    await this.notebook.makePrivate(node.path, node.type);
  }

  async remove(node: TreeNode): Promise<void> {
    this.menu.set(null);
    const message =
      node.type === 'note'
        ? `“${node.name}” will be deleted from the notes folder. This can't be undone.`
        : `“${node.name}” and everything in it will be deleted. ${describeContents(folderContents(node))} This can't be undone.`;
    const sure = await this.dialogs.confirm({ title: node.type === 'note' ? 'Delete note?' : 'Delete folder?', message, confirm: 'Delete', danger: true });
    if (!sure) return;
    if (node.type === 'note') await this.notebook.deleteNote(node.path);
    else await this.notebook.deleteFolder(node.path);
  }

  /** "Already there" when a name is used in a folder, by the tree as last read. */
  private taken(folder: string, name: string): string | null {
    const root = this.notebook.tree();
    const parent = root && findNode(root, folder);
    if (!parent || parent.type !== 'folder') return null;
    const lower = join(folder, name).toLowerCase();
    return parent.children.some((c) => c.path.toLowerCase() === lower) ? 'Something with that name is already there.' : null;
  }

  // ---- dragging a row onto a folder ----

  dragStart(ev: DragEvent, node: TreeNode): void {
    this.dragging = node;
    ev.dataTransfer?.setData('text/plain', node.path);
    if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move';
  }

  dragOver(ev: DragEvent, folder: string): void {
    const node = this.dragging;
    if (!node || (node.type === 'folder' && (folder === node.path || folder.startsWith(`${node.path}/`)))) return;
    ev.preventDefault();
    ev.stopPropagation();
    this.dropTarget.set(folder);
  }

  async drop(ev: DragEvent, folder: string): Promise<void> {
    ev.preventDefault();
    ev.stopPropagation();
    const node = this.dragging;
    this.dragEnd();
    if (node) await this.moveInto(node, folder);
  }

  dragEnd(): void {
    this.dragging = null;
    this.dropTarget.set(null);
  }
}

function readSort(): TreeSort {
  const saved = localStorage.getItem(SORT_KEY);
  return isTreeSort(saved) ? saved : 'name-asc';
}

function readOpenFolders(): Set<string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]');
    return new Set(Array.isArray(saved) ? saved.filter((s): s is string => typeof s === 'string') : []);
  } catch {
    return new Set();
  }
}
