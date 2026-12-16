import { closeSync, existsSync, fstatSync, openSync, readFileSync, unlinkSync } from 'node:fs';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { registerGone } from '../live/writeRegistry.js';
import { writeFileAtomic } from '../notes/atomicWrite.js';
import { locateSync, NotebookError, recheckSync } from '../notes/paths.js';
import { compareText, isText, originalOf } from '../remote/conflicts.js';
import { HASH_RE, hashBuffer, hashFile } from '../remote/manifest.js';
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

/**
 * A file's size, and its bytes if it is small enough to compare, read through one open handle (so
 * both are of the same file); null when there is no such file.
 */
function readSmall(abs: string, max = COMPARE_MAX_BYTES): { size: number; bytes: Buffer | null } | null {
  let fd: number;
  try {
    fd = openSync(abs, 'r');
  } catch {
    return null;
  }
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile()) return null;
    return { size: stats.size, bytes: stats.size <= max ? readFileSync(fd) : null };
  } finally {
    closeSync(fd);
  }
}

const run =
  (handler: (req: Request, res: Response) => void | Promise<void>) =>
  (req: Request, res: Response, next: NextFunction): void => {
    try {
      Promise.resolve(handler(req, res)).catch(next);
    } catch (err) {
      next(err);
    }
  };

export function conflictsRouter(ready: Ready, excluded: (path: string) => boolean): Router {
  const router = Router({ caseSensitive: true, strict: true });

  /** A conflict copy named in the request, and its original, both checked by notes/paths.ts. */
  const pair = (root: string, copy: unknown) => {
    if (typeof copy !== 'string') throw new NotebookError('BAD_REQUEST', 'Name the conflict copy.');
    const copyAbs = locateSync(root, copy);
    const original = originalOf(copy);
    if (!original) throw new NotebookError('BAD_PATH', `"${copy}" is not a conflict copy.`);
    const originalAbs = locateSync(root, original);
    if (excluded(copy) || excluded(original)) throw new NotebookError('FORBIDDEN', `"${copy}" is never synced.`);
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
    run(async (req, res) => {
      const { root } = ready();
      const p = pair(root, req.query['copy']);
      const copy = readSmall(p.copyAbs);
      const orig = readSmall(p.originalAbs);
      if (!copy) throw new NotebookError('NOT_FOUND', `There is no file "${p.copy}".`);
      const originalExists = orig !== null;
      const copySize = copy.size;
      const originalSize = orig?.size ?? 0;
      const copyBytes = copy.bytes;
      const originalBytes = orig?.bytes ?? null;
      const small = copyBytes !== null && (orig === null || originalBytes !== null);
      const text = small && isText(copyBytes!) && (originalBytes === null || isText(originalBytes));
      res.json({
        copy: p.copy,
        original: p.original,
        originalExists,
        text,
        copySize,
        originalSize,
        copyHash: copyBytes ? hashBuffer(copyBytes) : await hashFile(p.copyAbs),
        originalHash: originalBytes ? hashBuffer(originalBytes) : orig ? await hashFile(p.originalAbs) : null,
        blocks: text ? compareText(originalBytes?.toString('utf8') ?? '', copyBytes!.toString('utf8')) : [],
      });
    }),
  );

  router.post(
    '/conflicts/resolve',
    run(async (req, res) => {
      if (!req.is('application/json')) throw new NotebookError('BAD_TYPE', 'Send this as JSON.');
      const { root, hub } = ready();
      const b = (req.body ?? {}) as Record<string, unknown>;
      if (b['keep'] !== 'original' && b['keep'] !== 'copy') throw new NotebookError('BAD_REQUEST', 'keep must be "original" or "copy".');
      const p = pair(root, b['copy']);
      // The versions the person compared: anything else (changed since, by sync or another tab) is refused.
      const copyHash = b['copyHash'];
      const originalHash = b['originalHash'];
      if (typeof copyHash !== 'string' || !HASH_RE.test(copyHash) || (originalHash !== null && (typeof originalHash !== 'string' || !HASH_RE.test(originalHash)))) {
        throw new NotebookError('BAD_REQUEST', 'Name the versions compared: copyHash, and originalHash (null when the note is gone).');
      }
      await hub.exclusive(async () => {
        const copy = readSmall(p.copyAbs, Number.POSITIVE_INFINITY);
        if (!copy) throw new NotebookError('NOT_FOUND', `There is no file "${p.copy}".`);
        const orig = readSmall(p.originalAbs, Number.POSITIVE_INFINITY);
        if (hashBuffer(copy.bytes!) !== copyHash || (orig ? hashBuffer(orig.bytes!) : null) !== originalHash) {
          throw new NotebookError('CONFLICT', 'The note or its copy changed since they were compared. Compare them again.');
        }
        if (b['keep'] === 'original' && !orig) throw new NotebookError('NOT_FOUND', `"${p.original}" is not there any more: keep the copy instead.`);
        if (b['keep'] === 'copy') {
          recheckSync(root, p.original, p.originalAbs);
          writeFileAtomic(p.originalAbs, copy.bytes!);
          hub.forget(p.original);
        }
        recheckSync(root, p.copy, p.copyAbs);
        registerGone(p.copyAbs);
        unlinkSync(p.copyAbs);
        hub.forget(p.copy);
      });
      res.locals['changed'] = { paths: [p.original, p.copy] };
      res.json({ original: p.original, kept: b['keep'] });
    }),
  );

  return router;
}
