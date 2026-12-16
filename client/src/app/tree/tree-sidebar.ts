import { NgTemplateOutlet } from '@angular/common';
import { afterNextRender, Component, computed, Directive, effect, ElementRef, inject, signal, untracked } from '@angular/core';
import { perNotebook } from '../api/notebooks';
import { HistoryHealthService } from '../history/history-health';
import { NotebookService } from '../notebook.service';
import { wantsNewTab } from '../workspace/new-tab';
import { KIND_ICON, formatSize } from '../files/files';
import { copyText } from '../markdown/clipboard';
import {
  findNode,
  folderPaths,
  isPrivate,
  isTreeSort,
  join,
  nameProblem,
  nodeLabel,
  parentOf,
  sortTree,
  TREE_SORTS,
  withFiles,
  type DisplayFolder,
  type DisplayNode,
  type TreeFile,
  type TreeSort,
} from './tree-model';

const SORT_KEY = 'markdown-notebook.tree-sort';
/** Which folders are open, per notebook. */
const OPEN_KEY = perNotebook('markdown-notebook.open-folders');
/** How near the top or bottom a drag must get before the tree scrolls, and by how much each time. */
const DRAG_SCROLL_EDGE_PX = 48;
const DRAG_SCROLL_STEP_PX = 24;

type Kind = 'note' | 'folder';
/** A note or folder row: what the row's buttons act on. */
type Row = { type: Kind; path: string; name: string };

/** Puts the cursor in a box as it appears, at the end of what it holds. */
@Directive({ selector: '[appFocus]' })
export class FocusOnShowDirective {
  constructor() {
    const box = inject<ElementRef<HTMLInputElement>>(ElementRef).nativeElement;
    afterNextRender(() => {
      box.focus();
      box.setSelectionRange?.(box.value.length, box.value.length);
    });
  }
}

/**
 * The folder tree, as in the original app. A row's buttons show when the pointer is over it (on a
 * touch screen, behind ⋯): new notes and folders, rename and delete happen in the tree itself, in a
 * box that takes Enter to finish and Esc (or clicking away) to stop. A note shows its `title`
 * property when it has one, and a ★ when it is starred. Notes and folders can be dragged onto a
 * folder. The order is chosen under ⇅ Sort.
 */
import { SyncService } from '../sync/sync.service';
@Component({
  selector: 'app-tree-sidebar',
  imports: [NgTemplateOutlet, FocusOnShowDirective],
  templateUrl: './tree-sidebar.html',
  styleUrl: './tree-sidebar.css',
  host: { '(document:keydown.escape)': 'sorting.set(false)' },
})
export class TreeSidebarComponent {
  readonly notebook = inject(NotebookService);
  private readonly history = inject(HistoryHealthService);
  /** Files only another computer keeps (peer sync's listings), shown dimmed. */
  private readonly sync = inject(SyncService);

  readonly sorts = TREE_SORTS;
  readonly sort = signal<TreeSort>(readSort());
  /** Whether the sort menu is open. */
  readonly sorting = signal(false);
  readonly expanded = signal<Set<string>>(readOpenFolders());
  readonly openPath = this.notebook.openPath;
  readonly label = nodeLabel;
  readonly isPrivate = isPrivate;
  readonly parentOf = parentOf;
  /** The tree as drawn: the notes and folders, with the other files placed in them, in order. */
  readonly root = computed(() => {
    const tree = this.notebook.tree();
    return tree ? { children: sortTree(withFiles(tree, this.notebook.files(), this.sync.elsewhereFiles()), this.sort()) } : null;
  });
  /** Every folder, for the move picker. */
  readonly folders = computed(() => {
    const tree = this.notebook.tree();
    return tree ? folderPaths(tree).filter((p) => p !== '') : [];
  });
  /** Version history keeps deleted notes, so a delete can be undone from it. */
  readonly historyOn = computed(() => this.history.status()?.state === 'ready');

