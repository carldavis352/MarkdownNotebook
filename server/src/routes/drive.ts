import { Router, type NextFunction, type Request, type Response } from 'express';
import type { DriveConnection } from '../drive/connection.js';
import { DriveProblem } from '../drive/google.js';
import type { DriveSync } from '../drive/runner.js';

/**
 * Google Drive, in each notebook's API: `/api/drive…` is config.json's notebook, and
 * `/api/notebooks/<id>/drive…` another's. The connection is one for the app, so connecting or
 * disconnecting in one notebook does it for all; syncing, held deletes and restoring are the
 * notebook's own. Connecting, disconnecting and the state of it. Every change is a POST, which the
 * guard refuses from other websites. Nothing here ever answers with a token, a code or anything
 * from `secrets.json`; the one Google address it gives out is the consent page's.
 *
 *   GET  /api/drive              DriveStatus, with the sync's state once connected
 *   POST /api/drive/connect      { authUrl }: open it in a new tab. { again: true }: sign in again
 *                                while connected (Google refused the sign-in), keeping everything
 *   POST /api/drive/finish       { url }: the address Google sent the browser to (pasted)
 *   POST /api/drive/cancel       abandon the sign-in
 *   POST /api/drive/disconnect   delete the token, and revoke it at Google
 *   POST /api/drive/sync         sync now; answers when it is done (429 if asked again too soon)
 *   POST /api/drive/deletes      { direction: 'local' | 'remote', allow: boolean }: held deletes
 *   POST /api/drive/restore      { id }: put a file the sync removed back in the notebook
 *   POST /api/drive/scope        { scope: 'file' | 'full' }: what the app may reach in the Drive;
 *                                changing it while connected disconnects (revoked at Google)
 *   GET  /api/drive/folders      ?parent=<id> or ?q=<text>: folders to choose from (full access)
 *   POST /api/drive/folder       { id }: sync this notebook with that folder (full access; checked
 *                                against Drive: see drive/chooser.ts)
 */

type Handler = (req: Request, res: Response) => Promise<void> | void;

const handle =
  (fn: Handler) =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await fn(req, res);
    } catch (err) {
      if (err instanceof DriveProblem) {
        res.status(err.status).json({ error: err.message, code: 'DRIVE' });
        return;
      }
      next(err);
    }
  };

export function driveRouter(drive: DriveConnection, syncOf: () => DriveSync | null): Router {
  const router = Router({ caseSensitive: true, strict: true });
  const status = () => {
    const s = drive.status();
    const sync = syncOf();
    return {
      ...s,
      folderName: sync?.folderName ?? s.folderName,
      folder: sync?.folder() ?? { name: s.folderName, location: null, chosen: false },
      sync: sync && (s.state === 'connected' || s.state === 'error') ? sync.status() : null,
    };
  };
  /** This notebook's sync: there is none when Drive is off or the notebook has no folder. */
  const need = (): DriveSync => {
    const sync = syncOf();
    if (!sync) throw new DriveProblem(drive.connected() ? 'This notebook does not sync with Google Drive now.' : 'Google Drive is not connected.', 409);
    return sync;
  };

  router.get(
    '/drive',
    handle((_req, res) => {
      res.json(status());
    }),
  );

  router.post(
    '/drive/sync',
    handle(async (_req, res) => {
      if (!(await need().requestNow())) {
        res.setHeader('Retry-After', '10');
        res.status(429).json({ error: 'A sync was asked for a moment ago. Try again in a few seconds.', code: 'DRIVE' });
        return;
      }
      res.json(status());
    }),
  );

  router.post(
    '/drive/deletes',
    handle(async (req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      await need().decide(body['direction'], body['allow']);
      res.json(status());
    }),
  );

  router.post(
    '/drive/restore',
    handle((req, res) => {
      const path = need().restore(((req.body ?? {}) as Record<string, unknown>)['id']);
      res.json({ ...status(), restored: path });
    }),
  );

  router.post(
    '/drive/scope',
    handle(async (req, res) => {
      await drive.setScope(((req.body ?? {}) as Record<string, unknown>)['scope']);
      res.json(status());
    }),
  );

  router.get(
    '/drive/folders',
    handle(async (req, res) => {
      const { parent, q } = req.query;
      const chooser = need().chooser();
      res.json({ folders: q !== undefined ? await chooser.search(q) : await chooser.list(parent) });
    }),
  );

  router.post(
    '/drive/folder',
    handle(async (req, res) => {
      await need().chooseFolder(((req.body ?? {}) as Record<string, unknown>)['id']);
      res.json(status());
    }),
  );

  router.post(
    '/drive/connect',
    handle(async (req, res) => {
      res.json(await drive.connect({ again: (req.body as Record<string, unknown> | undefined)?.['again'] === true }));
    }),
  );

  router.post(
    '/drive/finish',
    handle(async (req, res) => {
      await drive.finish((req.body as Record<string, unknown> | undefined)?.['url']);
      res.json(status());
    }),
  );

  router.post(
    '/drive/cancel',
    handle((_req, res) => {
      drive.cancel();
      res.json(status());
    }),
  );

  router.post(
    '/drive/disconnect',
    handle(async (_req, res) => {
      await drive.disconnect();
      res.json(status());
    }),
  );

  return router;
}
