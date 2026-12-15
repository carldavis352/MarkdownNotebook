import { CLIENT_ID } from './client-id';

/**
 * What the server says changed in the notebook (`GET /api/events`, see server/src/live/events.ts):
 * a change made in another tab, or outside the app.
 */
export interface Change {
  paths: string[];
  moves?: { from: string; to: string }[];
  origin: string | null;
  /** Too much changed to list (the server's limit): look at everything again. */
  everything?: boolean;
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

/** What the leading tab passes on to the others: an event as the server sent it, or "opened". */
type Relay = { kind: 'changed'; data: string } | { kind: 'open' };

const SHARED = 'markdown-notebook-live';

/**
 * Listens to the server's change stream. The browser reconnects by itself if the server restarts;
 * each time it opens, listeners hear `everything`, since changes may have been missed.
 * Changes this page made itself are left out: it already knows.
 *
 * One stream per browser, not per tab: a browser opens at most six connections to one server
 * over HTTP/1.1, and a stream holds one open for good, so a seventh tab would never load. The
 * tabs elect a leader with a Web Lock; the leader holds the stream and passes each event on to
 * the other tabs over a BroadcastChannel. When the leader closes, its lock goes to another tab,
 * which opens the stream (and everyone hears `everything`). A browser without Web Locks or
 * BroadcastChannel gives each tab its own stream.
 */
export class LiveChanges {
  private source: EventSource | null = null;
  private channel: BroadcastChannel | null = null;
  private release: (() => void) | null = null;
  private started = false;
  private stopped = false;

  constructor(private readonly heard: (h: Heard) => void) {}

  start(url = '/api/events'): void {
    if (this.started || typeof EventSource === 'undefined') return;
    this.started = true;
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (!locks || typeof BroadcastChannel === 'undefined') {
      this.lead(url);
      return;
    }
    const channel = new BroadcastChannel(SHARED);
    this.channel = channel;
    channel.onmessage = (ev: MessageEvent<Relay>) => this.receive(ev.data);
    void locks
      .request(
        SHARED,
        () =>
          new Promise<void>((release) => {
            if (this.stopped) return release();
            this.release = release;
            this.lead(url);
          }),
      )
      .catch(() => undefined);
  }

  /** This tab holds the stream (for every tab, when there is a channel). */
  private lead(url: string): void {
    const source = new EventSource(url);
    this.source = source;
    source.addEventListener('changed', (ev) => {
      const data = (ev as MessageEvent<string>).data;
      this.receive({ kind: 'changed', data });
      this.channel?.postMessage({ kind: 'changed', data } satisfies Relay);
    });
    // Each time the stream opens, the first time included: a change may have landed between
    // reading the note and the stream starting, while the server was away, or while the stream
    // passed from one tab to another.
    source.addEventListener('open', () => {
      this.receive({ kind: 'open' });
      this.channel?.postMessage({ kind: 'open' } satisfies Relay);
    });
  }

  private receive(relay: Relay | null | undefined): void {
    if (relay?.kind === 'open') {
      this.heard({ kind: 'everything' });
      return;
    }
    if (relay?.kind !== 'changed' || typeof relay.data !== 'string') return;
    let change: Change;
    try {
      change = JSON.parse(relay.data) as Change;
    } catch {
      return;
    }
    if (change.everything) {
      this.heard({ kind: 'everything' });
      return;
    }
    if (!Array.isArray(change.paths) || change.origin === CLIENT_ID) return;
    this.heard({ kind: 'change', change });
  }

  stop(): void {
    this.stopped = true;
    this.source?.close();
    this.source = null;
    this.channel?.close();
    this.channel = null;
    this.release?.();
    this.release = null;
  }
}