  /** Where the box for a new note or folder is: in which folder (`''` is the top), making what. */
  readonly creating = signal<{ dir: string; kind: Kind } | null>(null);
  /** Which row is being renamed. */
  readonly renaming = signal<{ path: string; kind: Kind } | null>(null);
  /** What is typed in the name box. */
  readonly newTitle = signal('');
  /** The template a new note starts from; `''` is a blank note. */
  readonly newTemplate = signal('');
  /** The note whose 🗑 was clicked once: a second click (on ✓) deletes it. */
  readonly confirmPath = signal<string | null>(null);
  /** The folder whose delete is being asked about. */
  readonly confirmFolder = signal<string | null>(null);
  /** The row whose "make private" is being asked about. */
  readonly confirmPrivate = signal<string | null>(null);
  /** The row showing its move picker, and the folder chosen in it. */
  readonly moving = signal<string | null>(null);
  readonly moveTarget = signal('');
  /** On a touch screen: the row whose buttons are showing (⋯). */
  readonly actionsFor = signal<string | null>(null);
  /** The row whose path was just copied, so its ⧉ shows a tick for a moment. */
  readonly copiedPath = signal<string | null>(null);
  /** What is being dragged, and the folder it is over. */
  readonly dragging = signal<Row | null>(null);
  readonly dropTarget = signal<string | null>(null);

  constructor() {
    // Show where the open note is, however it was opened (a search, Today, a link).
    effect(() => {
      const open = this.notebook.openPath();
      if (open) untracked(() => this.reveal(open));
    });
  }

  /** Left padding for a row at `depth`, in px. */
  indent(depth: number): number {
    return 8 + depth * 14;
  }

  /** The width of a box under a row at `depth`: the rest of the row, less a margin on the right. */
  boxWidth(depth: number): string {
    return `calc(100% - ${this.indent(depth) + 10}px)`;
  }

  isOpen(path: string): boolean {
    return this.expanded().has(path);
  }

  toggle(path: string): void {
    const next = new Set(this.expanded());
    if (!next.delete(path)) next.add(path);
    this.saveOpenFolders(next);
  }

  collapseAll(): void {
    this.saveOpenFolders(new Set());
  }

  /** Open every folder above `path`. */
  private reveal(path: string): void {
    const next = new Set(this.expanded());
    for (let p = parentOf(path); p; p = parentOf(p)) next.add(p);
    this.saveOpenFolders(next);
  }

  private saveOpenFolders(next: Set<string>): void {
    this.expanded.set(next);
    localStorage.setItem(OPEN_KEY, JSON.stringify([...next]));
  }

  setSort(value: TreeSort): void {
    this.sorting.set(false);
    if (!isTreeSort(value)) return;
    this.sort.set(value);
    localStorage.setItem(SORT_KEY, value);
  }

  /** Open a note; with Ctrl or the middle button, in a new tab. The right button opens nothing. */
  openNote(path: string, ev?: MouseEvent): void {
    if (ev?.button === 2 || (ev?.type === 'auxclick' && ev.button !== 1)) return;
    ev?.preventDefault();
    this.confirmPath.set(null);
    this.notebook.open(path, { newTab: !!ev && wantsNewTab(ev) });
  }

  openInNewTab(path: string, ev: Event): void {
    ev.stopPropagation();
    this.notebook.open(path, { newTab: true });
  }

  /** Show or hide a row's buttons (touch screens, where there is no hover). */
  toggleActions(path: string, ev: Event): void {
    ev.stopPropagation();
    this.actionsFor.set(this.actionsFor() === path ? null : path);
  }

  /** Only one box or question at a time. */
  private closeAll(): void {
    this.creating.set(null);
    this.renaming.set(null);
    this.confirmPath.set(null);
    this.confirmFolder.set(null);
    this.confirmPrivate.set(null);
    this.moving.set(null);
  }

  // ---- new notes and folders ----

  isCreating(dir: string, kind: Kind): boolean {
    const c = this.creating();
    return c !== null && c.dir === dir && c.kind === kind;
  }

  startCreate(dir: string, kind: Kind, ev: Event): void {
    ev.stopPropagation(); // not a click on the folder, which would close it
    this.closeAll();
    if (dir && !this.isOpen(dir)) this.toggle(dir);
    if (dir) this.reveal(`${dir}/x`);
    this.newTitle.set('');
    this.newTemplate.set('');
    this.creating.set({ dir, kind });
  }

  async commitCreate(): Promise<void> {
    const c = this.creating();
    const name = this.newTitle().trim();
    this.creating.set(null);
    if (!c || !name) return;
    const problem = nameProblem(name) ?? this.taken(c.dir, c.kind === 'note' ? `${name}.md` : name);
    if (problem) {
      this.notebook.notice.set({ text: problem, tone: 'error' });
      return;
    }
    if (c.kind === 'folder') {
      await this.notebook.createFolder(c.dir, name);
      const next = new Set(this.expanded());
      next.add(join(c.dir, name));
      this.saveOpenFolders(next);
    } else {
      await this.notebook.createNote(c.dir, name, this.newTemplate());
    }
  }

