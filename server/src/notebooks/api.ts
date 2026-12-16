import { Router, type Request } from 'express';
import type { DriveConnection } from '../drive/connection.js';
import type { HistoryState } from '../history/history.js';
import { clientId, type Changed } from '../live/events.js';
import { notesChanged } from '../notes/search.js';
import { exportRouter } from '../routes/export.js';
import { filesRouter } from '../routes/files.js';
import { historyRouter } from '../routes/history.js';
import { journalRouter } from '../routes/journal.js';
import { linksRouter } from '../routes/links.js';
import { notebookRouter } from '../routes/notebook.js';
import { resolveRouter } from '../routes/resolve.js';
import { searchRouter } from '../routes/search.js';
import { syncRouter } from '../routes/sync.js';
import type { Notebook } from './runtime.js';

export interface Health {
  ok: true;
  app: 'markdown-notebook';
  version: string;
  /** A notes folder is set and is there. */
  configured: boolean;
  /** Why not: none chosen, or the folder can't be found (a cloud drive not yet mounted, say). */
  notes: 'ready' | 'not-set' | 'missing';
  /** The notebook's name (at first its folder's name), for display. Never the whole path: the page may be shared. */
  notebook: string | null;
  /** Google Drive sync: off, or whether it is connected. Nothing more about it. */
  drive: 'off' | 'connected' | 'not-connected';
  /** Version history: whether it is working, and if not, why (in words, without paths). */
  history: { state: HistoryState; message: string | null; warning: string | null };
}

/** Why there is no history, when it was turned off (in the settings, or in the app on this computer). */
export const HISTORY_OFF = 'Version history is turned off on this computer.';

/** What `/health` answers for a notebook. Its folder's state is asked each time. */
export function healthOf(nb: Notebook, req: Request): Health {
  const config = nb.config;
  const notes = nb.notesState();
  const drive = req.app.get('drive') as DriveConnection | undefined;
  const history = nb.history;
  return {
    ok: true,
    app: 'markdown-notebook',
    version: String(req.app.get('version') ?? 'unknown'),
    configured: notes === 'ready',
    notes,
    notebook: config.notesRoot ? nb.name : null,
    drive: !config.drive.enabled || !drive ? 'off' : drive.connected() ? 'connected' : 'not-connected',
    history: history
      ? { state: history.status().state, message: history.status().message, warning: history.status().warning }
      : { state: 'off', message: nb.historyEnabled ? null : HISTORY_OFF, warning: null },
  };
}

/**
 * One notebook's whole API: everything under `/api/notebooks/<id>/`, and under `/api/` for
 * config.json's notebook, so every page, script and bookmark made before there were several
 * notebooks still reaches the one it always did. Each notebook's routes see only its own folder,
 * history and change stream.
 */
export function notebookApi(nb: Notebook): Router {
  const router = Router({ caseSensitive: true, strict: true });
  const config = nb.config;

  router.get('/health', (req, res) => {
    res.json(healthOf(nb, req));
  });
  // Google Drive's routes (see routes/drive.ts) change nothing in the notebook themselves: what a
  // sync changes it reports as changes from outside the app.
  for (const extra of nb.routes) router.use(extra);

  // A change made here is in the next search at once, in the next version saved, and every other
  // open page of this notebook hears of it.
  router.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.on('finish', () => {
        notesChanged();
        if (res.statusCode < 400) nb.history?.record();
        const changed = res.locals['changed'] as Changed | undefined;
        // Peer sync moves its own counter (remote/hub.ts); a request that changed nothing says so.
        if (res.locals['unchanged'] === true) return;
        const bump = res.locals['syncWrite'] !== true;
        if (changed && res.statusCode < 400) nb.publish({ ...changed, origin: clientId(req) }, { bump });
        // `wrote`: files the app changed that are not notes the pages show (a layout), for Drive sync.
        const wrote = res.locals['wrote'] as string[] | undefined;
        if (res.statusCode < 400) {
          nb.appWrote(changed ? [...changed.paths, ...(changed.moves ?? []).flatMap((m) => [m.from, m.to]), ...(wrote ?? [])] : (wrote ?? null), { bump });
        }
      });
    }
    next();
  });
  router.use(nb.hub.router());
  router.use(notebookRouter(config));
  router.use(searchRouter(config));
  router.use(journalRouter(config));
  router.use(filesRouter(config));
  router.use(linksRouter(config));
  router.use(resolveRouter(config));
  router.use(exportRouter(config));
  router.use(historyRouter(config, nb));
  router.use('/sync', syncRouter(nb));
  router.use((_req, res) => {
    res.status(404).json({ error: 'No such API.', code: 'NOT_FOUND' });
  });
  return router;
}
