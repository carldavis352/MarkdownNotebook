import { statSync } from 'node:fs';
import { join } from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Config } from '../config.js';
import type { GitPlace } from '../history/git.js';
import type { History } from '../history/history.js';
import { olderHistoryStatus } from '../history/older.js';
import type { SharedHistory } from '../history/shared.js';
import { checkId, checkNotePath, deletedNotes, diffVersion, listVersions, readVersion } from '../history/versions.js';
import { locate, NotebookError } from '../notes/paths.js';

/**
 * Version history (see history/history.ts). Reading only, apart from "save a version now":
 * restoring a version is an ordinary save of its text from the browser, so it is refused like any
 * other save if the note changed meanwhile.
 *
 *   GET  /api/history                     { state, message, lastCommit, lastBackup, backupError, warning,
 *                                         enabled, switchable }: `enabled` is whether this computer
 *                                         keeps the history, `switchable` whether that can be changed here
 *   PUT  /api/history                     { enabled }: turn it on or off on this computer (JSON only).
 *                                         Off keeps the repository; nothing is deleted.
 *   GET  /api/history/notes/<path>        { versions: [{ id, date, path, status }] }, newest first
 *   GET  /api/history/version?id=&path=   { content }: the note's text in that version
 *   GET  /api/history/diff?id=&path=[&beforeId=&beforePath=]
 *                                         { diff, cut }: what changed, as a unified diff
 *   GET  /api/history/deleted[?before=id] { notes: [{ path, deleted, id }], next }: deleted notes,
 *                                         a page at a time (`next` is the next page's `before`)
 *   POST /api/history/save                { saved }: save a version of everything now
 *   POST /api/history/older               { versions }: bring in the versions of an older install's
 *                                         history, the notebook's `.git` folder (history/older.ts);
 *                                         `GET /api/history` says in `older` whether there is one
 *
 * On a computer that keeps no history of its own, with `historyShare` set, the reading routes
 * read the history another computer shares (history/shared.ts), and `GET /api/history` says so
 * in `shared` ({ available, fetched, problem }). Saving a version is then refused.
 */

type AsyncHandler = (req: Request, res: Response, place: GitPlace) => Promise<void>;

/** The notebook, as far as its history goes (see notebooks/runtime.ts). */
export interface HistoryHost {
  readonly history: History | null;
  readonly historyEnabled: boolean;
  readonly historySwitchable: boolean;
  setHistoryEnabled(enabled: boolean): Promise<void>;
  /** The history another computer shares, when this one keeps none (history/shared.ts). */
  readonly shared: SharedHistory | null;
}

/** While the first copy of the shared history is being taken. */
export const SHARED_READING = 'Reading the history another computer shares. Look again in a moment.';

/** What the History panel says when versions come from another computer's shared history. */
export const SHARED_MESSAGE = 'This computer keeps no history of its own. These versions come from the history another computer shares through the notebook.';

function query(req: Request, key: string): string | undefined {
  const v = req.query[key];
  return typeof v === 'string' ? v : undefined;
}

export function historyRouter(config: Config, host: HistoryHost): Router {
  const router = Router({ caseSensitive: true, strict: true });

  const off = (): NotebookError =>
    new NotebookError(
      'NO_HISTORY',
      host.history?.status().message ?? (host.historyEnabled ? 'Version history is not running.' : 'Version history is turned off on this computer.'),
    );

  /** Where versions are read: this computer's own history, else the shared one (read-only), else none. */
  const readable = async (): Promise<GitPlace | null> => {
    const history = host.history;
    if (history) return history.available ? history.place : null;
    // Never waits for a new copy of the shared history: the last good one is read meanwhile.
    return host.shared?.open() ?? null;
  };

  const withHistory =
    (handler: AsyncHandler) =>
    (req: Request, res: Response, next: NextFunction): void => {
      if (!config.notesRoot) return next(off());
      readable()
        .then((place) => (place ? handler(req, res, place) : next(off())))
        .catch(next);
    };

  const status = async () => {
    const history = host.history;
    const shared = history ? null : host.shared;
    shared?.open();
    const sharedStatus = shared?.status() ?? null;
    const base = history
      ? history.status()
      : {
          state: 'off' as const,
          message: sharedStatus?.available ? SHARED_MESSAGE : (sharedStatus?.problem ?? (sharedStatus?.reading ? SHARED_READING : off().message)),
          lastCommit: null,
          lastBackup: null,
          backupError: null,
          warning: null,
        };
    // An older install's history in the notebook (its .git folder), and whether it is in this one.
    const older = config.notesRoot && history ? await olderHistoryStatus(history.available ? history.place : null, config.notesRoot) : null;
    return { ...base, enabled: host.historyEnabled, switchable: host.historySwitchable, shared: sharedStatus, older };
  };

  router.get('/history', (_req, res, next) => {
    status().then((s) => res.json(s), next);
  });

  router.put('/history', (req, res, next) => {
    if (!req.is('application/json')) return next(new NotebookError('BAD_TYPE', 'Send this as JSON.'));
    const enabled = (req.body as { enabled?: unknown } | null)?.enabled;
    if (typeof enabled !== 'boolean') return next(new NotebookError('BAD_REQUEST', '"enabled" must be true or false.'));
    host
      .setHistoryEnabled(enabled)
      .then(status)
      .then((s) => res.json(s), next);
  });

  router.get(
    '/history/notes/*path',
    withHistory(async (req, res, place) => {
      const raw = (req.params as Record<string, string | string[]>)['path'];
      const path = checkNotePath(Array.isArray(raw) ? raw.join('/') : raw);
      res.json({ versions: await listVersions(place, path) });
    }),
  );

  router.get(
    '/history/version',
    withHistory(async (req, res, place) => {
      const content = await readVersion(place, checkId(query(req, 'id')), checkNotePath(query(req, 'path')));
      if (content === null) throw new NotebookError('NOT_FOUND', 'That version does not have this note.');
      res.json({ content });
    }),
  );

  router.get(
    '/history/diff',
    withHistory(async (req, res, place) => {
      const beforeId = query(req, 'beforeId');
      const before = beforeId ? { id: checkId(beforeId), path: checkNotePath(query(req, 'beforePath')) } : null;
      res.json(await diffVersion(place, checkId(query(req, 'id')), checkNotePath(query(req, 'path')), before));
    }),
  );

  router.get(
    '/history/deleted',
    withHistory(async (req, res, place) => {
      const before = query(req, 'before');
      const root = config.notesRoot!;
      const exists = (path: string): boolean => {
        try {
          return statSync(locate(root, path, 'note'), { throwIfNoEntry: false }) !== undefined;
        } catch {
          return false;
        }
      };
      res.json(await deletedNotes(place, exists, { before: before ? checkId(before) : null }));
    }),
  );

  // Only this computer's own history saves versions; a shared one is read-only here.
  router.post('/history/save', (_req, res, next) => {
    const history = host.history;
    if (!history || !history.available || !config.notesRoot) return next(off());
    history.commitNow().then((saved) => res.json({ saved }), next);
  });

  // Only into this computer's own history; the notebook's `.git` is only ever copied from.
  router.post('/history/older', (_req, res, next) => {
    const history = host.history;
    if (!history || !history.available || !config.notesRoot) return next(off());
    history.importOlder(join(config.notesRoot, '.git')).then((result) => res.json(result), next);
  });

  return router;
}
