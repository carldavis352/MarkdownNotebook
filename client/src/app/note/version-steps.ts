import { computed, signal } from '@angular/core';
import type { NotebookApi, Version } from '../api/notebook-api';

/**
 * ↶ and ↷ in the note header: step a note back and forward through its saved versions (the version
 * history, see history/). Nothing is kept here but where in that list the note is: each step reads
 * a version and writes it back with an ordinary save, which a change made elsewhere stops, as it
 * would stop typing.
 *
 * The list is read once and then walked; it is not read again between steps, as every step is
 * itself saved and will become a version, which would move every place in a fresh list. Any other
 * change ends the walk (`reset`), and the list is read again once the change has settled.
 *
 * The note on disk is not always a version yet: history saves a version after a quiet spell. Then
 * the walk starts one place before the list (`-1`), and the first step back saves a version of the
 * note as it is first, so it can be stepped forward to again.
 */

type Api = Pick<NotebookApi, 'versions' | 'version' | 'saveVersion' | 'read'>;

/** How long after a change the list is read again. */
export const REFRESH_MS = 3500;

export class VersionSteps {
  private readonly list = signal<Version[] | null>(null);
  private readonly cursor = signal(0);
  readonly busy = signal(false);
  readonly canUndo = computed(() => {
    const list = this.list();
    return list !== null && this.cursor() + 1 < list.length;
  });
  readonly canRedo = computed(() => this.list() !== null && this.cursor() > 0);
  /** The history keeps this note: what a change replaces can be stepped back to. */
  readonly available = signal(false);
  private path: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private loads = 0;

  constructor(
    private readonly api: Api,
    private readonly refreshMs = REFRESH_MS,
  ) {}

  /** Read the note's versions, and see whether the note on disk is the newest of them. */
  async load(path: string): Promise<void> {
    this.cancelRefresh();
    if (this.path !== path) this.available.set(false);
    this.path = path;
    this.list.set(null);
    this.cursor.set(0);
    const load = ++this.loads;
    try {
      const list = (await this.api.versions(path)).versions.filter((v) => v.status !== 'D');
      const cursor = list.length ? await this.placeOf(path, list[0]!) : 0;
      if (load !== this.loads) return;
      this.list.set(list);
      this.cursor.set(cursor);
      this.available.set(list.length > 0);
    } catch {
      // No history (turned off, or not a git notebook): nothing to step through, and nothing to say.
      if (load === this.loads) {
        this.list.set([]);
        this.available.set(false);
      }
    }
  }

  /** 0 when the note on disk is `newest`, -1 when it has changed since. */
  private async placeOf(path: string, newest: Version): Promise<number> {
    const [now, then] = await Promise.all([this.api.read(path), this.api.version(newest.id, newest.path)]);
    return now.content === then.content ? 0 : -1;
  }

  /** The note changed (not by a step): the walk starts again from the note as it is, soon. */
  reset(): void {
    if (this.busy() || !this.path) return;
    this.loads++;
    this.list.set(null);
    this.cursor.set(0);
    this.cancelRefresh();
    const path = this.path;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.path === path) void this.load(path);
    }, this.refreshMs);
  }

  /** The note was renamed or moved by the app: its versions follow it. */
  moved(path: string): void {
    this.path = path;
  }

  /**
   * One step back (1) or forward (-1). `write` saves the version's text as the note's and says
   * whether it was saved; only then does the walk move. Resolves with whether it moved.
   */
  async step(delta: 1 | -1, write: (text: string) => Promise<boolean>): Promise<boolean> {
    const path = this.path;
    if (!path || this.busy() || !(delta > 0 ? this.canUndo() : this.canRedo())) return false;
    this.busy.set(true);
    try {
      if (delta > 0 && this.cursor() < 0) {
        // Keep the note as it is now as a version first, so ↷ can come back to it.
        await this.api.saveVersion();
        const list = (await this.api.versions(path)).versions.filter((v) => v.status !== 'D');
        this.list.set(list);
        this.cursor.set(list.length ? await this.placeOf(path, list[0]!) : 0);
        // Still not a version (too big for the history, say): stepping back would lose it.
        if (this.cursor() < 0 || !this.canUndo()) return false;
      }
      const next = this.cursor() + delta;
      const version = this.list()![next]!;
      const { content } = await this.api.version(version.id, version.path);
      if (this.path !== path || !(await write(content))) return false;
      this.cursor.set(next);
      return true;
    } finally {
      this.busy.set(false);
    }
  }

  dispose(): void {
    this.cancelRefresh();
    this.path = null;
    this.available.set(false);
    this.loads++;
  }

  private cancelRefresh(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
