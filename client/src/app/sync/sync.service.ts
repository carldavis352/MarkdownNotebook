import { computed, effect, inject, Injectable, signal, untracked } from '@angular/core';
import type { ConflictCompare, DeviceListing, SyncConflict, SyncStatus } from '../api/notebook-api';
import { kindOf } from '../files/files';
import { NotebookService } from '../notebook.service';
import { devicePathOf, nameOf, type TreeFile } from '../tree/tree-model';

/** How often who syncs this notebook, and its conflict copies, are looked at again. */
export const REFRESH_MS = 30_000;

/**
 * Peer sync as this page sees it (see docs/peer-sync.md): the devices that sync this notebook,
 * and the conflict copies sync kept beside notes that were changed in two places at once. Looked
 * at every 30 seconds, and again when a conflict copy appears or goes in the notebook.
 */
@Injectable({ providedIn: 'root' })
export class SyncService {
  private readonly notebook = inject(NotebookService);
  readonly status = signal<SyncStatus | null>(null);
  readonly conflicts = signal<SyncConflict[]>([]);
  /** What each computer keeps that the server only lists. */
  readonly listings = signal<DeviceListing[]>([]);
  /**
   * Files that are only on another computer, by notebook-relative path: the folder tree shows them
   * dimmed, with the computer's name.
   */
  readonly elsewhere = computed(() => {
    const out = new Map<string, { device: string; root: string; size: number }>();
    for (const l of this.listings()) for (const f of l.files) if (!out.has(f.path)) out.set(f.path, { device: l.device, root: l.root, size: f.size });
    return out;
  });
  /** The same, as the folder tree draws them: dimmed, with the device's name (see tree/tree-model.ts). */
  readonly elsewhereFiles = computed((): TreeFile[] =>
    [...this.elsewhere()].map(([path, f]) => ({ type: 'file', path, name: nameOf(path), size: f.size, kind: kindOf(nameOf(path)), onServer: false, device: f.device, devicePath: devicePathOf(f.root, path) })),
  );
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    // A change that names a conflict copy (made here, or arriving from another computer).
    effect(() => {
      const heard = this.notebook.heard();
      if (!heard) return;
      const h = heard.heard;
      const paths = h.kind === 'change' ? h.change.paths : [];
      if (h.kind !== 'change' || h.change.everything || paths.some((p) => p.includes('(conflict '))) untracked(() => void this.refreshConflicts());
    });
  }

  /** Start looking (once). */
  start(): void {
    if (this.timer) return;
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), REFRESH_MS);
  }

  async refresh(): Promise<void> {
    await Promise.all([this.refreshStatus(), this.refreshConflicts()]);
  }

  async refreshStatus(): Promise<void> {
    try {
      const status = await this.notebook.api.syncStatus();
      this.status.set(status);
      this.listings.set(await this.notebook.api.syncListing());
    } catch {
      // An older server, or no folder yet: nothing syncs this notebook.
      this.status.set(null);
      this.listings.set([]);
    }
  }

  async refreshConflicts(): Promise<void> {
    try {
      this.conflicts.set(await this.notebook.api.syncConflicts());
    } catch {
      this.conflicts.set([]);
    }
  }

  async compare(copy: string): Promise<ConflictCompare | null> {
    return this.run(() => this.notebook.api.syncCompare(copy));
  }

  /** A copy of a notebook on another server: allow its waiting deletes, or keep the files. */
  async decideDeletes(direction: 'local' | 'remote', allow: boolean): Promise<void> {
    const done = await this.run(() => this.notebook.api.replicaDeletes(direction, allow));
    if (done) await this.refreshStatus();
  }

  /** Keep one side. The note's open pages reload, and the list is looked at again. */
  async resolve(cmp: ConflictCompare, keep: 'original' | 'copy'): Promise<boolean> {
    const done = await this.run(() => this.notebook.api.syncResolve(cmp, keep));
    if (!done) return false;
    this.notebook.rewritten.set({ paths: new Set([done.original]) });
    await Promise.all([this.refreshConflicts(), this.notebook.refresh()]);
    return true;
  }

  private async run<T>(work: () => Promise<T>): Promise<T | null> {
    this.busy.set(true);
    this.error.set(null);
    try {
      return await work();
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      this.busy.set(false);
    }
  }
}
