import { computed, DestroyRef, effect, inject, Injectable, signal } from '@angular/core';
import { CURRENT_NOTEBOOK } from '../api/notebooks';
import { olderTabs } from '../older/older-browser';
import * as L from './layout';

const KEY = 'markdown-notebook.workspace.';
/** A notebook id as the server makes them; anything else is not used in a storage key. */
const GOOD_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The open tabs and panes (see layout.ts), remembered per notebook in this browser.
 *
 * NotebookService is the only caller that opens and moves notes here; the workspace view calls
 * the rest (tabs, panes, the divider).
 */
@Injectable({ providedIn: 'root' })
export class WorkspaceService {
  readonly layout = signal<L.Layout>(L.emptyLayout());
  readonly activePath = computed(() => L.activePath(this.layout()));
  /** What is being dragged over the panes: a tab, or a note or file from the tree. */
  readonly drag = signal<L.Drag | null>(null);
  private key: string | null = null;
  /**
   * Asked before a change to the tabs that could stop showing a note: false holds the change back,
   * and `go` makes it after all (a note with unsaved text asks first: see note/note-view.ts).
   */
  leaveGuard: ((next: L.Layout, go: () => void) => boolean) | null = null;

  constructor() {
    effect(() => {
      const text = L.serializeLayout(this.layout());
      if (this.key) store(this.key, text);
    });
    if (typeof document === 'undefined') return;
    // A row dragged from the folder tree can be dropped on a pane (to open it there, or beside it).
    // The tree puts the row's path on the drag; it is read here as the drag starts.
    const start = (ev: DragEvent): void => {
      const from = ev.target instanceof Element ? ev.target.closest('app-tree-sidebar') : null;
      const path = from ? ev.dataTransfer?.getData('text/plain') : '';
      if (!path || !this.isOpenable(path)) return;
      // A moment later: changing the page during dragstart cancels the drag in Chrome.
      setTimeout(() => this.drag.set({ path }));
    };
    const end = (): void => this.drag.set(null);
    document.addEventListener('dragstart', start);
    document.addEventListener('dragend', end);
    document.addEventListener('drop', end);
    inject(DestroyRef).onDestroy(() => {
      document.removeEventListener('dragstart', start);
      document.removeEventListener('dragend', end);
      document.removeEventListener('drop', end);
    });
  }

  /** Whether a path dragged from the tree is something a tab can show (a note or a file, not a folder). */
  isOpenable: (path: string) => boolean = (path) => /\.md$/i.test(path);

  private apply(change: (l: L.Layout) => L.Layout, guarded = true): void {
    const next = change(this.layout());
    if (guarded && this.leaveGuard && !this.leaveGuard(next, () => this.apply(change, false))) return;
    this.layout.set(next);
  }

  /**
   * Bring back this notebook's tabs from last time, then show `wanted` (the note in the address)
   * on top of them. Without a usable notebook id nothing is remembered.
   */
  restore(notebookId: string | undefined, wanted: string | null): void {
    this.key = notebookId && GOOD_ID.test(notebookId) ? KEY + notebookId : null;
    // Nothing saved here yet: the tabs an older install had open in this browser, if any.
    const text = this.key ? (read(this.key) ?? olderTabsHere()) : null;
    const saved = L.parseLayout(text);
    if (!saved) return;
    let next = saved;
    if (wanted) {
      const pane = next.panes.findIndex((p) => p.tabs.some((t) => t.path === wanted));
      next = pane >= 0 ? L.activate(next, pane, next.panes[pane]!.tabs.findIndex((t) => t.path === wanted)) : L.openTab(next, wanted);
    }
    this.layout.set(next);
  }

  show(path: string): void {
    this.apply((l) => L.show(l, path));
  }
  openTab(path: string): void {
    this.apply((l) => L.openTab(l, path));
  }
  /** A new, empty tab in a pane (＋). */
  newTab(pane: number): void {
    this.apply((l) => L.openTab(L.focusPane(l, pane), null));
  }
  activate(pane: number, tab: number): void {
    this.apply((l) => L.activate(l, pane, tab));
  }
  focus(pane: number): void {
    this.apply((l) => L.focusPane(l, pane));
  }
  close(pane: number, tab: number): void {
    this.apply((l) => L.closeTab(l, pane, tab));
  }
  /** Close the tab shown in the focused pane. */
  closeActive(): void {
    this.apply((l) => L.closeTab(l, l.focus, l.panes[l.focus]!.active));
  }
  cycle(step: 1 | -1): void {
    this.apply((l) => L.cycle(l, step));
  }
  move(from: { pane: number; tab: number }, to: { pane: number; index: number }): void {
    this.apply((l) => L.moveTab(l, from, to));
  }
  /** A new pane to the right of `pane`, showing what it shows. */
  split(pane: number): void {
    this.apply((l) => L.split(L.focusPane(l, pane)));
  }
  dropBeside(drag: L.Drag, pane: number, side: 'left' | 'right'): void {
    this.apply((l) => L.dropBeside(l, drag, pane, side));
  }
  dropInto(drag: L.Drag, pane: number, index?: number): void {
    this.apply((l) => L.dropInto(l, drag, pane, index));
  }
  resize(pane: number, share: number): void {
    this.apply((l) => L.resize(l, pane, share));
  }
  /** The note was deleted: its tabs close without asking. */
  remove(path: string): void {
    this.apply((l) => L.removePath(l, path), false);
  }
  keepOnly(keep: (path: string) => boolean): void {
    this.apply((l) => L.keepOnly(l, keep), false);
  }

  /** Tabs follow a note or folder that moved; returns the open paths that moved, and where. */
  rename(from: string, to: string): [string, string][] {
    const { layout, moved } = L.rename(this.layout(), from, to);
    this.layout.set(layout);
    return moved;
  }
}

function olderTabsHere(): string | null {
  try {
    return olderTabs(localStorage, CURRENT_NOTEBOOK);
  } catch {
    return null;
  }
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, text: string): void {
  try {
    localStorage.setItem(key, text);
  } catch {
    // Storage full or turned off: the tabs last as long as the page.
  }
}