  /** Leaving the name box stops, unless it was for the template picker beside it (part of the same act). */
  createBlur(ev: FocusEvent): void {
    const next = ev.relatedTarget;
    if (next instanceof HTMLElement && next.closest('.from-template')) return;
    this.creating.set(null);
  }

  // ---- renaming ----

  /** Renaming changes the file's name (a note's title is its `title` property, changed in the note). */
  startRename(node: Row, ev: Event): void {
    ev.stopPropagation();
    this.closeAll();
    this.newTitle.set(node.name);
    this.renaming.set({ path: node.path, kind: node.type });
  }

  async commitRename(): Promise<void> {
    const r = this.renaming();
    const name = this.newTitle().trim();
    this.renaming.set(null);
    if (!r || !name) return;
    const isNote = r.kind === 'note';
    const current = findNode(this.notebook.tree()!, r.path)?.name;
    if (name === current) return;
    // Changing only the case of a name is allowed: it is the same file.
    const clash = name.toLowerCase() === current?.toLowerCase() ? null : this.taken(parentOf(r.path), isNote ? `${name}.md` : name);
    const problem = nameProblem(name) ?? clash;
    if (problem) {
      this.notebook.notice.set({ text: problem, tone: 'error' });
      return;
    }
    const to = NotebookService.renamed(r.path, name, isNote);
    if (isNote) await this.notebook.moveNote(r.path, to);
    else await this.notebook.moveFolder(r.path, to);
  }

  // ---- deleting ----

  askDelete(path: string, ev: Event): void {
    ev.stopPropagation();
    this.closeAll();
    this.confirmPath.set(path);
  }

  async remove(path: string, ev: Event): Promise<void> {
    ev.stopPropagation();
    this.confirmPath.set(null);
    await this.notebook.deleteNote(path);
  }

  /** Ask (or stop asking) about deleting a folder: 🗑 again cancels. */
  askDeleteFolder(path: string, ev: Event): void {
    ev.stopPropagation();
    const asking = this.confirmFolder() === path;
    this.closeAll();
    if (!asking) this.confirmFolder.set(path);
  }

  /** The end of "Delete <folder>…": how many notes go with it. */
  folderQuestion(folder: DisplayFolder): string {
    const count = (list: readonly DisplayNode[]): number => list.reduce((n, c) => n + (c.type === 'note' ? 1 : c.type === 'folder' ? count(c.children) : 0), 0);
    const n = count(folder.children);
    return n ? ` and its ${n} note${n === 1 ? '' : 's'}?` : '? It is empty.';
  }

  async confirmDeleteFolder(path: string, ev: Event): Promise<void> {
    ev.stopPropagation();
    this.confirmFolder.set(null);
    await this.notebook.deleteFolder(path);
  }

  // ---- copying a path ----

  /** Copy where a note, folder or file is on the server's disk: for an AI session or a terminal there. */
  async copyPath(path: string, kind: 'note' | 'folder' | 'file', ev: Event): Promise<void> {
    ev.stopPropagation();
    try {
      const { path: full } = await this.notebook.api.fullPath(path, kind);
      if (!(await copyText(full))) return;
    } catch (err) {
      this.notebook.fail(err);
      return;
    }
    this.copiedPath.set(path);
    setTimeout(() => {
      if (this.copiedPath() === path) this.copiedPath.set(null);
    }, 1500);
  }

  // ---- files ----

  fileIcon(file: TreeFile): string {
    return KIND_ICON[file.kind];
  }

  fileTitle(file: TreeFile): string {
    const size = formatSize(file.size);
    return file.onServer === false ? `${file.name}: ${size}, only on ${file.device ?? 'another device'}. The server lists it but does not store it.` : `${file.name}: ${size}`;
  }

  /**
   * Open a file in a tab: with Ctrl or the middle button, a new one. One only another device has
   * opens too, as in the original: its tab says where the file is and offers its path there.
   */
  openFile(file: TreeFile, ev?: MouseEvent): void {
    this.openNote(file.path, ev);
  }

