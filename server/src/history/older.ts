import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, rmSync, statfsSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { NotebookError } from '../notes/paths.js';
import { git, type GitPlace } from './git.js';

/**
 * Versions from an older install, brought into this app's history once.
 *
 * The app Markdown Notebook replaces kept its version history in a `.git` folder inside the
 * notebook. This app keeps its own (`history.git`, outside the notebook) and never uses a `.git`
 * in the notebook as a repository: git reads a repository's own settings and runs what they name
 * (`core.fsmonitor`, `core.sshCommand`, filters, hooks), and a folder in a synced notebook can
 * arrive from anywhere. So git is never run in it, or pointed at it, at all.
 *
 * Instead its stored versions are copied as files, and only those: the object files
 * (`objects/xx/…` and `objects/pack/pack-….pack`, by name: never an index, which git makes itself
 * with `index-pack --strict`, checking every object) and the commit its `HEAD` names
 * (read as text: a branch name, then that branch's id from `refs/heads/` or `packed-refs`).
 * Nothing else is read: not its config, hooks, info or `alternates`, not its index, not its
 * working files. Links are not followed, the total is capped (2 GB), and there must be room for it. The copy goes into a new,
 * empty repository of the app's own in its state folder (made and run by the hardened git of
 * git.ts), from which this app's history fetches that one commit, with every object checked
 * (`fsckObjects`), into its own ref, `refs/older/main`. The copy is then deleted.
 *
 * The versions are then read like the app's own (versions.ts lists both). The notebook's `.git`
 * is left as it is.
 */

/** Where the older versions are kept in this app's history. */
export const OLDER_REF = 'refs/older/main';

/** The most copied from an older history. */
export const MAX_OLDER_BYTES = 2 * 1024 * 1024 * 1024;

const ID = /^[0-9a-f]{40}$/;
const LOOSE_DIR = /^[0-9a-f]{2}$/;
const LOOSE_FILE = /^[0-9a-f]{38}$/;
const PACK_FILE = /^pack-[0-9a-f]{40}\.pack$/;
const BRANCH = /^refs\/heads\/[A-Za-z0-9._/-]{1,200}$/;

export interface OlderHistoryStatus {
  /** The notebook has a `.git` folder (an older install's history). */
  found: boolean;
  /** It has a `.git` file instead: that history is kept elsewhere, and is brought in with the command. */
  elsewhere: boolean;
  /** Older versions are in this app's history already. */
  imported: boolean;
}

/** What `notesRoot` has, and whether it was brought in. Never runs git in the notebook. */
export async function olderHistoryStatus(place: GitPlace | null, notesRoot: string): Promise<OlderHistoryStatus> {
  const dotGit = lstatSync(join(notesRoot, '.git'), { throwIfNoEntry: false });
  return {
    found: dotGit?.isDirectory() === true,
    elsewhere: dotGit?.isFile() === true,
    imported: place ? await hasOlder(place) : false,
  };
}

async function hasOlder(place: GitPlace): Promise<boolean> {
  if (!existsSync(join(place.gitDir, 'HEAD'))) return false;
  try {
    await git(place, ['rev-parse', '--verify', '--quiet', `${OLDER_REF}^{commit}`], { bare: true });
    return true;
  } catch {
    return false;
  }
}

