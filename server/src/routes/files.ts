import { randomBytes } from 'node:crypto';
import { createWriteStream, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import busboy from 'busboy';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { notesState, type Config } from '../config.js';
import { attachmentsFolder, attachmentUsage, deleteUnused, keepUpload, NOT_ATTACHABLE, unusedAttachments, uploadName } from '../notes/attachments.js';
import { TEMP_MARK } from '../notes/atomicWrite.js';
import { firstBytes, kindOf, listFiles, serving, type NotebookFile } from '../notes/files.js';
import { isNotePath, locate, nameOf, NotebookError } from '../notes/paths.js';
import { changed, rootHandler } from './notebook.js';

/**
 * Files that are not notes, and attachments.
 *
 *   GET  /api/files                        [{ path, size, kind, modifiedMs, createdMs }]: every file
 *                                          that is not a note (kind: image, audio, video, pdf, text, other)
 *   GET  /api/files/<path>                 the file, read-only (?download=1: as a download).
 *                                          Range requests work, for audio and video.
 *   POST /api/attachments                  multipart/form-data with one file, field "file": saved
 *                                          in the attachments folder under a free name.
 *                                          201 { path, size, kind }
 *   GET  /api/attachments                  { files: [{ file, path, size, referencedBy, privateRefs }],
 *                                          scanned, skipped, privateSkipped }: every attachment with
 *                                          the notes that mention it (the original app's list, for
 *                                          callers outside the app); private notes counted, not named
 *   GET  /api/attachments/unused           { files, scanned }: attachments no note mentions
 *   POST /api/attachments/delete           { paths }: delete those of them still unused now.
 *                                          { deleted, kept }
 *
 * Uploads are refused from other websites' pages like every other change (see platform/guard.ts):
 * a multipart form is exactly what a hostile page could post here.
 */

/** The `*path` part of a URL, decoded, as one notebook-relative path. */
function urlPath(req: Request): string {
  const raw = (req.params as Record<string, string | string[] | undefined>)['path'];
  return Array.isArray(raw) ? raw.join('/') : (raw ?? '');
}

const mb = (bytes: number): string => `${Math.round(bytes / 1024 / 1024)} MB`;

/** Read the one file in a multipart upload into `temp`. Resolves to the name the browser gave it. */
function receive(req: Request, temp: string, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let parser: busboy.Busboy;
    try {
      parser = busboy({ headers: req.headers, defParamCharset: 'utf8', limits: { files: 1, fileSize: maxBytes, fields: 0, parts: 2, headerPairs: 20 } });
    } catch {
      reject(new NotebookError('BAD_REQUEST', 'Send the file as multipart/form-data, in a field called "file".'));
      return;
    }
    let failed: NotebookError | null = null;
    let name: string | null = null;
    let written: Promise<void> | null = null;
    const fail = (err: NotebookError): void => {
      failed ??= err;
    };
    parser.on('file', (field, stream, info) => {
      if (field !== 'file' || name !== null) {
        stream.resume();
        return;
      }
      name = info.filename ?? '';
      if (!uploadName(name)) {
        fail(new NotebookError('BAD_TYPE', NOT_ATTACHABLE));
        stream.resume();
        return;
      }
      const out = createWriteStream(temp, { flags: 'wx' });
      written = new Promise((done, broke) => {
        out.on('close', done);
        out.on('error', broke);
      });
      stream.on('limit', () => {
        fail(new NotebookError('TOO_LARGE', `That file is too big to attach: the limit is ${mb(maxBytes)}.`));
        stream.unpipe(out);
        out.end();
        stream.resume();
      });
      stream.pipe(out);
    });
    parser.on('filesLimit', () => fail(new NotebookError('BAD_REQUEST', 'Attach one file at a time.')));
    parser.on('partsLimit', () => fail(new NotebookError('BAD_REQUEST', 'Attach one file at a time.')));
    parser.on('error', () => reject(failed ?? new NotebookError('BAD_REQUEST', 'The upload could not be read.')));
    parser.on('close', () => {
      void (written ?? Promise.resolve()).then(
        () => {
          if (failed) reject(failed);
          else if (name === null) reject(new NotebookError('BAD_REQUEST', 'Send the file as multipart/form-data, in a field called "file".'));
          else resolve(name);
        },
        reject,
      );
    });
    req.on('aborted', () => reject(new NotebookError('BAD_REQUEST', 'The upload stopped before it finished.')));
    req.pipe(parser);
  });
}

