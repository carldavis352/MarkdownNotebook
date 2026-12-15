import { Router } from 'express';
import type { Config } from '../config.js';
import { createNote, readNote, type Note } from '../notes/notes.js';
import { NotebookError } from '../notes/paths.js';
import { dailyPath, DAILY_TEMPLATE, fromTemplate, isDay, listTemplates, readTemplate } from '../notes/templates.js';
import { rootHandler, text } from './notebook.js';

/**
 * Daily notes and templates.
 *
 *   GET  /api/settings                    { dailyFolder, templatesFolder, attachmentsDir, maxUploadMB }
 *   GET  /api/templates                   [{ name, path }] in the templates folder
 *   POST /api/daily                       { date: 'YYYY-MM-DD' }: that day's note, made if it isn't
 *                                         there yet (from the Daily template, when there is one).
 *                                         { note, created }
 */
export function journalRouter(config: Config, now: () => Date = () => new Date()): Router {
  const router = Router({ caseSensitive: true, strict: true });
  const withRoot = rootHandler(config);

  router.get('/settings', (_req, res) => {
    res.json({ dailyFolder: config.dailyFolder, templatesFolder: config.templatesFolder, attachmentsDir: config.attachmentsDir, maxUploadMB: config.maxUploadMB });
  });

  router.get(
    '/templates',
    withRoot((_req, res, root) => {
      res.json(listTemplates(root, config.templatesFolder));
    }),
  );

  router.post(
    '/daily',
    withRoot((req, res, root) => {
      const date = text(req.body, 'date');
      if (!isDay(date)) throw new NotebookError('BAD_REQUEST', `"${date}" is not a date written YYYY-MM-DD.`);
      const path = dailyPath(config.dailyFolder, date);
      const open = (): Note | null => {
        try {
          return readNote(root, path);
        } catch (err) {
          if (err instanceof NotebookError && err.code === 'NOT_FOUND') return null;
          throw err;
        }
      };
      const existing = open();
      if (existing) {
        res.json({ note: existing, created: false });
        return;
      }
      const content = readTemplate(root, config.templatesFolder, DAILY_TEMPLATE) === null ? '' : fromTemplate(root, config.templatesFolder, DAILY_TEMPLATE, path, now(), date);
      try {
        res.status(201).json({ note: createNote(root, path, content, { makeFolders: true }), created: true });
      } catch (err) {
        // Made a moment ago by another tab: open that one.
        const made = err instanceof NotebookError && err.code === 'EXISTS' ? open() : null;
        if (!made) throw err;
        res.json({ note: made, created: false });
      }
    }),
  );

  return router;
}