/** A small text file of the old repository, read without following links; null when not there. */
function readSmall(path: string, max = 64 * 1024 * 1024): string | null {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch {
    return null;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > max) return null;
    const buf = Buffer.alloc(stat.size);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** The commit the old repository's HEAD names, read as text. */
export function olderHead(source: string): string {
  const head = readSmall(join(source, 'HEAD'), 4096)?.trim();
  if (!head) throw new NotebookError('NOT_FOUND', 'The older history has no HEAD.');
  if (ID.test(head)) return head;
  const ref = /^ref: (\S+)$/.exec(head)?.[1];
  if (!ref || !BRANCH.test(ref) || ref.split('/').some((n) => n === '..' || n === '.' || n === '')) {
    throw new NotebookError('BAD_REQUEST', 'The older history’s HEAD is not a branch this app can read.');
  }
  const loose = readSmall(join(source, ...ref.split('/')), 4096)?.trim();
  if (loose && ID.test(loose)) return loose;
  for (const line of (readSmall(join(source, 'packed-refs')) ?? '').split('\n')) {
    const [id, name] = line.trim().split(' ');
    if (name === ref && id && ID.test(id)) return id;
  }
  throw new NotebookError('NOT_FOUND', 'The older history has no versions (or uses SHA-256 ids, which this app does not read).');
}

/** Copy one file, not following a link, counting what was copied against `budget`. */
function copyFile(from: string, to: string, budget: { left: number }): void {
  let src: number;
  try {
    src = openSync(from, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch {
    return; // a link (or gone): not copied
  }
  let dst: number | null = null;
  try {
    const stat = fstatSync(src);
    if (!stat.isFile()) return;
    // Where O_NOFOLLOW doesn't exist (Windows), the name must not be a link either.
    if (lstatSync(from).isSymbolicLink()) return;
    if (stat.size > budget.left) throw new NotebookError('TOO_LARGE', 'The older history is too big to bring in.');
    dst = openSync(to, 'wx', 0o644);
    const buf = Buffer.alloc(1024 * 1024);
    for (let at = 0; ; ) {
      const n = readSync(src, buf, 0, buf.length, at);
      if (n === 0) break;
      at += n;
      budget.left -= n;
      if (budget.left < 0) throw new NotebookError('TOO_LARGE', 'The older history is too big to bring in.');
      writeSync(dst, buf, 0, n);
    }
  } finally {
    closeSync(src);
    if (dst !== null) closeSync(dst);
  }
}

/** The names in a folder of the old repository, when it is a real folder (not a link); else none. */
function namesIn(dir: string): string[] {
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) return [];
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** The old repository's object files to copy, by name only: loose objects and packs (never their indexes). */
function objectFiles(source: string): { rel: string[]; size: number }[] {
  const from = join(source, 'objects');
  const out: { rel: string[]; size: number }[] = [];
  const add = (rel: string[]) => {
    const stat = lstatSync(join(from, ...rel), { throwIfNoEntry: false });
    if (stat?.isFile()) out.push({ rel, size: stat.size });
  };
  for (const dir of namesIn(from)) {
    if (LOOSE_DIR.test(dir)) for (const f of namesIn(join(from, dir)).filter((n) => LOOSE_FILE.test(n))) add([dir, f]);
    else if (dir === 'pack') for (const f of namesIn(join(from, 'pack')).filter((n) => PACK_FILE.test(n))) add(['pack', f]);
    // Anything else (info/alternates above all, and every pack's .idx: git makes its own) is not read.
  }
  return out;
}

/** Room enough on the disk for the copy and for the history to take it in. */
function checkRoom(dir: string, bytes: number): void {
  let free: number;
  try {
    const fs = statfsSync(dir);
    free = Number(fs.bavail) * Number(fs.bsize);
  } catch {
    return; // can't be told: the copy fails cleanly if the disk fills
  }
  if (free < bytes * 2 + 64 * 1024 * 1024) throw new NotebookError('NO_SPACE', 'There is not enough free space on this disk to bring in the older history.');
}

/** Copy the listed object files into `objects`, counting against `maxBytes` as they are read. */
function copyObjects(source: string, objects: string, files: { rel: string[] }[], maxBytes: number): string[] {
  const from = join(source, 'objects');
  const budget = { left: maxBytes };
  const packs: string[] = [];
  for (const { rel } of files) {
    mkdirSync(join(objects, ...rel.slice(0, -1)), { recursive: true });
    copyFile(join(from, ...rel), join(objects, ...rel), budget);
    if (rel[0] === 'pack' && existsSync(join(objects, ...rel))) packs.push(join(objects, ...rel));
  }
  return packs;
}

/**
 * Bring the versions of the older history at `source` (a `.git` folder) into the history at
 * `place`. Says how many versions it brought; 0 when they are there already.
 */
export async function importOlderHistory(place: GitPlace, source: string, { maxBytes = MAX_OLDER_BYTES } = {}): Promise<{ versions: number }> {
  const stat = lstatSync(source, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) throw new NotebookError('NOT_FOUND', 'There is no older history folder to bring in (a .git folder; not a link).');
  if (!existsSync(join(place.gitDir, 'HEAD'))) throw new NotebookError('NO_HISTORY', 'Version history has not started yet.');
  const head = olderHead(source);
  if (await hasCommit(place, head)) {
    if (!(await hasOlder(place))) await git(place, ['update-ref', OLDER_REF, head], { bare: true });
    return { versions: 0 };
  }
  // A new, empty repository of the app's own, beside the history: only object files go in it.
  const staging = `${place.gitDir}-older-${process.pid}-${Date.now()}`;
  const stage: GitPlace = { gitDir: staging, workTree: place.workTree, stateDir: place.stateDir };
  try {
    mkdirSync(staging, { recursive: true });
    await git(stage, ['init', '--quiet', '--bare', '--initial-branch=main', staging], { bare: true });
    const files = objectFiles(source);
    const total = files.reduce((n, f) => n + f.size, 0);
    if (total > maxBytes) throw new NotebookError('TOO_LARGE', 'The older history is too big to bring in.');
    checkRoom(dirname(staging), total);
    const packs = copyObjects(source, join(staging, 'objects'), files, maxBytes);
    // Each pack is indexed by git here, checking every object in it, before anything reads it.
    for (const pack of packs) await git(stage, ['index-pack', '--strict', pack], { bare: true });
    if (!(await hasCommit(stage, head))) throw new NotebookError('BAD_REQUEST', 'The older history is missing the version its HEAD names.');
    await git(stage, ['update-ref', 'refs/heads/main', head], { bare: true });
    // Every object that comes over is checked; nothing else of the copy is used.
    await git(place, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', staging, `+refs/heads/main:${OLDER_REF}`], {
      bare: true,
      config: ['protocol.file.allow=always', 'transfer.fsckObjects=true', 'fetch.fsckObjects=true', 'fetch.writeCommitGraph=false'],
    });
    const count = Number((await git(place, ['rev-list', '--count', OLDER_REF], { bare: true })).trim());
    return { versions: Number.isFinite(count) ? count : 0 };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

async function hasCommit(place: GitPlace, id: string): Promise<boolean> {
  try {
    await git(place, ['cat-file', '-e', `${id}^{commit}`], { bare: true });
    return true;
  } catch {
    return false;
  }
}