export function filesRouter(config: Config): Router {
  const router = Router({ caseSensitive: true, strict: true });
  const withRoot = rootHandler(config);
  const maxBytes = Math.floor(config.maxUploadMB * 1024 * 1024);

  router.get(
    '/files',
    withRoot((_req, res, root) => {
      res.json(listFiles(root, ''));
    }),
  );

  router.get(
    '/files/*path',
    withRoot((req, res, root) => {
      const path = urlPath(req);
      if (isNotePath(path)) throw new NotebookError('BAD_PATH', 'Notes are read with /api/notes.');
      const full = locate(root, path, 'file');
      if (!statSync(full, { throwIfNoEntry: false })?.isFile()) throw new NotebookError('NOT_FOUND', `There is no file "${path}".`);
      const how = serving(path, req.query['download'] === '1', kindOf(path) === 'pdf' ? firstBytes(full, 8) : undefined);
      // (Before the type: Express would set one from the extension.)
      if (!how.inline) res.attachment(nameOf(path));
      res.setHeader('Content-Type', how.contentType);
      res.setHeader('Content-Security-Policy', how.policy);
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      res.setHeader('Cache-Control', 'no-cache');
      // The path was checked above; a notebook may itself be inside a dot folder.
      res.sendFile(full, { dotfiles: 'allow', acceptRanges: true, cacheControl: false }, (err) => {
        if (!err || res.headersSent) return;
        // The file's own type and download name are not the error's.
        const status = (err as { status?: number }).status ?? 500;
        res.removeHeader('Content-Disposition');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        if (status === 416) res.status(416).json({ error: 'That part of the file is not there.', code: 'RANGE' });
        else if (status === 404) res.status(404).json({ error: `There is no file "${path}".`, code: 'NOT_FOUND' });
        else res.status(status >= 400 && status < 600 ? status : 500).json({ error: 'The file could not be sent.' });
      });
    }),
  );

  router.post('/attachments', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      if (!config.notesRoot || notesState(config) !== 'ready') {
        throw new NotebookError('NO_NOTEBOOK', 'The notes folder is not available. See the start page.');
      }
      const root = config.notesRoot;
      // Said at once, rather than after the whole file has arrived.
      const declared = Number(req.headers['content-length']);
      if (declared > maxBytes + 64 * 1024) {
        res.setHeader('Connection', 'close');
        throw new NotebookError('TOO_LARGE', `That file is too big to attach: the limit is ${mb(maxBytes)}.`);
      }
      const dir = attachmentsFolder(root, config.attachmentsDir);
      // A dot name, so the tree, the file list and other editors pass over it while it arrives.
      const temp = join(dir, `.upload${TEMP_MARK}${randomBytes(8).toString('hex')}`);
      try {
        const name = await receive(req, temp, maxBytes);
        const saved: NotebookFile = keepUpload(root, config.attachmentsDir, temp, name);
        changed(res, [saved.path]);
        res.status(201).json(saved);
      } finally {
        rmSync(temp, { force: true });
      }
    })().catch((err: unknown) => {
      // The rest of a refused upload is not read; the browser is told, and the connection closed.
      if (!req.complete) res.setHeader('Connection', 'close');
      next(err);
    });
  });

  router.get(
    '/attachments',
    withRoot((_req, res, root) => {
      res.json(attachmentUsage(root, config.attachmentsDir));
    }),
  );

  router.get(
    '/attachments/unused',
    withRoot((_req, res, root) => {
      res.json(unusedAttachments(root, config.attachmentsDir));
    }),
  );

  router.post(
    '/attachments/delete',
    withRoot((req, res, root) => {
      const result = deleteUnused(root, config.attachmentsDir, (req.body as Record<string, unknown> | undefined)?.['paths']);
      changed(res, result.deleted);
      res.json(result);
    }),
  );

  return router;
}
