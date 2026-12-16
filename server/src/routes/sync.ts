import { createReadStream, mkdirSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync, type BigIntStats } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { notesState } from '../config.js';
import { registerGone, registerWriteHash } from '../live/writeRegistry.js';
import type { Notebook } from '../notebooks/runtime.js';
import { locateSync, NotebookError, recheckSync, syncPathProblem } from '../notes/paths.js';
import { pruneEmptyParents, receiveToTemp, tempPathFor, TooLarge } from '../remote/files.js';
import { DEVICE_NAME, ListingTooLarge, MAX_LISTED_PER_DEVICE, type ListedFile, type SyncHub } from '../remote/hub.js';
import { HASH_RE, hashBuffer, hashFile, isSyncExcluded, LAYOUT_FILE_MAX_BYTES, layoutFileRefused, layoutTooLarge, SYNC_PROTOCOL, type FileEntry } from '../remote/manifest.js';
import { RateLimit } from '../remote/rate.js';
import { DEFAULT_STORAGE_POLICY, isStoredOnHub } from '../remote/storage.js';
import { renameRetrying } from '../notes/atomicWrite.js';
import { conflictsRouter } from './sync-conflicts.js';

/**
 * `/api/sync/…` (and `/api/notebooks/<id>/sync/…`): peer sync, file by file, between this notebook
 * and copies of it on other computers, over a private network such as Tailscale, with no cloud
 * service in the middle. See docs/peer-sync.md.
 *
 *   GET    sync/state                 { epoch, generation }: the cheap "anything new?" poll
 *   GET    sync/manifest              { notebook, epoch, generation, policy, files, held, exclude }
 *   GET    sync/file?path=…           the file's bytes; X-Content-Hash, X-Mtime
 *   PUT    sync/file?path=…           the new bytes (application/octet-stream), with X-Base-Hash
 *                                     (the hash it replaces, or "none" for a new file),
 *                                     X-Content-Hash and X-Mtime. 409 { current } if the file here
 *                                     is not the one named
 *   DELETE sync/file?path=…           with X-Base-Hash; 409 { current } as above
 *   PUT    sync/listing               { root, files }: what the device keeps that this app only lists
 *   GET    sync/listing               every device's listing
 *   GET    sync/status                { notebook, hub: { epoch, generation, devices }, remote, replica }:
 *                                     remote and replica for a copy of a notebook on another server
 *   …      sync/conflicts…            the conflicts screen (see sync-conflicts.ts)
 *
 * **Every write names the version it replaces**, and is refused (409) if the file here is anything
 * else. That one rule makes it safe with several writers: a device can never overwrite a change it
 * hasn't seen (one made in the app a minute ago, or by another device). It hears of it, merges or
 * keeps both, and tries again.
 *
 * **Who may use it** is whoever can reach this port, exactly as for the rest of the API: the app
 * listens on this computer only unless `bind` says otherwise, and then only on a private network
 * address (Tailscale), whose access rules decide which devices those are. Because these routes read
 * and write every file in the notebook, they also: take paths only through notes/paths.ts (never
 * outside the notebook, never by another name), refuse what never syncs, cap a file's size
 * (`sync.maxFileMB`), and limit how fast one address may call them.
 */

/** A listing is one entry per file: room for 20,000 of them. */
const LISTING_MAX_BYTES = 6 * 1024 * 1024;
/** A file time further ahead than this is not believed (the file keeps the time it arrived). */
const MTIME_SLACK_MS = 24 * 60 * 60_000;

type Target = { rel: string; abs: string };

/** A file that went away while it was read is not there; any other failure is a failure. */
const gone = (err: unknown): null => {
  if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
  throw err;
};

/** A JSON request body sent as bytes (express.json takes 10 MB at most), up to `max`. */
async function jsonBody(req: Request, max: number): Promise<unknown> {
  if (req.is('application/json')) return req.body;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) throw new NotebookError('TOO_LARGE', 'The list is too large.');
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new NotebookError('BAD_REQUEST', 'The list is not JSON.');
  }
}

