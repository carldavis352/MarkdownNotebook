import { existsSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { registerGone } from '../live/writeRegistry.js';
import { writeFileAtomic } from '../notes/atomicWrite.js';
import { locateSync, NotebookError, recheckSync } from '../notes/paths.js';
import { compareText, isText, originalOf } from '../remote/conflicts.js';
import type { SyncHub } from '../remote/hub.js';

/**
 * The conflicts screen's routes, under `sync/` (see routes/sync.ts): the copies peer sync (and
 * Google Drive sync) kept beside a note when both sides changed the same lines.
 *
 *   GET  sync/conflicts                 [{ copy, original, originalExists, size, mtimeMs }], newest first
 *   GET  sync/conflicts/compare?copy=…  { copy, original, originalExists, text, copySize,
 *                                       originalSize, blocks }: the two side by side, line by line
 *   POST sync/conflicts/resolve         { copy, keep: "original" | "copy" }: keep one. The copy is
 *                                       deleted; with "copy" its bytes first replace the note.
 *
 * Settling is an ordinary write in the notebook, so version history keeps the side not kept, and
 * every synced computer gets the result.
 */

/** Compared side by side only up to this size; larger files are described, not shown. */
const COMPARE_MAX_BYTES = 2 * 1024 * 1024;

type Ready = () => { root: string; hub: SyncHub };

const run =
  (handler: (req: Request, res: Response) => void | Promise<void>) =>
  (req: Request, res: Response, next: NextFunction): void => {
    try {
      Promise.resolve(handler(req, res)).catch(next);
    } catch (err) {
      next(err);
    }
  };

export function conflictsRouter(ready: Ready): Router {
  const router = Router({ caseSensitive: true, strict: true });

  /** A conflict copy named in the request, and its original, both checked by notes/paths.ts. */
  const pair = (root: string, copy: unknown) => {
    if (typeof copy !== 'string') throw new NotebookError('BAD_REQUEST', 'Name the conflict copy.');
    const copyAbs = locateSync(root, copy);
    const original = originalOf(copy);
    if (!original) throw new NotebookError('BAD_PATH', `"${copy}" is not a conflict copy.`);
    const originalAbs = locateSync(root, original);
    if (!existsSync(copyAbs) || !statSync(copyAbs).isFile()) throw new NotebookError('NOT_FOUND', `There is no file "${copy}".`);
    return { copy, copyAbs, original, originalAbs };
  };

  router.get(
    '/conflicts',
    run(async (_req, res) => {
      const { hub } = ready();
      const files = await hub.manifest();
      const present = new Set(files.map((f) => f.path));
      const out = files
        .map((f) => ({ copy: f.path, original: originalOf(f.path), size: f.size, mtimeMs: f.mtimeMs }))
        .filter((c): c is { copy: string; original: string; size: number; mtimeMs: number } => c.original !== null)
        .map((c) => ({ ...c, originalExists: present.has(c.original) }))
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      res.json(out);
    }),
  );

  router.get(
    '/conflicts/compare',
    run((req, res) => {
      const { root } = ready();
      const p = pair(root, req.query['copy']);
      const copySize = statSync(p.copyAbs).size;
      const originalExists = existsSync(p.originalAbs) && statSync(p.originalAbs).isFile();
      const originalSize = originalExists ? statSync(p.originalAbs).size : 0;
      const small = copySize <= COMPARE_MAX_BYTES && originalSize <= COMPARE_MAX_BYTES;
      const copyBytes = small ? readFileSync(p.copyAbs) : null;
      const originalBytes = small && originalExists ? readFileSync(p.originalAbs) : null;
      const text = copyBytes !== null && isText(copyBytes) && (originalBytes === null || isText(originalBytes));
      res.json({
        copy: p.copy,
        original: p.original,
        originalExists,
        text,
        copySize,
        originalSize,
        blocks: text ? compareText(originalBytes?.toString('utf8') ?? '', copyBytes!.toString('utf8')) : [],
      });
    }),
  );

  router.post(
    '/conflicts/resolve',
    run((req, res) => {
      if (!req.is('application/json')) throw new NotebookError('BAD_TYPE', 'Send this as JSON.');
      const { root } = ready();
      const b = (req.body ?? {}) as Record<string, unknown>;
      if (b['keep'] !== 'original' && b['keep'] !== 'copy') throw new NotebookError('BAD_REQUEST', 'keep must be "original" or "copy".');
      const p = pair(root, b['copy']);
      if (b['keep'] === 'original' && !existsSync(p.originalAbs)) throw new NotebookError('NOT_FOUND', `"${p.original}" is not there any more: keep the copy instead.`);
      if (b['keep'] === 'copy') {
        recheckSync(root, p.original, p.originalAbs);
        writeFileAtomic(p.originalAbs, readFileSync(p.copyAbs));
      }
      recheckSync(root, p.copy, p.copyAbs);
      registerGone(p.copyAbs);
      unlinkSync(p.copyAbs);
      res.locals['changed'] = { paths: [p.original, p.copy] };
      res.json({ original: p.original, kept: b['keep'] });
    }),
  );

  return router;
}
