import { signal } from '@angular/core';
import type { NoteLayout } from '../api/notebook-api';
import { columnLayout } from './layout';

type Api = {
  layout(path: string): Promise<NoteLayout>;
  saveLayout(path: string, layout: NoteLayout, keepalive?: boolean): Promise<NoteLayout>;
};

/** Quiet time after the last move before the layout is saved: a drag is many moves, saved once. */
export const LAYOUT_SAVE_MS = 500;

/**
 * The layout of the note open in a pane: read when the note opens, saved a moment after it changes.
 * A layout is only an arrangement: it never conflicts, the newest wins, and when it can't be read
 * or saved the note still works as a column.
 */
export class LayoutSession {
  readonly layout = signal<NoteLayout>(columnLayout());
  private timer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;
  private gone = false;

  constructor(
    private path: string,
    private readonly api: Api,
    private readonly delayMs = LAYOUT_SAVE_MS,
  ) {}

  async load(): Promise<void> {
    const path = this.path;
    try {
      const layout = await this.api.layout(path);
      if (path === this.path && !this.dirty && !this.gone) this.layout.set(layout);
    } catch {
      /* a column, then */
    }
  }

  /** Change the layout, and save it soon (`now`: at once, for a deliberate click). */
  change(next: NoteLayout, now = false): void {
    this.layout.set(next);
    this.dirty = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), now ? 0 : this.delayMs);
  }

  async flush(keepalive = false): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.dirty) return;
    this.dirty = false;
    const path = this.path;
    try {
      const saved = await this.api.saveLayout(path, this.layout(), keepalive);
      // The server keeps boxes only for blocks the note has: show what it kept, unless it moved on.
      if (path === this.path && !this.dirty && !this.gone) this.layout.set(saved);
    } catch {
      /* only an arrangement: the note itself is unaffected */
    }
  }

  /** The note was renamed or moved by this app; the server moved its layout with it. */
  moved(path: string): void {
    this.path = path;
  }

  dispose(): void {
    this.gone = true;
    void this.flush(true);
  }
}
