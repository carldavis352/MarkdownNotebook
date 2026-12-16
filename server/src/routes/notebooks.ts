import { Router, type NextFunction, type Request, type Response } from 'express';
import { NotebookError } from '../notes/paths.js';
import { MAX_NOTEBOOKS, validId } from '../notebooks/registry.js';
import { healthOf } from '../notebooks/api.js';
import type { Notebooks } from '../notebooks/runtime.js';

/**
 * The list of notebooks, and each one's API.
 *
 *   GET    /api/notebooks                 { notebooks: [{ id, name, isDefault, root, notes, history,
 *                                         usage }], where usage is { files, bytes, historyBytes,
 *                                         elsewhere, partial, measuredAt } or null (see usage.ts),
 *                                         max, canAdd }. `root` is for showing: `~/…` or the
 *                                         folder's own name, never the whole path.
 *   POST   /api/notebooks/check           { name, root? }: what adding would do, changing nothing:
 *                                         { id, name, root, create, empty }. `root` is the folder's real
 *                                         full path, shown to the person before they confirm.
 *   POST   /api/notebooks                 { name, root?, layout? }: add it; `layout: true` (a new or
 *                                         empty folder only) starts it with the recommended layout. Without root, a new folder is
 *                                         made for it (in `notebooksDir`). 201 { notebook }
 *                                         { name, remote: { url, notebook } }: a new folder that is a
 *                                         copy of a notebook on another server, kept in step with it
 *                                         (peer sync, see notebooks/replica.ts)
 *   PATCH  /api/notebooks/<id>            { name }: rename. 200 { notebook }
 *   DELETE /api/notebooks/<id>            take it off the list. Its files are never deleted.
 *   GET    /api/notebooks/<id>/config     its settings: { settings, defaults, editable }, where
 *                                         settings and defaults are { history, dailyFolder,
 *                                         templatesFolder, attachmentsDir, syncExclude, ai }
 *   POST   /api/notebooks/<id>/config     change any of those (JSON), checked as config.json's are;
 *                                         saved in notebooks.json and used at once. 200 as GET
 *   GET    /api/notebooks/<id>/layout     { empty, missing }: what the recommended layout would add
 *   POST   /api/notebooks/<id>/layout     { settings? }: add the missing folders and starter templates,
 *                                         never changing a file; `settings: true` (an empty notebook
 *                                         only) also takes the layout's settings. 200 { made, settings,
 *                                         empty, missing }
 *   *      /api/notebooks/<id>/…          that notebook's API: the same routes as /api/… (which is
 *                                         config.json's notebook, id "default")
 *
 * Adding a notebook gives the browser a folder on the server, so the requests that do it must be
 * JSON (a form on another site can't send JSON without asking first, and the guard refuses other
 * sites anyway), and the folder must pass every rule in notebooks/roots.ts.
 */
/** How long the list waits for sizes being measured before it answers without them. */
const USAGE_WAIT_MS = 300;

export function notebooksRouter(notebooks: Notebooks): Router {
  const router = Router({ caseSensitive: true, strict: true });

  const json = (req: Request, _res: Response, next: NextFunction): void => {
    next(req.is('application/json') ? undefined : new NotebookError('BAD_TYPE', 'Send this as JSON.'));
  };
  const body = (req: Request): Record<string, unknown> => {
    const b: unknown = req.body;
    if (typeof b !== 'object' || b === null || Array.isArray(b)) throw new NotebookError('BAD_REQUEST', 'Send a JSON object.');
    return b as Record<string, unknown>;
  };
  const id = (req: Request): string => {
    const value = req.params['id'];
    if (typeof value !== 'string' || !validId(value)) throw new NotebookError('NOT_FOUND', 'There is no such notebook.');
    return value;
  };
  const run =
    (handler: (req: Request, res: Response) => void | Promise<void>) =>
    (req: Request, res: Response, next: NextFunction): void => {
      try {
        Promise.resolve(handler(req, res)).catch(next);
      } catch (err) {
        next(err);
      }
    };

  router.get('/notebooks', (_req, res, next) => {
    const all = notebooks.all();
    // Sizes are measured in the background; a measurement under way is waited for only briefly.
    Promise.all(all.map((nb) => nb.usage.settle(USAGE_WAIT_MS)))
      .then(() => res.json({ notebooks: all.map((nb) => notebooks.info(nb)), max: MAX_NOTEBOOKS, canAdd: notebooks.enabled && all.length < MAX_NOTEBOOKS }))
      .catch(next);
  });

  router.post(
    '/notebooks/check',
    json,
    run((req, res) => {
      const b = body(req);
      res.json(notebooks.plan({ name: b['name'], root: b['root'], remote: b['remote'] }));
    }),
  );

  router.post(
    '/notebooks',
    json,
    run((req, res) => {
      const b = body(req);
      res.status(201).json({ notebook: notebooks.info(notebooks.add({ name: b['name'], root: b['root'], remote: b['remote'], layout: b['layout'] })) });
    }),
  );

  router.patch(
    '/notebooks/:id',
    json,
    run((req, res) => {
      res.json({ notebook: notebooks.info(notebooks.rename(id(req), body(req)['name'])) });
    }),
  );

  router.delete(
    '/notebooks/:id',
    run(async (req, res) => {
      await notebooks.remove(id(req));
      res.status(204).end();
    }),
  );

  router.get('/notebooks/:id/config', (req, res, next) => {
    try {
      res.json(notebooks.settings(id(req)));
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/notebooks/:id/config',
    json,
    run(async (req, res) => {
      const nb = await notebooks.updateSettings(id(req), body(req));
      res.json(notebooks.settings(nb.id));
    }),
  );

  router.get('/notebooks/:id/layout', (req, res, next) => {
    try {
      res.json(notebooks.layout(id(req)));
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/notebooks/:id/layout',
    json,
    run(async (req, res) => {
      const nb = id(req);
      const done = await notebooks.applyLayout(nb, body(req));
      res.json({ ...done, ...notebooks.layout(nb) });
    }),
  );

  // Everything under a notebook's id is that notebook's API, and nothing else's.
  router.use('/notebooks/:id', (req, res, next) => {
    const nb = validId(req.params['id']) ? notebooks.get(req.params['id']) : undefined;
    if (!nb) {
      res.status(404).json({ error: 'There is no such notebook.', code: 'NOT_FOUND' });
      return;
    }
    // Its folder is checked again (at most once a second): one swapped for a link, or one that
    // appeared where it may not be, is served as missing and nothing in it is read or written.
    if (nb.rootProblem()) {
      if (req.method === 'GET' && req.path === '/health') res.json(healthOf(nb, req));
      else next(new NotebookError('NO_NOTEBOOK', "This notebook's folder is not available. It may have been moved, or replaced by a link."));
      return;
    }
    nb.router(req, res, next);
  });
  // `/api/notebooks/…` that matched nothing above is never config.json's notebook's business.
  router.use('/notebooks', (_req, res) => {
    res.status(404).json({ error: 'No such API.', code: 'NOT_FOUND' });
  });

  return router;
}
