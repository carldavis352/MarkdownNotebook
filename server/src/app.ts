import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { Config } from './config.js';
import type { History } from './history/history.js';
import { DriveConnection } from './drive/connection.js';
import { DriveHub } from './drive/hub.js';
import type { ChangeHub } from './live/events.js';
import { Notebooks } from './notebooks/runtime.js';
import { NotebookError } from './notes/paths.js';
import { guard } from './platform/guard.js';
import { NONCE, proofOf } from './platform/localKey.js';
import { notebooksRouter } from './routes/notebooks.js';

/** The release's version (its tag), or the development placeholder. */
export function appVersion(): string {
  try {
    const path = resolve(dirname(fileURLToPath(import.meta.url)), '../../package.json');
    return (JSON.parse(readFileSync(path, 'utf8')) as { version: string }).version;
  } catch {
    return 'unknown';
  }
}

export type { Health } from './notebooks/api.js';

export interface AppServices {
  /** Version history of config.json's notebook, when there are no `notebooks` (tests). */
  history?: History | null;
  /** The change stream of config.json's notebook, when there are no `notebooks` (tests). */
  hub?: ChangeHub;
  /** The notebooks to serve. Without it, config.json's notebook only, with `history` and `hub`. */
  notebooks?: Notebooks;
  /** The link to Google Drive (see drive/connection.ts): one for the app, not per notebook. */
  drive?: DriveConnection;
  /**
   * Google Drive sync of each notebook (see drive/hub.ts), when there are no `notebooks`. With
   * `notebooks`, their services attach it.
   */
  driveHub?: DriveHub;
  /** This run's local key (platform/localKey.ts), for programs on this computer to check it is this app. */
  localKey?: string;
}

/**
 * The Express app. Separate from `server.ts` so tests can drive it over HTTP (supertest) with a
 * temporary folder.
 */
export function createApp(
  config: Config,
  version = appVersion(),
  { history = null, hub, notebooks, drive = new DriveConnection(config.drive), driveHub, localKey }: AppServices = {},
): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('version', version);
  // Health (notebooks/api.ts) says whether Drive is connected.
  app.set('drive', drive);
  // Paths match exactly: /API/tree and /api/tree/ are not /api/tree. Set before the first route.
  app.set('case sensitive routing', true);
  app.set('strict routing', true);
  app.use(guard(config.allowedHosts));
  // Notes can be long; 10 MB of text is far more than any note should need.
  app.use(express.json({ limit: '10mb' }));

  const syncs = notebooks ? null : (driveHub ?? new DriveHub(drive, { stateDir: null }));
  const served =
    notebooks ??
    new Notebooks(config, {
      stateDir: null,
      services: { history: (nb) => (nb.isDefault ? history : null), attach: (nb) => void syncs!.attach(nb) },
      ...(hub ? { defaultHub: hub } : {}),
    });
  served.default.start();
  // The list of notebooks, and /api/notebooks/<id>/… for each; then /api/… is config.json's.
  // POST /api/local-proof { nonce }: { proof }, an HMAC of the challenge under this run's key.
  if (localKey) {
    app.post('/api/local-proof', (req: Request, res: Response) => {
      const nonce = (req.body as { nonce?: unknown } | undefined)?.nonce;
      if (!req.is('application/json') || typeof nonce !== 'string' || !NONCE.test(nonce)) {
        res.status(400).json({ error: 'Send { nonce }.' });
        return;
      }
      res.json({ proof: proofOf(localKey, nonce, req.socket.localAddress ?? '', req.socket.localPort ?? 0) });
    });
  }
  app.use('/api', notebooksRouter(served));
  app.use('/api', (req, res, next) => served.default.router(req, res, next));

  // The built web app, from the same process and port. Its own routes all lead to index.html.
  if (config.clientDir && existsSync(join(config.clientDir, 'index.html'))) {
    const clientDir = config.clientDir;
    // The page, read once: the app's other addresses are answered from memory. (Sent as a file by
    // its full path, a dot-named folder anywhere above it, such as ~/.local, hid it: the file
    // sender refuses any path with a dot name in it.)
    const page = readFileSync(join(clientDir, 'index.html'));
    app.use(express.static(clientDir, { index: 'index.html' }));
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      // A file that isn't there (a script from an older release, say) is not found, rather than
      // answered with the page: the app's own addresses never end in a file extension. A link from
      // an older install, `/n/<Folder>/<Note>`, is the page whatever the note's name looks like: its
      // script reads it as the note's address (client/src/app/older/), checked there and by the API.
      if (!req.path.startsWith('/n/') && /\.[A-Za-z0-9]{1,12}$/.test(req.path)) {
        res.status(404).type('text/plain').send('Not found');
        return;
      }
      res.type('html').set('Cache-Control', 'no-cache').send(page);
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
      res.end();
      return;
    }
    if (err instanceof NotebookError) {
      res.status(err.status).json({ error: err.message, code: err.code, ...err.details });
      return;
    }
    // express.json's parse and size errors carry their own status.
    const status = (err as { status?: number }).status;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      res.status(status).json({ error: (err as Error).message });
      return;
    }
    // Anything else is a fault here. Its message may name a path, so it goes to the log only.
    console.error('[markdown-notebook]', err);
    res.status(500).json({ error: 'Something went wrong in the Markdown Notebook server. Its log has the details.' });
  });
  return app;
}
