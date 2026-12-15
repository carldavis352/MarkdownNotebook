import { CLIENT_ID } from './client-id';

/**
 * What the server says changed in the notebook (`GET /api/events`, see server/src/live/events.ts):
 * a change made in another tab, or outside the app.
 */
export interface Change {
  paths: string[];
  moves?: { from: string; to: string }[];
  origin: string | null;
}

/** `everything` when the stream (re)opens: anything may have changed before it did. */
export type Heard = { kind: 'change'; change: Change } | { kind: 'everything' };

/** Whether a change touches `path` (the path itself, or a folder it is in). */
export function touches(change: Change, path: string): boolean {
  return change.paths.some((p) => p === path || path.startsWith(`${p}/`));
}

/** Where `path` went if the change moved it (or a folder it is in). */
export function movedTo(change: Change, path: string): string | null {
  for (const { from, to } of change.moves ?? []) {
    if (path === from) return to;
    if (path.startsWith(`${from}/`)) return to + path.slice(from.length);
  }
  return null;
}

/**
 * Listens to the server's change stream. The browser reconnects by itself if the server restarts;
 * each time it opens, listeners hear `everything`, since changes may have been missed.
 * Changes this page made itself are left out: it already knows.
 */
export class LiveChanges {
  private source: EventSource | null = null;

  constructor(private readonly heard: (h: Heard) => void) {}

  start(url = '/api/events'): void {
    if (this.source || typeof EventSource === 'undefined') return;
    const source = new EventSource(url);
    this.source = source;
    source.addEventListener('changed', (ev) => {
      let change: Change;
      try {
        change = JSON.parse((ev as MessageEvent<string>).data) as Change;
      } catch {
        return;
      }
      if (!Array.isArray(change.paths) || change.origin === CLIENT_ID) return;
      this.heard({ kind: 'change', change });
    });
    // Each time the stream opens, the first time included: a change may have landed between
    // reading the note and the stream starting, or while the server was away.
    source.addEventListener('open', () => this.heard({ kind: 'everything' }));
  }

  stop(): void {
    this.source?.close();
    this.source = null;
  }
}
