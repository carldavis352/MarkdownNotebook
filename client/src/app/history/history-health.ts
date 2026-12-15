import { DestroyRef, inject, Injectable, signal } from '@angular/core';
import type { HistoryStatus } from '../api/notebook-api';
import { NotebookService } from '../notebook.service';

/** How often history's health is looked at again: often enough to notice, rare enough to cost nothing. */
export const HISTORY_POLL_MS = 60_000;

/** Whether version history has stopped (not merely turned off), from its status. */
export function historyStopped(status: Pick<HistoryStatus, 'state'> | null): boolean {
  return status?.state === 'unavailable' || status?.state === 'error';
}

/**
 * Whether version history is doing its job, checked now and then, as in the original app. It says
 * nothing while history works (or is turned off); when history has stopped the sidebar shows a
 * warning that can't be missed, in the server's own words, which say what to do.
 */
@Injectable({ providedIn: 'root' })
export class HistoryHealthService {
  private readonly notebook = inject(NotebookService);
  readonly status = signal<HistoryStatus | null>(null);
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stop());
  }

  /** Start checking (again and again). Calling it twice does nothing more. */
  start(): void {
    if (this.timer) return;
    void this.check();
    this.timer = setInterval(() => void this.check(), HISTORY_POLL_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async check(): Promise<void> {
    try {
      this.status.set(await this.notebook.api.historyStatus());
    } catch {
      // The server can't be reached: the app says so elsewhere; this is about history only.
    }
  }
}
