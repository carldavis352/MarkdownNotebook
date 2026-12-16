import { signal } from '@angular/core';

/** A note a [[link]] names that isn't made yet, waiting for "Create it at …?" to be answered. */
export interface PendingNote {
  /** The note's name, as the question says it. */
  name: string;
  /** Where it would be made, in the notebook it was asked in. */
  path: string;
  /** `path` as shown: without `.md`. */
  where: string;
}

/**
 * The question asked when a link to a note that isn't there yet is clicked. It belongs to the
 * notebook it was asked in: answered after the notebook changed (or while the page is leaving for
 * another), it makes nothing, so a path from one notebook is never written into another.
 */
export class PendingLink {
  readonly asked = signal<PendingNote | null>(null);
  private notebook: string | undefined;

  ask(path: string, name: string, notebook: string | undefined): void {
    this.notebook = notebook;
    this.asked.set({ name, path, where: path.replace(/\.md$/i, '') });
  }

  clear(): void {
    this.asked.set(null);
  }

  /** The path to make, if the answer still applies to `notebook`; the question is gone either way. */
  take(notebook: string | undefined): string | null {
    const asked = this.asked();
    this.asked.set(null);
    return asked && this.notebook === notebook ? asked.path : null;
  }
}
