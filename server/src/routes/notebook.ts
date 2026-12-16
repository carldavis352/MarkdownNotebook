import { statSync } from 'node:fs';
import { basename } from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { notesState, type Config } from '../config.js';
import type { Changed } from '../live/events.js';
import { createFolder, deleteFolder, moveFolder } from '../notes/folders.js';
import { forgetMigratedFolder, MIGRATION_META_FILE, moveMigratedFolder, moveMigratedNote } from '../notes/migration-meta.js';
import { readTreeWithMeta } from '../notes/note-meta.js';
import { moveFolderKeepingLinks, moveNoteKeepingLinks } from '../notes/link-updates.js';
import { createNote, deleteNote, freeNoteName, moveNote, readNote, saveBlock, saveNote } from '../notes/notes.js';
import { deleteLayout, deleteLayoutFolder, moveLayout, moveLayoutFolder, readLayout, writeLayout } from '../notes/layouts.js';
import { layoutFileOf, LAYOUT_DIR, locate, NotebookError, spelledOnDisk } from '../notes/paths.js';
import { privateDestination } from '../notes/private.js';
import { fromTemplate } from '../notes/templates.js';

/**
 * The notebook's API. Paths are notebook-relative with forward slashes; a note's includes `.md`.
 * In a URL each part is encoded on its own: `/api/notes/Garden%20Journal/Spring%20planting.md`.
 *
 *   GET    /api/tree                      folders and notes
 *   GET    /api/notes/<path>              one note: { path, content, hash, modifiedMs }
 *   POST   /api/notes                     { path, content? } or { folder }: a new note. Optional:
 *                                         template (a template's name), makeFolders (true)
 *   PUT    /api/notes/<path>              { content, baseHash }: save, refused if it changed
 *   PUT    /api/blocks/<path>             { index, content, base }: save one block (Blocks view),
 *                                         refused only if that block is no longer `base`; answers
 *                                         with the whole note, other blocks as they are on disk
 *   DELETE /api/notes/<path>
 *   POST   /api/notes/move                { from, to, updateLinks? }: rename or move a note; with
 *                                         updateLinks, links to it are changed to match
 *                                         (see notes/link-updates.ts), listed in updatedLinks
 *   POST   /api/folders                   { path }
 *   POST   /api/folders/move              { from, to, updateLinks? }: rename or move a folder
 *   DELETE /api/folders/<path>            the folder and everything in it
 *   POST   /api/private                   { path, kind: 'note' | 'folder', updateLinks? }: make it
 *                                         private, moving it to `private/<path>` (the server picks
 *                                         the place): { from, to, updatedLinks? }
 *   GET    /api/layout/<path>             where the note's blocks sit on its board (notes/layouts.ts)
 *   PUT    /api/layout/<path>             { view, blocks }: save that; answers with what was kept
 *   GET    /api/full-path?path=&kind=     { path }: where a note, folder or file is on the server's
 *                                         disk, for "Copy path". It shows the computer's own folder
 *                                         names to whoever can use the app (see SECURITY.md)
 *
 * A note's layout goes with it when it is renamed, moved or deleted (made private too), and with
 * its folder. So does its entry in `migration-meta.json`, when an older install left one (see
 * notes/migration-meta.ts), except on a single note's delete, which leaves the entry as that
 * install did.
 */

/** The `*path` part of a URL, decoded, as one notebook-relative path. */
function urlPath(req: Request): string {
  const raw = (req.params as Record<string, string | string[] | undefined>)['path'];
  return Array.isArray(raw) ? raw.join('/') : (raw ?? '');
}

export function text(body: unknown, key: string, { optional = false } = {}): string {
  const value = (body as Record<string, unknown> | undefined)?.[key];
  if (value === undefined && optional) return '';
  if (typeof value !== 'string') throw new NotebookError('BAD_REQUEST', `"${key}" is required, as text.`);
  return value;
}

/** The layout files of these notes changed too, for Google Drive sync (see notebooks/api.ts). */
function layoutsWrote(res: Response, notes: string[]): void {
  res.locals['wrote'] = notes.map((note) => `${LAYOUT_DIR}/${layoutFileOf(note)}`);
}