/** The entries of a listing, checked, or an error naming the first that is not usable. */
function listedFiles(raw: unknown): ListedFile[] {
  if (!Array.isArray(raw)) throw new NotebookError('BAD_REQUEST', '"files" must be a list.');
  if (raw.length > MAX_LISTED_PER_DEVICE) throw new NotebookError('TOO_LARGE', `A list can name at most ${MAX_LISTED_PER_DEVICE} files.`);
  return raw.map((f: unknown, i): ListedFile => {
    const e = f as Partial<ListedFile> | null;
    if (
      !e ||
      typeof e.path !== 'string' ||
      e.path.length > 1024 ||
      typeof e.hash !== 'string' ||
      !HASH_RE.test(e.hash) ||
      typeof e.size !== 'number' ||
      !Number.isFinite(e.size) ||
      e.size < 0 ||
      typeof e.mtimeMs !== 'number' ||
      !Number.isFinite(e.mtimeMs)
    ) {
      throw new NotebookError('BAD_REQUEST', `files[${i}] needs a path, size, mtimeMs and a SHA-256 hash.`);
    }
    return { path: e.path, size: e.size, mtimeMs: e.mtimeMs, hash: e.hash };
  });
}

/** Wraps an async handler so its errors reach the app's error handler. */
const run =
  (handler: (req: Request, res: Response) => void | Promise<void>) =>
  (req: Request, res: Response, next: NextFunction): void => {
    try {
      Promise.resolve(handler(req, res)).catch(next);
    } catch (err) {
      next(err);
    }
  };

/** The rate limit, shared by every notebook: it is per address, not per notebook. */
const limit = new RateLimit();

