import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { notesState, type Config } from './config.js';
import { DriveConnection } from './drive/connection.js';
import { DriveSync } from './drive/runner.js';
import { ChangeHub, clientId, type Changed } from './live/events.js';
import type { History, HistoryState } from './history/history.js';
import { NotebookError } from './notes/paths.js';
import { notesChanged } from './notes/search.js';
import { guard } from './platform/guard.js';
import { driveRouter } from './routes/drive.js';
import { filesRouter } from './routes/files.js';
import { historyRouter } from './routes/history.js';
import { journalRouter } from './routes/journal.js';
import { linksRouter } from './routes/links.js';
import { notebookRouter } from './routes/notebook.js';
import { searchRouter } from './routes/search.js';

/** The release's version (its tag), or the development placeholder. */
export function appVersion(): string {
  try {
    const path = resolve(dirname(fileURLToPath(import.meta.url)), '../../package.json');
    return (JSON.parse(readFileSync(path, 'utf8')) as { version: string }).version;
  } catch {
    return 'unknown';
  }
}

export interface Health {
  ok: true;
  app: 'markdown-notebook';
  version: string;
  /** A notes folder is set and is there. */
  configured: boolean;
  /** Why not: none chosen, or the folder can't be found (a cloud drive not yet mounted, say). */
  notes: 'ready' | 'not-set' | 'missing';
  /** The notes folder's own name, for display. Never the whole path: the page may be shared. */
  notebook: string | null;
  /** Google Drive sync: off, or whether it is connected. Nothing more about it. */
  drive: 'off' | 'connected' | 'not-connected';
  /** Version history: whether it is working, and if not, why (in words, without paths). */
  history: { state: HistoryState; message: string | null; warning: string | null };
}

export interface AppServices {
  /** Version history, when it is turned on. */
  history?: History | null;
  /** Where change events for the open pages go (see live/events.ts). */
  hub?: ChangeHub;
  /** The link to Google Drive (see drive/connection.ts). */
  drive?: DriveConnection;
  /** Google Drive sync (see drive/runner.ts). */
  sync?: DriveSync;
}

/**
 * The Express app. Separate from `server.ts` so tests can drive it over HTTP (supertest) with a
 * temporary folder.
 */
export function createApp(
  config: Config,
  version = appVersion(),
  { history = null, hub = new ChangeHub(), drive = new DriveConnection(config.drive), sync = new DriveSync(config, drive) }: AppServices = {},
): Express {
  const app = express();
  app.disable('x-powered-by');
  // Paths match exactly: /API/tree and /api/tree/ are not /api/tree. Set before the first route.
  app.set('case sensitive routing', true);
  app.set('strict routing', true);
  app.use(guard(config.allowedHosts));
  // Notes can be long; 10 MB of text is far more than any note should need.
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req, res) => {
    const notes = notesState(config);
    const health: Health = {
      ok: true,
      app: 'markdown-notebook',
      version,
      configured: notes === 'ready',
      notes,
      notebook: config.notesRoot ? basename(config.notesRoot) : null,
      drive: !config.drive.enabled ? 'off' : drive.connected() ? 'connected' : 'not-connected',
      history: history
        ? { state: history.status().state, message: history.status().message, warning: history.status().warning }
        : { state: 'off', message: config.history ? null : 'Version history is turned off in the settings.', warning: null },
    };
    res.json(health);
  });

  // A change made here is in the next search at once, in the next version saved, and every other
  // open page hears of it. Google Drive sync looks at it soon after.
  app.use('/api', (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.on('finish', () => {
        notesChanged();
        if (res.statusCode < 400) history?.record();
        const changed = res.locals['changed'] as Changed | undefined;
        if (changed && res.statusCode < 400) hub.publish({ ...changed, origin: clientId(req) });
        if (res.statusCode < 400 && !req.path.startsWith('/drive')) sync.hint(changed ? [...changed.paths, ...(changed.moves ?? []).flatMap((m) => [m.from, m.to])] : null);
      });
    }
    next();
  });
  app.use('/api', hub.router());
  app.use('/api', notebookRouter(config));
  app.use('/api', searchRouter(config));
  app.use('/api', journalRouter(config));
  app.use('/api', filesRouter(config));
  app.use('/api', linksRouter(config));
  app.use('/api', historyRouter(config, history));
  app.use('/api', driveRouter(drive, sync));

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'No such API.', code: 'NOT_FOUND' });
  });

  // The built web app, from the same process and port. Its own routes all lead to index.html.
  if (config.clientDir && existsSync(join(config.clientDir, 'index.html'))) {
    const clientDir = config.clientDir;
    app.use(express.static(clientDir, { index: 'index.html' }));
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      // A file that isn't there (a script from an older release, say) is not found, rather than
      // answered with the page: the app's own addresses never end in a file extension.
      if (/\.[A-Za-z0-9]{1,12}$/.test(req.path)) {
        res.status(404).type('text/plain').send('Not found');
        return;
      }
      res.sendFile(join(clientDir, 'index.html'));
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
