import { lstat, opendir } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * How much room a notebook takes on this computer: its folder, and its version history (kept
 * outside it). Measured when asked, never while the asker waits (the notebook list shows the last
 * measurement and starts a new one in the background), and again only when the notebook changed
 * or a minute has passed.
 */

export interface NotebookUsage {
  /** Files in the notebook's folder (notes, attachments, everything), and their bytes. */
  files: number;
  bytes: number;
  /** The version history's repository (and a shared copy read from another computer), in bytes. */
  historyBytes: number;
  /**
   * What other computers keep of it that this one only lists. Empty until sync between your own
   * computers reports it (see `elsewhere` below).
   */
  elsewhere: { device: string; files: number; bytes: number }[];
  /** The count stopped at MAX_FILES entries; the numbers are at least these. */
  partial: boolean;
  measuredAt: string;
}

export const MAX_AGE_MS = 60_000;
/** A walk stops after this many entries (files and folders), so a huge folder can't keep it busy for long. */
export const MAX_FILES = 200_000;

export interface UsageSources {
  /** The notebook's folder. */
  root: () => string | null;
  /** The history's folders (its repository, a shared copy), outside the notebook. */
  history: () => (string | null)[];
  /** Files other computers have that this one only lists (sync between your own computers). */
  elsewhere?: () => { device: string; files: number; bytes: number }[];
}

export class UsageMeter {
  private latest_: NotebookUsage | null = null;
  private measuring: Promise<NotebookUsage> | null = null;
  /** Something changed since the last measurement: the next ask measures again, however recent it was. */
  private dirty = false;

  constructor(
    private readonly sources: UsageSources,
    private readonly now: () => number = Date.now,
    /** How many entries one measurement may read (tests make it small). */
    private readonly maxEntries = MAX_FILES,
  ) {}

  /** The notebook changed: the next ask measures again. Nothing is measured now. */
  changed(): void {
    this.dirty = true;
  }

  /** The last measurement, or null; a new one starts in the background when it is old, missing or out of date. */
  latest(): NotebookUsage | null {
    const stale = this.dirty || !this.latest_ || this.now() - Date.parse(this.latest_.measuredAt) >= MAX_AGE_MS;
    if (stale) void this.measure().catch(() => undefined);
    return this.latest_;
  }

  /** Measure (once at a time); resolves with the result. */
  measure(): Promise<NotebookUsage> {
    this.measuring ??= this.run().finally(() => (this.measuring = null));
    return this.measuring;
  }

  /** The measurement in progress, if any, for at most `ms`; then whatever is known. */
  async settle(ms: number): Promise<NotebookUsage | null> {
    const latest = this.latest();
    if (!this.measuring) return latest;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = await Promise.race([this.measuring.catch(() => null), new Promise<null>((r) => (timer = setTimeout(() => r(null), ms)))]);
    clearTimeout(timer);
    return waited ?? this.latest_;
  }

  private async run(): Promise<NotebookUsage> {
    this.dirty = false;
    const budget = { left: this.maxEntries };
    const root = this.sources.root();
    const notes = root ? await walk(root, budget) : { files: 0, bytes: 0 };
    let historyBytes = 0;
    for (const dir of this.sources.history()) if (dir) historyBytes += (await walk(dir, budget)).bytes;
    this.latest_ = {
      files: notes.files,
      bytes: notes.bytes,
      historyBytes,
      elsewhere: this.sources.elsewhere?.() ?? [],
      partial: budget.left <= 0,
      measuredAt: new Date(this.now()).toISOString(),
    };
    return this.latest_;
  }
}

/** Every plain file under `dir` (links are not followed), counted asynchronously. */
async function walk(dir: string, budget: { left: number }): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  const stack = [dir];
  while (stack.length && budget.left > 0) {
    const at = stack.pop()!;
    let handle;
    try {
      handle = await opendir(at);
    } catch {
      continue; // not there, or not readable
    }
    try {
      for await (const entry of handle) {
        // Every entry counts against the budget, folders too: a tree of empty folders is work as well.
        if (--budget.left < 0) break;
        const full = join(at, entry.name);
        if (entry.isDirectory()) stack.push(full);
        else if (entry.isFile()) {
          try {
            const { size } = await lstat(full);
            files++;
            bytes += size;
          } catch {
            // gone meanwhile: the next measurement settles it
          }
        }
      }
    } catch {
      // the folder changed while being read
    }
  }
  return { files, bytes };
}