export function syncRouter(nb: Notebook, rate: RateLimit = limit): Router {
  const router = Router({ caseSensitive: true, strict: true });
  const config = nb.config;
  const policy = DEFAULT_STORAGE_POLICY;
  const maxBytes = Math.floor(config.sync.maxFileMB * 1024 * 1024);

  const address = (req: Request): string | undefined => req.socket.remoteAddress ?? undefined;
  const device = (req: Request): string | undefined => {
    const name = req.get('x-sync-device');
    if (name === undefined) return undefined;
    if (!DEVICE_NAME.test(name)) throw new NotebookError('BAD_REQUEST', 'X-Sync-Device must be a device name: letters, digits, spaces, dots, dashes, at most 64.');
    return name;
  };

  /** The notebook's folder and its sync hub, or "not available" while it has none. */
  const ready = (): { root: string; hub: SyncHub } => {
    const hub = nb.syncHub;
    if (!config.notesRoot || !hub || notesState(config) !== 'ready') {
      throw new NotebookError('NO_NOTEBOOK', 'The notes folder is not available.');
    }
    return { root: config.notesRoot, hub };
  };

  /** Never synced, as a file: the built-in rules, the settings, and the layout folder's. */
  const excluded = (path: string): boolean => isSyncExcluded(path, nb.syncRules()) || layoutFileRefused(path);

  /** `?path=`, checked by notes/paths.ts. Paths that never sync are refused, not ignored. */
  const target = (req: Request, root: string): Target => {
    const rel = typeof req.query['path'] === 'string' ? req.query['path'] : '';
    const abs = locateSync(root, rel);
    if (excluded(rel)) throw new NotebookError('FORBIDDEN', `"${rel}" is never synced.`);
    return { rel, abs };
  };

  /**
   * The hash of what is at `abs` now, or null if nothing is. Before a write it is always read from
   * the bytes (`fresh`): a same-size save within one tick of the clock must not look unchanged.
   */
  const currentHash = async (hub: SyncHub, { rel, abs }: Target, fresh = false): Promise<string | null> => {
    let stats;
    try {
      stats = statSync(abs);
    } catch {
      return null;
    }
    if (!stats.isFile()) throw new NotebookError('CONFLICT', `"${rel}" is a folder here.`);
    return (fresh ? null : hub.cachedHash(rel, stats.size, stats.mtimeMs)) ?? (await hashFile(abs).catch(gone));
  };

  /**
   * The hash of what is at `abs`, read from the bytes and then confirmed with no wait in between
   * (`confirm`, called right before acting on it). Hashing a file is asynchronous, and the app's own
   * saves (a note, a block) are not: one that lands while the bytes are read would otherwise be
   * replaced or deleted by a sync that never saw it. `confirm` looks at the file again; if it is not
   * the one that was hashed, or can't be told apart from it by its details (see `trustworthy`), it
   * is hashed again there and then, synchronously, so nothing can come between that answer and the
   * caller's rename or delete.
   */
  const settledHash = async (hub: SyncHub, t: Target): Promise<{ confirm: () => string | null }> => {
    const before = statOrNull(t.abs);
    const hash = await currentHash(hub, t, true);
    return {
      confirm: () => {
        const now = statOrNull(t.abs);
        if (sameFile(before, now) && trustworthy(now)) return hash;
        if (!now) return null;
        if (!now.isFile()) throw new NotebookError('CONFLICT', `"${t.rel}" is a folder here.`);
        try {
          return hashBuffer(readFileSync(t.abs));
        } catch {
          return null; // gone this very moment
        }
      },
    };
  };

  const expected = (req: Request): string | null => {
    const base = req.get('x-base-hash');
    if (base === 'none') return null;
    if (!base || !HASH_RE.test(base)) throw new NotebookError('BAD_REQUEST', 'X-Base-Hash must be the hash being replaced, or "none" for a new file.');
    return base;
  };

  /** A sync write: the hub moved, the device was heard from, these files changed. */
  const changed = (req: Request, res: Response, hub: SyncHub, rel: string): number => {
    const generation = hub.bump();
    res.locals['syncWrite'] = true;
    res.locals['changed'] = { paths: [rel] };
    hub.seen(device(req), address(req), true);
    return generation;
  };

  /**
   * Refuse a file that would take the notebook past `sync.maxNotebookMB`, or leave less than
   * `sync.minFreeMB` free on its disk: a device can't fill the server's disk.
   */
  const roomFor = async (hub: SyncHub, root: string, t: Target, size: number): Promise<void> => {
    let replaced = 0;
    try {
      replaced = statSync(t.abs).size;
    } catch {
      // A new file.
    }
    const total = await hub.totalBytes();
    if (total - replaced + size > config.sync.maxNotebookMB * 1024 * 1024) {
      throw new NotebookError('NO_SPACE', 'This notebook is full: it would be larger than this app allows (sync.maxNotebookMB).');
    }
    const disk = await statfs(root).catch(() => null);
    if (disk && disk.bavail * disk.bsize - size < config.sync.minFreeMB * 1024 * 1024) {
      throw new NotebookError('NO_SPACE', "The server's disk is nearly full (sync.minFreeMB).");
    }
  };

  const conflict = (res: Response, rel: string, current: string | null): void => {
    res.status(409).json({ error: `"${rel}" changed here since the device last saw it.`, code: 'CONFLICT', current });
  };

  // Every request: within the rate limit, and a device that speaks this protocol. A device names
  // itself on every request; the app's own pages never do. One that speaks an older protocol is
  // refused before it can read a manifest (see SYNC_PROTOCOL for why serving it would cost it its
  // own files); it treats the refusal as an outage and keeps trying until it is updated.
  router.use((req, res, next) => {
    const wait = rate.take(address(req) ?? 'unknown');
    if (wait > 0) {
      res.setHeader('Retry-After', String(Math.ceil(wait / 1000)));
      res.status(429).json({ error: 'Too many sync requests; try again shortly.', code: 'RATE_LIMIT' });
      return;
    }
    const name = req.get('x-sync-device');
    if (name !== undefined && !DEVICE_NAME.test(name)) {
      res.status(400).json({ error: 'X-Sync-Device must be a device name: letters, digits, spaces, dots, dashes, at most 64.', code: 'BAD_REQUEST' });
      return;
    }
    if (name !== undefined && Number(req.get('x-sync-protocol') ?? 1) < SYNC_PROTOCOL) {
      res.status(426).json({ error: `This sync client is too old for this app (it needs protocol ${SYNC_PROTOCOL}). Update it.`, code: 'UPGRADE_REQUIRED' });
      return;
    }
    next();
  });

  router.get(
    '/state',
    run((req, res) => {
      const { hub } = ready();
      hub.seen(device(req), address(req));
      res.json({ epoch: hub.epoch, generation: hub.generation });
    }),
  );

  router.get(
    '/manifest',
    run(async (req, res) => {
      const { hub } = ready();
      hub.seen(device(req), address(req));
      // Read the counter BEFORE walking: a change landing mid-walk then shows as a newer generation
      // on the next poll, rather than being folded into a manifest that may or may not have it.
      const generation = hub.generation;
      // `files` sync. `held` are here but not synced (a kind or size this app only lists): a device
      // must leave its own copy of those alone, not read their absence from `files` as a deletion.
      const files: FileEntry[] = [];
      const held: FileEntry[] = [];
      for (const f of await hub.manifest()) (isStoredOnHub(f.path, f.size, policy) ? files : held).push(f);
      // What this side leaves out is missing from `files` too, and is not a deletion either.
      const rules = nb.syncRules();
      const exclude = { patterns: [...(rules.patterns ?? [])], paths: [...(rules.exclude ?? [])] };
      res.json({ notebook: nb.id, epoch: hub.epoch, generation, policy, files, held, exclude });
    }),
  );

  /**
   * A device's whole list of the files it keeps that this app does not store. Recorded so the app
   * can show them (dimmed, with the device's name). Nothing here is moved or deleted because of it.
   */
  router.put(
    '/listing',
    run(async (req, res) => {
      const { hub } = ready();
      const who = device(req);
      if (!who) throw new NotebookError('BAD_REQUEST', 'X-Sync-Device must name the device this list is from.');
      const body = (await jsonBody(req, LISTING_MAX_BYTES)) as { root?: unknown; files?: unknown } | null;
      // eslint-disable-next-line no-control-regex
      const deviceRoot = typeof body?.root === 'string' ? body.root.slice(0, 1024).replace(/[\u0000-\u001f\u007f]/g, '') : '';
      // Checked by name only: nothing in the list is looked for on disk.
      const listed = listedFiles(body?.files).filter((f) => syncPathProblem(f.path) === null && !excluded(f.path) && !isStoredOnHub(f.path, f.size, policy));
      try {
        await hub.setListing(who, deviceRoot, listed, address(req) ?? '');
      } catch (err) {
        if (err instanceof ListingTooLarge) throw new NotebookError('TOO_LARGE', err.message);
        throw err;
      }
      hub.seen(who, address(req));
      // The notebook menu's size line says what each device keeps that this app only lists.
      nb.usage.changed();
      res.locals['unchanged'] = true;
      res.json({ device: who, listed: listed.length });
    }),
  );

  router.get(
    '/listing',
    run((_req, res) => {
      res.json(ready().hub.listings());
    }),
  );

  router.get(
    '/file',
    run(async (req, res) => {
      const { root, hub } = ready();
      hub.seen(device(req), address(req));
      const t = target(req, root);
      const hash = await currentHash(hub, t);
      if (hash === null) throw new NotebookError('NOT_FOUND', `There is no file "${t.rel}".`);
      const stats = statSync(t.abs);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Length', String(stats.size));
      res.setHeader('X-Content-Hash', hash);
      res.setHeader('X-Mtime', String(Math.round(stats.mtimeMs)));
      await new Promise<void>((done, reject) => {
        const stream = createReadStream(t.abs);
        stream.on('error', reject);
        res.on('close', () => {
          stream.destroy();
          done();
        });
        stream.pipe(res);
      });
    }),
  );

  router.put(
    '/file',
    run(async (req, res) => {
      const { root, hub } = ready();
      const t = target(req, root);
      const base = expected(req);
      const sent = req.get('x-content-hash') ?? '';
      if (!HASH_RE.test(sent)) throw new NotebookError('BAD_REQUEST', 'X-Content-Hash must be the SHA-256 of the body.');
      if (!req.is('application/octet-stream')) throw new NotebookError('BAD_TYPE', 'Send the file as application/octet-stream.');
      const length = Number(req.get('content-length'));
      if (Number.isFinite(length) && length > maxBytes) throw new NotebookError('TOO_LARGE', `"${t.rel}" is larger than this app takes (sync.maxFileMB).`);
      if (Number.isFinite(length) && layoutTooLarge(t.rel, length)) throw new NotebookError('TOO_LARGE', `"${t.rel}" is a layout file larger than 2 MB.`);
      if (Number.isFinite(length)) await roomFor(hub, root, t, length);

      try {
        mkdirSync(dirname(t.abs), { recursive: true });
      } catch {
        throw new NotebookError('CONFLICT', `Can't make the folder for "${t.rel}": part of that path is a file here.`);
      }
      // The folder was made just now: check again that nothing on the way is a link.
      recheckSync(root, t.rel, t.abs);
      const tmp = tempPathFor(t.abs);
      let got;
      try {
        got = await receiveToTemp(req, tmp, t.rel.startsWith('.layout/') ? Math.min(maxBytes, LAYOUT_FILE_MAX_BYTES) : maxBytes);
      } catch (err) {
        if (err instanceof TooLarge) throw new NotebookError('TOO_LARGE', `"${t.rel}" is larger than this app takes (sync.maxFileMB).`);
        throw err;
      }
      if (got.hash !== sent) {
        rmSync(tmp, { force: true });
        throw new NotebookError('BAD_REQUEST', `"${t.rel}" arrived damaged, or changed while it was sent (its hash does not match).`);
      }
      if (!isStoredOnHub(t.rel, got.size, policy)) {
        rmSync(tmp, { force: true });
        throw new NotebookError('FORBIDDEN', `"${t.rel}" is a kind or size of file this app lists but does not keep.`);
      }

      const mtime = Number(req.get('x-mtime'));
      try {
        await roomFor(hub, root, t, got.size);
      } catch (err) {
        rmSync(tmp, { force: true });
        throw err;
      }
      const result = await hub.exclusive(async () => {
        const settled = await settledHash(hub, t).catch((err: unknown) => {
          rmSync(tmp, { force: true });
          throw err;
        });
        // From here to the rename nothing waits, so an app save can't land in between unseen.
        let current: string | null;
        try {
          current = settled.confirm();
        } catch (err) {
          rmSync(tmp, { force: true });
          throw err;
        }
        if (current !== base) {
          rmSync(tmp, { force: true });
          return { conflict: current };
        }
        try {
          recheckSync(root, t.rel, t.abs);
          // Registered before the rename, so the folder watcher knows the change is the app's own.
          registerWriteHash(t.abs, got.hash);
          renameRetrying(tmp, t.abs);
        } catch (err) {
          rmSync(tmp, { force: true });
          throw err;
        }
        if (Number.isFinite(mtime) && mtime > 0 && mtime < Date.now() + MTIME_SLACK_MS) {
          const when = new Date(mtime);
          utimesSync(t.abs, when, when);
        }
        const stats = statSync(t.abs);
        hub.remember(t.rel, stats.size, stats.mtimeMs, got.hash);
        return { stats };
      });

      if ('conflict' in result) {
        conflict(res, t.rel, result.conflict ?? null);
        return;
      }
      const generation = changed(req, res, hub, t.rel);
      res.json({ path: t.rel, hash: got.hash, size: result.stats.size, mtimeMs: result.stats.mtimeMs, generation });
    }),
  );

  router.delete(
    '/file',
    run(async (req, res) => {
      const { root, hub } = ready();
      const t = target(req, root);
      const base = expected(req);
      const result = await hub.exclusive(async () => {
        // Confirmed with no wait before the delete, as for an upload.
        const current = (await settledHash(hub, t)).confirm();
        if (current === null) return { gone: true as const };
        if (current !== base) return { conflict: current };
        recheckSync(root, t.rel, t.abs);
        registerGone(t.abs);
        unlinkSync(t.abs);
        hub.forget(t.rel);
        pruneEmptyParents(root, t.rel);
        return { deleted: true as const };
      });
      if ('conflict' in result) {
        conflict(res, t.rel, result.conflict ?? null);
        return;
      }
      if ('gone' in result) {
        // Already gone is what the device wanted. Not a change.
        hub.seen(device(req), address(req));
        res.locals['unchanged'] = true;
        res.json({ path: t.rel, deleted: false, generation: hub.generation });
        return;
      }
      const generation = changed(req, res, hub, t.rel);
      res.json({ path: t.rel, deleted: true, generation });
    }),
  );

  router.get(
    '/status',
    run((_req, res) => {
      const { hub } = ready();
      res.json({ notebook: nb.id, hub: hub.status(), remote: nb.remote, replica: nb.replica?.status() ?? null });
    }),
  );

  router.use(conflictsRouter(ready, excluded));

  /** A copy of a notebook on another server: allow its waiting deletes, or keep the files. */
  router.post(
    '/replica/deletes',
    run((req, res) => {
      if (!req.is('application/json')) throw new NotebookError('BAD_TYPE', 'Send this as JSON.');
      const replica = nb.replica;
      if (!replica) throw new NotebookError('NOT_FOUND', 'This notebook is not a copy of one on another server.');
      const b = (req.body ?? {}) as Record<string, unknown>;
      if ((b['direction'] !== 'local' && b['direction'] !== 'remote') || typeof b['allow'] !== 'boolean') {
        throw new NotebookError('BAD_REQUEST', 'Send { direction: "local" | "remote", allow: true | false }.');
      }
      replica.decide(b['direction'], b['allow']);
      void replica.syncNow().catch(() => undefined);
      res.locals['unchanged'] = true;
      res.json({ replica: replica.status() });
    }),
  );

  router.use((_req, res) => {
    res.status(404).json({ error: 'No such API.', code: 'NOT_FOUND' });
  });
  return router;
}