  /** Copy a file's full path where it is: on the computer running the app, or on the device that has it. */
  async copyFilePath(file: TreeFile, ev: Event): Promise<void> {
    if (file.onServer !== false) return this.copyPath(file.path, 'file', ev);
    ev.stopPropagation();
    if (!file.devicePath || !(await copyText(file.devicePath))) return;
    this.copiedPath.set(file.path);
    setTimeout(() => {
      if (this.copiedPath() === file.path) this.copiedPath.set(null);
    }, 1500);
  }

  // ---- moving ----

  startMove(node: Row, ev: Event): void {
    ev.stopPropagation();
    const open = this.moving() === node.path;
    this.closeAll();
    if (open) return;
    // It starts on where it is, so Move stays off until something changes.
    this.moveTarget.set(parentOf(node.path));
    this.moving.set(node.path);
  }

  /** The folders a row can move into: not itself, nor a folder inside it. */
  moveOptions(node: Row): string[] {
    return this.folders().filter((p) => node.type === 'note' || (p !== node.path && !p.startsWith(`${node.path}/`)));
  }

  async commitMove(node: Row, ev: Event): Promise<void> {
    ev.stopPropagation();
    this.moving.set(null);
    await this.moveInto(node, this.moveTarget());
  }

  private async moveInto(node: Row, folder: string): Promise<void> {
    if (parentOf(node.path) === folder) return;
    const to = NotebookService.movedInto(node.path, folder);
    if (folder) this.reveal(`${folder}/x`);
    if (node.type === 'note') await this.notebook.moveNote(node.path, to);
    else await this.notebook.moveFolder(node.path, to);
  }

  // ---- making private ----

  askMakePrivate(path: string, ev: Event): void {
    ev.stopPropagation();
    const asking = this.confirmPrivate() === path;
    this.closeAll();
    if (!asking) this.confirmPrivate.set(path);
  }

  async confirmMakePrivate(node: Row, ev: Event): Promise<void> {
    ev.stopPropagation();
    this.confirmPrivate.set(null);
    await this.notebook.makePrivate(node.path, node.type);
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

  dragStart(ev: DragEvent, node: Row): void {
    // Not stopped here: the panes hear the drag start too, so a note can be dropped beside them.
    ev.dataTransfer?.setData('text/plain', node.path);
    if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move';
    this.dragging.set(node);
  }

  /** Whether dropping what is dragged on `folder` would do anything. */
  private canDropOn(folder: string): boolean {
    const node = this.dragging();
    if (!node || parentOf(node.path) === folder) return false;
    return node.type === 'note' || (folder !== node.path && !folder.startsWith(`${node.path}/`));
  }

  dragOver(ev: DragEvent, folder: string): void {
    if (!this.canDropOn(folder)) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
    this.dropTarget.set(folder);
  }

  dragLeave(ev: DragEvent, folder: string): void {
    const to = ev.relatedTarget;
    const row = ev.currentTarget;
    if (row instanceof Node && to instanceof Node && row.contains(to)) return;
    if (this.dropTarget() === folder) this.dropTarget.set(null);
  }

  async drop(ev: DragEvent, folder: string): Promise<void> {
    ev.preventDefault();
    ev.stopPropagation();
    const node = this.dragging();
    this.dragEnd();
    if (node && this.canDropOnNode(node, folder)) await this.moveInto(node, folder);
  }

  private canDropOnNode(node: Row, folder: string): boolean {
    return parentOf(node.path) !== folder && (node.type === 'note' || (folder !== node.path && !folder.startsWith(`${node.path}/`)));
  }

  /** Scroll the tree when a drag gets near its top or bottom, so any folder can be reached. */
  treeDragOver(ev: DragEvent): void {
    if (!this.dragging()) return;
    const list = ev.currentTarget;
    if (!(list instanceof HTMLElement)) return;
    const box = list.getBoundingClientRect();
    if (ev.clientY < box.top + DRAG_SCROLL_EDGE_PX) list.scrollTop -= DRAG_SCROLL_STEP_PX;
    else if (ev.clientY > box.bottom - DRAG_SCROLL_EDGE_PX) list.scrollTop += DRAG_SCROLL_STEP_PX;
    this.dragOver(ev, '');
  }

  dragEnd(): void {
    this.dragging.set(null);
    this.dropTarget.set(null);
  }
}

function readSort(): TreeSort {
  const saved = localStorage.getItem(SORT_KEY);
  return isTreeSort(saved) ? saved : 'default';
}

function readOpenFolders(): Set<string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]');
    return new Set(Array.isArray(saved) ? saved.filter((s): s is string => typeof s === 'string') : []);
  } catch {
    return new Set();
  }
}
