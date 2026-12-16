import { readFileSync, statSync, watch, type FSWatcher } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { TEMP_MARK } from '../notes/atomicWrite.js';
import { isOwnChange } from './writeRegistry.js';

/**
 * Watches the notebook folder for changes the app did not make: another editor, a script, or a
 * sync program (OneDrive, Dropbox, Google Drive for desktop) bringing in a change from another
 * computer. Each burst of changes is reported once, as notebook-relative paths, so the open pages
 * can refresh.
 *
 * How it watches:
 *
 *   - One recursive `fs.watch` on the notebook folder. On Windows that is a single handle on the
 *     top folder, which leaves every folder under it free to be renamed or moved by Explorer or a
 *     sync program (a watch handle on each folder would make Windows refuse those moves). macOS
 *     has native recursive watching too. On Linux, Node 24 (which the app requires) watches
 *     recursively by adding an inotify watch for each folder.
 *   - If the platform refuses to watch (an old Node without recursive watching on Linux, a
 *     network drive, or Linux's inotify watch limit reached), it scans the folder every few
 *     seconds instead and compares what it finds with what it saw last. That is slower to notice
 *     but works everywhere, and a notebook of a few thousand notes scans in a fraction of a second.
 *
 * What it reports: files, never folders. It keeps the size and modification time of every file it
 * has seen, so a folder that is renamed or deleted (one event) is reported as each file that was
 * in it, and an event that changed nothing (a sync program touching attributes) is dropped.
 *
 * What it leaves out: the app's own writes (see `writeRegistry.ts`), anything in a folder or file
 * whose name starts with a dot (`.git`, `.obsidian`, the app's own temporary files), and other
 * programs' temporary files (`~$Report.docx`, `notes.md~`, `download.tmp`).
 */

/** Quiet time before a burst is reported. A sync program delivers a change as many events. */
export const DEBOUNCE_MS = 1_000;
/** A path must stop changing for this long before it is looked at, so half-written files aren't. */
const SETTLE_MS = 250;
/** How often the scan runs when the platform cannot watch. */
export const POLL_MS = 5_000;
/** How often to check that the folder being watched is still the notebook folder. */
const ROOT_CHECK_MS = 2_000;
/**
 * How long after the platform's watch starts to look at the whole folder once more. On macOS the
 * watch only begins a moment after it is asked for (on another thread), and a change made in
 * between is never reported; this look catches it.
 */
const RECHECK_MS = 1_500;

export interface WatcherOptions {
  /** Called once per burst with notebook-relative paths (forward slashes), sorted. */
  onChange(paths: string[]): void;
  debounceMs?: number;
  settleMs?: number;
  pollMs?: number;
  /** `poll` skips the platform watch (tests, and to try the fallback). */
  mode?: 'auto' | 'poll';
  /** Called once the first look at the folder is done. */
  onReady?(): void;
  log?(message: string): void;
}

export interface FolderWatcher {
  /** How it is watching now: the platform's watch, scanning, or waiting for the folder to appear. */
  readonly mode: 'native' | 'poll' | 'waiting';
  close(): void;
}

/** Whether a notebook-relative path (with `/` or `\`) is one the watcher ignores. */
export function isIgnored(rel: string): boolean {
  for (const part of rel.split(/[\\/]/)) {
    if (part.startsWith('.') || part.startsWith('~$') || part.includes(TEMP_MARK)) return true;
  }
  const lower = rel.toLowerCase();
  return lower.endsWith('~') || lower.endsWith('.tmp');
}

interface Stamp {
  size: number;
  mtimeMs: number;
}

const fold = (path: string): string => (process.platform === 'win32' || process.platform === 'darwin' ? path.toLowerCase() : path);

