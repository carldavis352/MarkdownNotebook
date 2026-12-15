import { Router, type Request, type Response } from 'express';

/**
 * Tells every open page what changed in the notebook, so the tree and the open note stay current:
 * changes made in another tab, and changes made outside the app (another editor, a sync program).
 *
 *   GET /api/events[?browser=<id>]
 *                       a Server-Sent Events stream of `changed` events (and a `tick` every 2 s):
 *                       { paths, moves?, origin }, or { paths: [], everything: true, origin }
 *                       when more than MAX_PATHS changed at once: look at everything again.
 *
 * `paths` and `moves` are notebook-relative, never full paths. `origin` is the tab that made the
 * change (the `X-Client-Id` it sends with its requests), or null for a change from outside the
 * app, so a tab can skip its own changes. The guard refuses this stream to other websites, like
 * the rest of the API.
 */

export interface Move {
  from: string;
  to: string;
}

export interface ChangeEvent {
  paths: string[];
  moves?: Move[];
  origin: string | null;
  /** Too much changed to list: re-read everything. */
  everything?: boolean;
}

/** More paths than this in one event are sent as "everything changed" instead. */
export const MAX_PATHS = 500;

/** What a route sets in `res.locals.changed` when it changed the notebook. */
export interface Changed {
  paths: string[];
  moves?: Move[];
}

/** A page's own id: letters, digits and dashes, as `crypto.randomUUID()` makes. */
export function clientId(req: Request): string | null {
  const id = req.get('x-client-id');
  return id && /^[A-Za-z0-9-]{8,64}$/.test(id) ? id : null;
}

/**
 * More pages than one person opens; a limit so a runaway script can't hold every socket. It counts
 * the streams of every notebook together: each notebook has its own hub.
 */
export const MAX_LISTENERS = 64;
let openStreams = 0;
/** A `tick` this often: keeps proxies from dropping a quiet stream, and paces the browser's leading tab. */
const HEARTBEAT_MS = 2_000;

/**
 * A browser's own random id (kept in its localStorage, shared by its tabs). One stream per browser:
 * a newer stream with the same id ends the older one, so a tab that froze or paused while holding
 * the stream (which the browser keeps open for it) can't use up the browser's few connections.
 */
const BROWSER_ID = /^[0-9a-f]{16,64}$/;

export class ChangeHub {
  private readonly listeners = new Set<Response>();
  private readonly browsers = new Map<string, Response>();
  private heartbeat: ReturnType<typeof setInterval> | null = null;

  get size(): number {
    return this.listeners.size;
  }

  publish(event: ChangeEvent): void {
    if (event.paths.length === 0 && !event.everything) return;
    if (event.paths.length > MAX_PATHS || (event.moves?.length ?? 0) > MAX_PATHS) event = { paths: [], everything: true, origin: event.origin };
    const frame = `event: changed\ndata: ${JSON.stringify(event)}\n\n`;
    for (const res of this.listeners) res.write(frame);
  }

  router(): Router {
    const router = Router({ caseSensitive: true, strict: true });
    router.get('/events', (req, res) => {
      const browser = typeof req.query['browser'] === 'string' && BROWSER_ID.test(req.query['browser']) ? req.query['browser'] : null;
      // A browser reconnecting replaces its own older stream, so that one doesn't count against the cap.
      const older = browser ? this.browsers.get(browser) : undefined;
      if (older) {
        // The tab that held it steps down when it next runs (see live-changes.ts in the client).
        older.end();
        if (this.listeners.delete(older)) openStreams--;
        this.browsers.delete(browser!);
      }
      if (openStreams >= MAX_LISTENERS) {
        res.status(503).json({ error: 'Too many pages are open.', code: 'BUSY' });
        return;
      }
      res.status(200).set({
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Accel-Buffering': 'no', // a reverse proxy must pass each event on at once
      });
      res.flushHeaders();
      // Reconnect quickly after the server restarts.
      res.write('retry: 2000\n\n');
      this.listeners.add(res);
      openStreams++;
      if (browser) this.browsers.set(browser, res);
      this.beat();
      req.on('close', () => {
        if (browser && this.browsers.get(browser) === res) this.browsers.delete(browser);
        if (this.listeners.delete(res)) openStreams--;
        if (this.listeners.size === 0 && this.heartbeat) {
          clearInterval(this.heartbeat);
          this.heartbeat = null;
        }
      });
    });
    return router;
  }

  /** A tick every 2 s keeps proxies and sleeping laptops from dropping a quiet stream. */
  private beat(): void {
    if (this.heartbeat) return;
    this.heartbeat = setInterval(() => {
      for (const res of this.listeners) res.write('event: tick\ndata: 1\n\n');
    }, HEARTBEAT_MS);
    this.heartbeat.unref?.();
  }

  /** End every stream (shutting down, tests). */
  close(): void {
    for (const res of this.listeners) res.end();
    openStreams -= this.listeners.size;
    this.listeners.clear();
    this.browsers.clear();
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }
}
