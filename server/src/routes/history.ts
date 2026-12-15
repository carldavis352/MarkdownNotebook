import { statSync } from 'node:fs';
import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Config } from '../config.js';
import type { History } from '../history/history.js';
import { checkId, checkNotePath, deletedNotes, diffVersion, listVersions, readVersion } from '../history/versions.js';
import { locate, NotebookError } from '../notes/paths.js';

/**
 * Version history (see history/history.ts). Reading only, apart from "save a version now":
 * restoring a version is an ordinary save of its text from the browser, so it is refused like any
 * other save if the note changed meanwhile.
 *
 *   GET  /api/history                     { state, message, lastCommit, lastBackup, backupError }
 *   GET  /api/history/notes/<path>        { versions: [{ id, date, path, status }] }, newest first
 *   GET  /api/history/version?id=&path=   { content }: the note's text in that version
 *   GET  /api/history/diff?id=&path=[&beforeId=&beforePath=]
 *                                         { diff, cut }: what changed, as a unified diff
 *   GET  /api/history/deleted[?before=id] { notes: [{ path, deleted, id }], next }: deleted notes,
 *                                         a page at a time (`next` is the next page's `before`)
 *   POST /api/history/save                { saved }: save a version of everything now
 */

type AsyncHandler = (req: Request, res: Response, history: History) => Promise<void>;

function query(req: Request, key: string): string | undefined {
  const v = req.query[key];
  return typeof v === 'string' ? v : undefined;
}

export function historyRouter(config: Config, history: History | null): Router {
  const router = Router({ caseSensitive: true, strict: true });

  const off = (): NotebookError =>
    new NotebookError('NO_HISTORY', history?.status().message ?? 'Version history is turned off in the settings ("history": false).');

  const withHistory =
    (handler: AsyncHandler) =>
    (req: Request, res: Response, next: NextFunction): void => {
      if (!history || !history.available || !config.notesRoot) return next(off());
      handler(req, res, history).catch(next);
    };

  router.get('/history', (_req, res) => {
    res.json(history ? history.status() : { state: 'off', message: off().message, lastCommit: null, lastBackup: null, backupError: null, warning: null });
  });

  router.get(
    '/history/notes/*path',
    withHistory(async (req, res, h) => {
      const raw = (req.params as Record<string, string | string[]>)['path'];
      const path = checkNotePath(Array.isArray(raw) ? raw.join('/') : raw);
      res.json({ versions: await listVersions(h.place, path) });
    }),
  );

  router.get(
    '/history/version',
    withHistory(async (req, res, h) => {
      const content = await readVersion(h.place, checkId(query(req, 'id')), checkNotePath(query(req, 'path')));
      if (content === null) throw new NotebookError('NOT_FOUND', 'That version does not have this note.');
      res.json({ content });
    }),
  );

  router.get(
    '/history/diff',
    withHistory(async (req, res, h) => {
      const beforeId = query(req, 'beforeId');
      const before = beforeId ? { id: checkId(beforeId), path: checkNotePath(query(req, 'beforePath')) } : null;
      res.json(await diffVersion(h.place, checkId(query(req, 'id')), checkNotePath(query(req, 'path')), before));
    }),
  );

  router.get(
    '/history/deleted',
    withHistory(async (req, res, h) => {
      const before = query(req, 'before');
      const root = config.notesRoot!;
      const exists = (path: string): boolean => {
        try {
          return statSync(locate(root, path, 'note'), { throwIfNoEntry: false }) !== undefined;
        } catch {
          return false;
        }
      };
      res.json(await deletedNotes(h.place, exists, { before: before ? checkId(before) : null }));
    }),
  );

  router.post(
    '/history/save',
    withHistory(async (_req, res, h) => {
      res.json({ saved: await h.commitNow() });
    }),
  );

  return router;
}
