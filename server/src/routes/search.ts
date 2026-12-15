import { Router } from 'express';
import type { Config } from '../config.js';
import { NotebookError } from '../notes/paths.js';
import { DEFAULT_LIMIT, listTags, searchNotes } from '../notes/search.js';
import { rootHandler } from './notebook.js';

/**
 * Search.
 *
 *   GET  /api/search?q=…&limit=…          { hits, total }: see notes/search.ts for the query
 *   GET  /api/tags                        [{ tag, count }], most used first
 */
export function searchRouter(config: Config): Router {
  const router = Router({ caseSensitive: true, strict: true });
  const withRoot = rootHandler(config);
  const hidden = [config.attachmentsDir];
  /** Changes made outside the app show up in search within this long. */
  const freshMs = 3000;

  router.get(
    '/search',
    withRoot((req, res, root) => {
      const q = typeof req.query['q'] === 'string' ? req.query['q'] : '';
      const limit = typeof req.query['limit'] === 'string' ? Number(req.query['limit']) : DEFAULT_LIMIT;
      if (q.length > 500) throw new NotebookError('BAD_REQUEST', 'The search is too long.');
      res.json(searchNotes(root, q, { hidden, limit, freshMs }));
    }),
  );

  router.get(
    '/tags',
    withRoot((_req, res, root) => {
      res.json(listTags(root, hidden, freshMs));
    }),
  );

  return router;
}