export function watchFolder(root: string, opts: WatcherOptions): FolderWatcher {
  const debounceMs = opts.debounceMs ?? DEBOUNCE_MS;
  const settleMs = opts.settleMs ?? SETTLE_MS;
  const pollMs = opts.pollMs ?? POLL_MS;
  const log = opts.log ?? ((m: string) => console.log(`[watcher] ${m}`));

  const known = new Map<string, Stamp>();
  const settling = new Map<string, ReturnType<typeof setTimeout>>();
  let pending = new Set<string>();
  let burst: ReturnType<typeof setTimeout> | null = null;
  let fsw: FSWatcher | null = null;
  let poller: ReturnType<typeof setInterval> | null = null;
  let recheck: ReturnType<typeof setTimeout> | null = null;
  let rootId: string | null = null;
  let mode: FolderWatcher['mode'] = 'waiting';
  let usePoll = opts.mode === 'poll';
  let closed = false;
  let ready = false;

  const relOf = (abs: string): string | null => {
    const rel = relative(root, abs);
    if (!rel || rel.startsWith('..')) return null;
    return rel.split(sep).join('/');
  };

  function flush(): void {
    burst = null;
    const paths = [...pending].sort();
    pending = new Set();
    if (paths.length && !closed) opts.onChange(paths);
  }

  /** `abs` changed (`stamp` is what it is now) or went (no stamp): report it unless the app did it. */
  function changed(abs: string, stamp: Stamp | null): void {
    const rel = relOf(abs);
    if (!rel) return;
    const read = (): Buffer | null => {
      try {
        return readFileSync(abs);
      } catch {
        return null;
      }
    };
    if (isOwnChange(abs, stamp && { mtimeMs: stamp.mtimeMs, read })) return;
    pending.add(rel);
    if (burst) clearTimeout(burst);
    burst = setTimeout(flush, debounceMs);
    burst.unref?.();
  }

  function seen(abs: string, stamp: Stamp): void {
    const before = known.get(abs);
    known.set(abs, stamp);
    if (!before || before.size !== stamp.size || before.mtimeMs !== stamp.mtimeMs) changed(abs, stamp);
  }

  /** Every file under `dir` that isn't ignored. A folder that can't be read adds nothing. */
  async function list(dir: string, into = new Map<string, Stamp>()): Promise<Map<string, Stamp>> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return into;
    }
    for (const entry of entries) {
      const abs = join(dir, entry.name);
      if (isIgnored(entry.name)) continue;
      if (entry.isDirectory()) await list(abs, into);
      else if (entry.isFile()) {
        try {
          const st = await lstat(abs);
          into.set(abs, { size: st.size, mtimeMs: st.mtimeMs });
        } catch {
          // Gone between the listing and the look; its own event says so.
        }
      }
    }
    return into;
  }

  const inside = (dir: string) => {
    const d = fold(dir);
    const prefix = d.endsWith(sep) ? d : d + sep;
    return (abs: string) => fold(abs) === d || fold(abs).startsWith(prefix);
  };

  /** Bring what is known under `dir` in line with the disk, reporting each difference. */
  async function reconcile(dir: string): Promise<void> {
    // A notebook on a drive that went away is not a notebook whose notes were all deleted.
    if (!rootIdentity()) return;
    const onDisk = await list(dir);
    if (closed) return;
    for (const [abs, stamp] of onDisk) seen(abs, stamp);
    const under = inside(dir);
    for (const abs of [...known.keys()]) {
      if (under(abs) && !onDisk.has(abs)) {
        known.delete(abs);
        changed(abs, null);
      }
    }
  }

  async function settle(abs: string): Promise<void> {
    let st;
    try {
      st = await lstat(abs);
    } catch {
      st = null;
    }
    if (closed) return;
    if (st?.isFile()) seen(abs, { size: st.size, mtimeMs: st.mtimeMs });
    else if (st?.isDirectory()) await reconcile(abs);
    else if (!st) {
      if (known.delete(abs)) changed(abs, null);
      else await reconcile(abs); // a folder that went: each file that was in it
    }
  }

  function queue(abs: string): void {
    if (closed) return;
    const prior = settling.get(abs);
    if (prior) clearTimeout(prior);
    const t = setTimeout(() => {
      settling.delete(abs);
      if (!ready) return queue(abs); // wait for the first look, to compare against
      settle(abs).catch((err: Error) => log(err.message));
    }, settleMs);
    t.unref?.();
    settling.set(abs, t);
  }

  function rootIdentity(): string | null {
    try {
      const st = statSync(root, { bigint: true });
      return st.isDirectory() ? `${st.dev}:${st.ino}:${st.birthtimeNs}` : null;
    } catch {
      return null;
    }
  }

  function startPolling(): void {
    if (poller) return;
    mode = 'poll';
    poller = setInterval(() => void reconcile(root).catch((err: Error) => log(err.message)), pollMs);
    poller.unref?.();
  }

  /** Once the platform's watch is surely running, catch anything it missed while it started. */
  function recheckSoon(): void {
    if (mode !== 'native') return;
    if (recheck) clearTimeout(recheck);
    recheck = setTimeout(() => {
      recheck = null;
      void reconcile(root).catch((err: Error) => log(err.message));
    }, RECHECK_MS);
    recheck.unref?.();
  }

  function stopWatching(): void {
    if (recheck) clearTimeout(recheck);
    recheck = null;
    fsw?.close();
    fsw = null;
    if (poller) clearInterval(poller);
    poller = null;
    rootId = null;
    mode = 'waiting';
  }

  /** Start watching the folder, natively or by scanning. False when there is no folder yet. */
  function attach(): boolean {
    const id = rootIdentity();
    if (!id) return false;
    rootId = id;
    if (!usePoll) {
      try {
        fsw = watch(root, { recursive: true }, (_event, name) => {
          // No name: the platform dropped events. Look at everything.
          if (name === null) return queue(root);
          if (isIgnored(name)) return;
          queue(join(root, name));
        });
        fsw.on('error', (err) => {
          log(`the folder watch stopped (${err.message}); scanning every ${pollMs / 1000} s instead`);
          fsw?.close();
          fsw = null;
          usePoll = true;
          startPolling();
        });
        mode = 'native';
        return true;
      } catch (err) {
        log(`cannot watch the notes folder (${(err as Error).message}); scanning every ${pollMs / 1000} s instead`);
        usePoll = true;
      }
    }
    startPolling();
    return true;
  }

  // A notes folder deleted and made again, or a drive that comes back, is a new folder to watch.
  const rootCheck = setInterval(() => {
    if (closed) return;
    const id = rootIdentity();
    if (id && id === rootId) return;
    if (rootId) {
      log('the notes folder went away or was replaced; watching again when it is back');
      stopWatching();
    }
    if (id && attach()) {
      void reconcile(root).catch((err: Error) => log(err.message));
      recheckSoon();
    }
  }, ROOT_CHECK_MS);
  rootCheck.unref?.();

  if (attach()) {
    // What is there at the start is not news: it is what later changes are compared against.
    void list(root).then((files) => {
      for (const [abs, stamp] of files) known.set(abs, stamp);
      ready = true;
      opts.onReady?.();
      recheckSoon();
    });
  } else {
    ready = true;
    opts.onReady?.();
  }

  return {
    get mode() {
      return mode;
    },
    close(): void {
      closed = true;
      clearInterval(rootCheck);
      for (const t of settling.values()) clearTimeout(t);
      settling.clear();
      if (burst) clearTimeout(burst);
      stopWatching();
    },
  };
}
