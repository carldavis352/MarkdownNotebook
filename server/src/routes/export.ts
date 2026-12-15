import { Router } from 'express';
import type { Config } from '../config.js';
import { checkFilter, checkFormat, writeExport } from '../notes/export.js';
import { NotebookError } from '../notes/paths.js';
import { rootHandler } from './notebook.js';

/**
 * The notebook as one document for an AI tool (see notes/export.ts). Reading only; it is the text,
 * here, and nothing is sent anywhere.
 *
 *   GET /api/export[?from=YYYY-MM-DD&to=YYYY-MM-DD&tag=&folder=&format=md|json]
 *       md (the default): text/markdown, the notes oldest first. json: { markdown, noteCount,
 *       truncated }. Written a note at a time. Notes in the private folder are never in it.
 */
export function exportRouter(config: Config): Router {
  const router = Router({ caseSensitive: true, strict: true });
  const withRoot = rootHandler(config);

  router.get(
    '/export',
    withRoot((req, res, root) => {
      const q: Record<string, unknown> = {};
      for (const key of ['from', 'to', 'tag', 'folder', 'format']) {
        const v = req.query[key];
        if (v !== undefined && typeof v !== 'string') throw new NotebookError('BAD_REQUEST', `"${key}" was given more than once.`);
        q[key] = v;
      }
      const filter = checkFilter(q);
      const format = checkFormat(q['format']);
      res.status(200).type(format === 'json' ? 'application/json' : 'text/markdown; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      let gone = false;
      res.on('close', () => (gone = true));
      const sink = {
        write: (text: string): Promise<void> | void => {
          if (gone) throw new Error('the export was not read to its end');
          if (res.write(text)) return;
          return new Promise<void>((resolve) => {
            const done = () => {
              res.off('drain', done);
              res.off('close', done);
              resolve();
            };
            res.on('drain', done);
            res.on('close', done);
          });
        },
      };
      writeExport(root, [config.attachmentsDir], filter, format, sink).then(
        () => res.end(),
        (err: unknown) => {
          if (!gone) console.error('[markdown-notebook] export failed', err);
          res.destroy();
        },
      );
    }),
  );

  return router;
}
