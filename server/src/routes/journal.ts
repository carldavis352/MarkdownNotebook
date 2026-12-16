import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { Router } from 'express';
import type { Config } from '../config.js';
import { journalStats, localDay } from '../notes/journal-stats.js';
import { createNote, readNote, type Note } from '../notes/notes.js';
import { checkPath, nameOf, NotebookError, parentOf } from '../notes/paths.js';
import { dailyPath, DAILY_TEMPLATE, fromTemplate, isDay, listTemplates, readTemplate } from '../notes/templates.js';
import { changed, rootHandler, text } from './notebook.js';

/**
 * Daily notes and templates.
 *
 *   GET  /api/settings                    { dailyFolder, templatesFolder, attachmentsDir, maxUploadMB,
 *                                         notebookId }
 *   GET  /api/templates                   [{ name, path }] in the templates folder
 *   GET  /api/templates/fill?name=&note=  { content }: a template's text with its placeholders
 *                                         filled in for that note (its name; a daily note's own
 *                                         day), to apply to a note that already exists
 *   POST /api/daily                       { date: 'YYYY-MM-DD' }: that day's note, made if it isn't
 *                                         there yet (from the Daily template, when there is one).
 *                                         { note, created }
 *   GET  /api/daily/stats?today=YYYY-MM-DD  { today, totalDays, streak: { current, longest },
 *                                         thisDayLastYear: { date, exists, path } }, from
 *                                         every note with a day: its `date` property, or
 *                                         a name such as 2026-03-14.md. `today` is the browser's (this
 *                                         computer's when left out): a server may be in another time zone.
 */
/**
 * A stable id for the notebook, for keys in the browser (unsaved drafts): a hash of the folder's
 * location, never the location itself.
 */
export function notebookId(root: string | null): string {
  if (!root) return '';
  let where = resolve(root);
  try {
    where = realpathSync.native(where);
  } catch {
    // not there right now: the configured path will do
  }
  if (process.platform === 'win32' || process.platform === 'darwin') where = where.toLowerCase();
  return createHash('sha256').update(`markdown-notebook:${where}`).digest('hex').slice(0, 16);
}

export function journalRouter(config: Config, now: () => Date = () => new Date()): Router {
  const router = Router({ caseSensitive: true, strict: true });
  const withRoot = rootHandler(config);

  router.get('/settings', (_req, res) => {
    res.json({
      dailyFolder: config.dailyFolder,
      templatesFolder: config.templatesFolder,
      attachmentsDir: config.attachmentsDir,
      maxUploadMB: config.maxUploadMB,
      notebookId: notebookId(config.notesRoot),
    });
  });

  router.get(
    '/templates',
    withRoot((_req, res, root) => {
      res.json(listTemplates(root, config.templatesFolder));
    }),
  );

  router.get(
    '/daily/stats',
    withRoot((req, res, root) => {
      const asked: unknown = req.query['today'];
      // Once, as text: `?today=a&today=b` is a list, and refused.
      if (asked !== undefined && (typeof asked !== 'string' || !isDay(asked))) throw new NotebookError('BAD_REQUEST', '"today" is not a date written YYYY-MM-DD.');
      const today: string = typeof asked === 'string' ? asked : localDay(now());
      res.json(journalStats(root, config.dailyFolder, today));
    }),
  );

  router.get(
    '/templates/fill',
    withRoot((req, res, root) => {
      const name = req.query['name'];
      const note = req.query['note'];
      if (typeof name !== 'string' || !name) throw new NotebookError('BAD_REQUEST', '"name" is required, as text.');
      if (typeof note !== 'string') throw new NotebookError('BAD_REQUEST', '"note" is required, as text.');
      checkPath(note, 'note');
      const path: string = note;
      const day = nameOf(path).replace(/\.md$/i, '');
      const daily = parentOf(path) === config.dailyFolder && isDay(day) ? day : undefined;
      res.json({ content: fromTemplate(root, config.templatesFolder, name, path, now(), daily) });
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
        const note = createNote(root, path, content, { makeFolders: true });
        changed(res, [note.path]);
        res.status(201).json({ note, created: true });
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
