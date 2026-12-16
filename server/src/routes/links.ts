import { Router } from 'express';
import type { Config } from '../config.js';
import { backlinks } from '../notes/backlinks.js';
import { folderMoves, planLinkChanges } from '../notes/link-updates.js';
import { checkPath, NotebookError, spelledOnDisk } from '../notes/paths.js';
import { rootHandler } from './notebook.js';

/**
 * Links between notes. Both only read.
 *
 *   GET  /api/backlinks?path=<note>             [{ path, count, snippet }]: notes that link to it
 *   GET  /api/link-changes?from=&to=&folder=1   [{ path, links }]: the notes whose links a rename or
 *                                               move (of a note, or with folder=1 a folder) would
 *                                               change, asked before doing it
 */
export function linksRouter(config: Config): Router {
  const router = Router({ caseSensitive: true, strict: true });
  const withRoot = rootHandler(config);
  const hidden = [config.attachmentsDir];
  const query = (value: unknown, name: string): string => {
    if (typeof value !== 'string' || !value) throw new NotebookError('BAD_REQUEST', `"${name}" is required.`);
    return value;
  };

  router.get(
    '/backlinks',
    withRoot((req, res, root) => {
      const path = query(req.query['path'], 'path');
      checkPath(path, 'note');
      res.json(backlinks(root, path, hidden));
    }),
  );

  router.get(
    '/link-changes',
    withRoot((req, res, root) => {
      const folder = req.query['folder'] === '1';
      // As on disk, like the move itself, so another letter case previews the links the move changes.
      const from = spelledOnDisk(root, query(req.query['from'], 'from'));
      const to = query(req.query['to'], 'to');
      checkPath(from, folder ? 'folder' : 'note');
      checkPath(to, folder ? 'folder' : 'note');
      const moves = folder ? folderMoves(root, hidden, from, to) : new Map([[from, to]]);
      res.json(planLinkChanges(root, hidden, moves, folder ? { from, to } : undefined).map((c) => ({ path: c.path, links: c.links })));
    }),
  );

  return router;
}
