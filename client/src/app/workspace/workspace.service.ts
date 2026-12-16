import { computed, effect, Injectable, signal } from '@angular/core';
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
  }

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
    const saved = this.key ? L.parseLayout(read(this.key)) : null;
    if (!saved) return;
    let next = saved;
    if (wanted) {
      const pane = next.panes.findIndex((p) => p.tabs.includes(wanted));
      next = pane >= 0 ? L.activate(next, pane, next.panes[pane]!.tabs.indexOf(wanted)) : L.openTab(next, wanted);
    }
    this.layout.set(next);
  }

  show(path: string): void {
    this.apply((l) => L.show(l, path));
  }
  openTab(path: string): void {
    this.apply((l) => L.openTab(l, path));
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
  split(direction: L.Direction): void {
    this.apply((l) => L.split(l, direction));
  }
  closePane(pane: number): void {
    this.apply((l) => L.closePane(l, pane));
  }
  setRatio(ratio: number): void {
    this.apply((l) => L.setRatio(l, ratio));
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
