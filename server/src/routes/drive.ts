import { Router, type NextFunction, type Request, type Response } from 'express';
import type { DriveConnection } from '../drive/connection.js';
import { DriveProblem } from '../drive/google.js';
import type { DriveSync } from '../drive/runner.js';

/**
 * Google Drive: connecting, disconnecting and the state of it. Every change is a POST, which the
 * guard refuses from other websites. Nothing here ever answers with a token, a code or anything
 * from `secrets.json`; the one Google address it gives out is the consent page's.
 *
 *   GET  /api/drive              DriveStatus, with the sync's state once connected
 *   POST /api/drive/connect      { authUrl }: open it in a new tab
 *   POST /api/drive/finish       { url }: the address Google sent the browser to (pasted)
 *   POST /api/drive/cancel       abandon the sign-in
 *   POST /api/drive/disconnect   delete the token, and revoke it at Google
 *   POST /api/drive/sync         sync now; answers when it is done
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

export function driveRouter(drive: DriveConnection, sync: DriveSync): Router {
  const router = Router({ caseSensitive: true, strict: true });
  const status = () => {
    const s = drive.status();
    return { ...s, sync: s.state === 'connected' || s.state === 'error' ? sync.status() : null };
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
      await sync.syncNow();
      res.json(status());
    }),
  );

  router.post(
    '/drive/connect',
    handle(async (_req, res) => {
      res.json(await drive.connect());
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