/** With `bigint`, so a Windows file ID above 2^53 keeps every digit, and times keep nanoseconds. */
function statOrNull(abs: string): BigIntStats | null {
  try {
    return statSync(abs, { bigint: true });
  } catch {
    return null;
  }
}

/** Still the same file, unchanged: what an atomic save (a new file renamed in) or an edit changes. */
function sameFile(a: BigIntStats | null, b: BigIntStats | null): boolean {
  if (!a || !b) return a === b;
  return a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

/** Changes this recent may not have moved a coarse clock: FAT and exFAT keep 2 s, some network and cloud drives 1 s. */
export const COARSE_CLOCK_MS = 3000;

/**
 * Whether a file's details can be trusted to show a change since it was hashed. Not when it has no
 * file ID (`ino` 0: some network and cloud-drive mounts) or it changed so recently that a same-size
 * edit might leave its times as they were on a coarse clock; then it is hashed again.
 */
export function trustworthy(stats: BigIntStats | null, now = Date.now()): boolean {
  if (!stats) return true;
  if (stats.ino === 0n) return false;
  const newest = stats.mtimeMs > stats.ctimeMs ? stats.mtimeMs : stats.ctimeMs;
  return BigInt(now) - newest >= BigInt(COARSE_CLOCK_MS);
}
