import { basename } from 'node:path';
import { Router } from 'express';
import type { Config } from '../config.js';
import { readTree } from '../notes/folders.js';
import { indexNotes, splitLink, suggestNotes, wikilinkCandidates, type NoteIndex } from '../notes/links.js';
import { NotebookError } from '../notes/paths.js';
import { isPrivate } from '../notes/private.js';
import { recentLimit, recentNotes } from '../notes/recent.js';
import { rootHandler } from './notebook.js';

/**
 * The original app's read-only routes for callers outside the app (a script, an AI tool), with
 * the same requests and answers. Paths are this app's: notebook-relative, with `.md`. The private
 * area is left out of all of them, as from everything made for AI tools: a link to a private note
 * reads as a link to no note.
 *
 *   GET /api/resolve?name=<target>        { target, heading, path, alternatives, resolved, ambiguous }:
 *                                         the note a wikilink target (`Soup`, `Recipes/Soup`,
 *                                         `Soup#Method`) names, or path null; alternatives are the
 *                                         other notes it could have meant
 *   GET /api/resolve/suggest?q=&limit=    [{ name, path, unique }]: notes for a half-typed `[[`,
 *                                         best first (limit 1 to 20, 20 when left out)
 *   GET /api/stats/recent?limit=          [{ path, name, meta: { title, date, theme, tags, starred },
 *                                         mtime }]: the notes changed last (limit 0 to 200, 20
 *                                         when left out)
 */

/** Completions one call gives, at most, as in the original. */
export const MAX_SUGGESTIONS = 20;
/** The longest link target looked up: a name or a path, never a note's worth of text. */
const MAX_TARGET = 1000;

export function resolveRouter(config: Config): Router {
  const router = Router({ caseSensitive: true, strict: true });
  const withRoot = rootHandler(config);
  const hidden = [config.attachmentsDir];
  const index = (root: string): NoteIndex => {
    const paths: string[] = [];
    readTree(root, basename(root), hidden, (note) => {
      if (!isPrivate(note.path)) paths.push(note.path);
    });
    return indexNotes(paths);
  };
  /** One query value, as text: `?name=a&name=b` is a list, and refused. */
  const one = (value: unknown, name: string, required: boolean): string => {
    if (value === undefined && !required) return '';
    if (typeof value !== 'string' || (required && !value.trim())) throw new NotebookError('BAD_REQUEST', `"${name}" is required, as text.`);
    if (value.length > MAX_TARGET) throw new NotebookError('BAD_REQUEST', `"${name}" is too long.`);
    return value;
  };

  router.get(
    '/resolve',
    withRoot((req, res, root) => {
      const { target, heading } = splitLink(one(req.query['name'], 'name', true));
      const [path = null, ...alternatives] = target ? wikilinkCandidates(index(root), target) : [];
      res.json({ target, heading, path, alternatives, resolved: path !== null, ambiguous: alternatives.length > 0 });
    }),
  );

  router.get(
    '/resolve/suggest',
    withRoot((req, res, root) => {
      const q = one(req.query['q'], 'q', false);
      const raw = req.query['limit'];
      const asked = typeof raw === 'string' && /^\d{1,6}$/.test(raw) ? Number(raw) : MAX_SUGGESTIONS;
      res.json(suggestNotes(index(root), q, Math.min(MAX_SUGGESTIONS, Math.max(1, asked))));
    }),
  );

  router.get(
    '/stats/recent',
    withRoot((req, res, root) => {
      res.json(recentNotes(root, hidden, recentLimit(req.query['limit'])));
    }),
  );

  return router;
}