/** `migration-meta.json` changed too (when `did`), for Google Drive sync. */
function migrationWrote(res: Response, did: boolean): void {
  if (did) res.locals['wrote'] = [...((res.locals['wrote'] as string[] | undefined) ?? []), MIGRATION_META_FILE];
}

/** Say what a request changed, for the other open pages (see `live/events.ts`). */
export function changed(res: Response, paths: string[], moves?: Changed['moves']): void {
  res.locals['changed'] = moves ? { paths, moves } : { paths };
}

export type Handler = (req: Request, res: Response, root: string) => void;

/** Wraps a handler so it runs with the notes folder, or answers that there isn't one right now. */
export const rootHandler =
  (config: Config) =>
  (handler: Handler) =>
  (req: Request, res: Response, next: NextFunction): void => {
    try {
      if (!config.notesRoot || notesState(config) !== 'ready') {
        throw new NotebookError('NO_NOTEBOOK', 'The notes folder is not available. See the start page.');
      }
      handler(req, res, config.notesRoot);
    } catch (err) {
      next(err);
    }
  };

export function notebookRouter(config: Config, now: () => Date = () => new Date()): Router {
  const router = Router({ caseSensitive: true, strict: true });
  const withRoot = rootHandler(config);

  router.get(
    '/tree',
    withRoot((_req, res, root) => {
      res.json(readTreeWithMeta(root, basename(root)));
    }),
  );

  router.post(
    '/notes/move',
    withRoot((req, res, root) => {
      // As on disk, so the links found to it, and the tabs showing it, are the ones that move.
      const [from, to] = [spelledOnDisk(root, text(req.body, 'from')), text(req.body, 'to')];
      if ((req.body as Record<string, unknown>)['updateLinks'] !== true) {
        const note = moveNote(root, from, to);
        moveLayout(root, from, note.path);
        layoutsWrote(res, [from, note.path]);
        migrationWrote(res, moveMigratedNote(root, from, note.path));
        changed(res, [from, note.path], [{ from, to: note.path }]);
        res.json(note);
        return;
      }
      const { updated } = moveNoteKeepingLinks(root, [config.attachmentsDir], from, to);
      moveLayout(root, from, to);
      layoutsWrote(res, [from, to]);
      migrationWrote(res, moveMigratedNote(root, from, to));
      changed(res, [from, to, ...updated], [{ from, to }]);
      res.json({ ...readNote(root, to), updatedLinks: updated });
    }),
  );

  router.post(
    '/notes',
    withRoot((req, res, root) => {
      const body = req.body as Record<string, unknown> | undefined;
      const path = typeof body?.['path'] === 'string' ? body['path'] : freeNoteName(root, text(body, 'folder'));
      const template = text(body, 'template', { optional: true });
      const content = template ? fromTemplate(root, config.templatesFolder, template, path, now()) : text(body, 'content', { optional: true });
      const note = createNote(root, path, content, { makeFolders: body?.['makeFolders'] === true });
      changed(res, [note.path]);
      res.status(201).json(note);
    }),
  );

  router.get(
    '/notes/*path',
    withRoot((req, res, root) => {
      res.json(readNote(root, urlPath(req)));
    }),
  );

  router.put(
    '/notes/*path',
    withRoot((req, res, root) => {
      const note = saveNote(root, urlPath(req), text(req.body, 'content'), text(req.body, 'baseHash'));
      changed(res, [note.path]);
      res.json(note);
    }),
  );

  router.put(
    '/blocks/*path',
    withRoot((req, res, root) => {
      const index = (req.body as Record<string, unknown> | undefined)?.['index'];
      if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) throw new NotebookError('BAD_REQUEST', '"index" is required, as a whole number.');
      const note = saveBlock(root, urlPath(req), index, text(req.body, 'content'), text(req.body, 'base'));
      changed(res, [note.path]);
      res.json(note);
    }),
  );

  router.delete(
    '/notes/*path',
    withRoot((req, res, root) => {
      const path = urlPath(req);
      deleteNote(root, path);
      deleteLayout(root, path);
      layoutsWrote(res, [path]);
      changed(res, [path]);
      res.status(204).end();
    }),
  );

  router.post(
    '/folders/move',
    withRoot((req, res, root) => {
      // As on disk, so the links found to it, and the tabs showing it, are the ones that move.
      const [from, to] = [spelledOnDisk(root, text(req.body, 'from')), text(req.body, 'to')];
      if ((req.body as Record<string, unknown>)['updateLinks'] !== true) {
        moveFolder(root, from, to);
        moveLayoutFolder(root, from, to);
        migrationWrote(res, moveMigratedFolder(root, from, to));
        changed(res, [from, to], [{ from, to }]);
        res.json({ path: to });
        return;
      }
      const { updated } = moveFolderKeepingLinks(root, [config.attachmentsDir], from, to);
      moveLayoutFolder(root, from, to);
      migrationWrote(res, moveMigratedFolder(root, from, to));
      changed(res, [from, to, ...updated], [{ from, to }]);
      res.json({ path: to, updatedLinks: updated });
    }),
  );

  // Make a note or folder private (see notes/private.ts): a move to `private/` and its own path.
  router.post(
    '/private',
    withRoot((req, res, root) => {
      const body = req.body as Record<string, unknown> | undefined;
      const from = spelledOnDisk(root, text(body, 'path'));
      const kind = body?.['kind'];
      if (kind !== 'note' && kind !== 'folder') throw new NotebookError('BAD_REQUEST', '"kind" must be "note" or "folder".');
      const to = privateDestination(root, from, kind);
      let updated: string[] = [];
      if (body?.['updateLinks'] === true) {
        updated = (kind === 'note' ? moveNoteKeepingLinks : moveFolderKeepingLinks)(root, [config.attachmentsDir], from, to).updated;
      } else if (kind === 'note') moveNote(root, from, to);
      else moveFolder(root, from, to);
      if (kind === 'note') {
        moveLayout(root, from, to);
        layoutsWrote(res, [from, to]);
        migrationWrote(res, moveMigratedNote(root, from, to));
      } else {
        moveLayoutFolder(root, from, to);
        migrationWrote(res, moveMigratedFolder(root, from, to));
      }
      changed(res, [from, to, ...updated], [{ from, to }]);
      res.json({ from, to, updatedLinks: updated });
    }),
  );

  router.post(
    '/folders',
    withRoot((req, res, root) => {
      const path = text(req.body, 'path');
      createFolder(root, path);
      changed(res, [path]);
      res.status(201).json({ path });
    }),
  );

  router.delete(
    '/folders/*path',
    withRoot((req, res, root) => {
      const path = urlPath(req);
      const removed = deleteFolder(root, path);
      deleteLayoutFolder(root, path);
      migrationWrote(res, forgetMigratedFolder(root, path));
      changed(res, [path]);
      res.json({ path, ...removed });
    }),
  );

  router.get(
    '/layout/*path',
    withRoot((req, res, root) => {
      const path = urlPath(req);
      readNote(root, path);
      res.json(readLayout(root, path));
    }),
  );

  router.put(
    '/layout/*path',
    withRoot((req, res, root) => {
      const path = urlPath(req);
      const layout = writeLayout(root, path, readNote(root, path).content, req.body);
      // Not a change to any note: nothing for the open pages, but Google Drive sync syncs it soon.
      layoutsWrote(res, [path]);
      res.json(layout);
    }),
  );

  router.get(
    '/full-path',
    withRoot((req, res, root) => {
      const kind = req.query['kind'];
      if (kind !== 'note' && kind !== 'folder' && kind !== 'file') throw new NotebookError('BAD_REQUEST', '"kind" must be note, folder or file.');
      const path = req.query['path'];
      const full = locate(root, typeof path === 'string' ? path : '', kind, { allowRoot: kind === 'folder' });
      const found = statSync(full, { throwIfNoEntry: false });
      if (!found || (kind === 'folder' ? !found.isDirectory() : !found.isFile())) throw new NotebookError('NOT_FOUND', 'It is not there any more.');
      res.json({ path: full });
    }),
  );

  return router;
}
