import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { checkPath, NotebookError } from '../notes/paths.js';
import { git, type GitPlace } from './git.js';
import { OLDER_REF } from './older.js';

/**
 * Reading the history: a note's versions, one version's text, what changed in it, and notes that
 * were deleted. Only reads, never writes; restoring goes through the app's ordinary, conflict-safe
 * save (the browser sends the old text as a save).
 *
 * Every path is checked by the same rules as the rest of the API before it reaches git, and a
 * version is named by its full commit id, so nothing from a request can be taken by git as an
 * option or a revision expression.
 */

export interface Version {
  /** The commit's full id. */
  id: string;
  /** When it was saved (ISO 8601). */
  date: string;
  /** The note's path in that version (it may have been renamed since). */
  path: string;
  /** A for the first version (added), M for a change, D for the version that deleted it. */
  status: string;
}

export interface DeletedNote {
  path: string;
  /** When it was deleted (ISO 8601). */
  deleted: string;
  /** The last version that had it. */
  id: string;
}

const ID = /^[0-9a-f]{40}$/;
const RS = '\x1e';
const US = '\x1f';
export const MAX_VERSIONS = 200;

export function checkId(id: unknown): string {
  if (typeof id !== 'string' || !ID.test(id)) throw new NotebookError('BAD_REQUEST', 'That is not a version of this notebook.');
  return id;
}

/** A note path as it may have been in an old version: checked by name only, not on disk. */
export function checkNotePath(path: unknown): string {
  checkPath(path, 'note');
  return path as string;
}

async function hasCommits(place: GitPlace): Promise<boolean> {
  if (!existsSync(join(place.gitDir, 'HEAD'))) return false;
  try {
    await git(place, ['rev-parse', '--verify', '--quiet', 'HEAD'], { bare: true });
    return true;
  } catch {
    return false;
  }
}

/** Where the versions start: the history's own, and those brought in from an older install (older.ts). */
async function starts(place: GitPlace): Promise<string[]> {
  const revs: string[] = [];
  if (await hasCommits(place)) revs.push('HEAD');
  try {
    await git(place, ['rev-parse', '--verify', '--quiet', `${OLDER_REF}^{commit}`], { bare: true });
    revs.push(OLDER_REF);
  } catch {
    // none brought in
  }
  return revs;
}

/** The versions of a note, newest first, following it through renames. */
export async function listVersions(place: GitPlace, path: string, limit = MAX_VERSIONS): Promise<Version[]> {
  checkNotePath(path);
  const revs = await starts(place);
  if (revs.length === 0) return [];
  const out = await git(place, ['log', `--max-count=${Math.min(limit, MAX_VERSIONS)}`, '--follow', '--name-status', '-z', `--format=${RS}%H${US}%aI`, ...revs, '--', path], {
    bare: true,
  });
  const versions: Version[] = [];
  for (const record of out.split(RS)) {
    if (!record) continue;
    const [id, date, fields] = parseRecord(record);
    if (!ID.test(id)) continue;
    // `-z --name-status`: status NUL path NUL (renames: R100 NUL old NUL new NUL).
    const status = fields[0] ?? 'M';
    const at = status.startsWith('R') || status.startsWith('C') ? fields[2] : fields[1];
    versions.push({ id, date, path: at || path, status: status[0] ?? 'M' });
  }
  return versions;
}

/**
 * One commit of `git log -z --format=RS%H US%aI[US%P]`: its id, date, first parent, and the
 * NUL-separated fields after.
 */
function parseRecord(record: string): [string, string, string[], string] {
  const nl = record.indexOf('\n');
  const head = (nl < 0 ? record : record.slice(0, nl)).replace(/\0$/, '');
  const [id = '', date = '', parents = ''] = head.split(US);
  const fields = nl < 0 ? [] : record.slice(nl + 1).split('\0');
  return [id, date, fields.filter((f) => f !== ''), parents.split(' ')[0] ?? ''];
}

/** The most of one version that is read (a shared history comes from elsewhere: it is not trusted to be small). */
export const MAX_VERSION_BYTES = 16 * 1024 * 1024;

/** A version's size in bytes, or null if that version doesn't have it. Refused when too big to read. */
async function blobSize(place: GitPlace, id: string, path: string): Promise<number | null> {
  let size: number;
  try {
    size = Number((await git(place, ['cat-file', '-s', `${id}:${path}`], { bare: true })).trim());
  } catch {
    return null;
  }
  if (!Number.isFinite(size) || size > MAX_VERSION_BYTES) throw new NotebookError('TOO_LARGE', 'That version is too big to show here.');
  return size;
}

/** A note's text in a version, or null if that version doesn't have it. */
export async function readVersion(place: GitPlace, id: string, path: string): Promise<string | null> {
  checkId(id);
  checkNotePath(path);
  if ((await blobSize(place, id, path)) === null) return null;
  try {
    return await git(place, ['cat-file', 'blob', `${id}:${path}`], { bare: true, maxBuffer: MAX_VERSION_BYTES + 1024 });
  } catch {
    return null;
  }
}

/**
 * What changed in a version: a unified diff of the note from `before` (the version before it, or
 * nothing for its first version) to `id`. Long diffs are cut.
 */
export async function diffVersion(place: GitPlace, id: string, path: string, before: { id: string; path: string } | null): Promise<{ diff: string; cut: boolean }> {
  checkId(id);
  checkNotePath(path);
  let out: string;
  if (before) {
    checkId(before.id);
    checkNotePath(before.path);
    await blobSize(place, before.id, before.path);
    await blobSize(place, id, path);
    out = await git(place, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--unified=3', `${before.id}:${before.path}`, `${id}:${path}`], { bare: true, maxBuffer: 3 * MAX_VERSION_BYTES });
  } else {
    const text = (await readVersion(place, id, path)) ?? '';
    out = text
      .split('\n')
      .map((line) => `+${line}`)
      .join('\n');
  }
  const LIMIT = 512 * 1024;
  return out.length > LIMIT ? { diff: out.slice(0, LIMIT), cut: true } : { diff: out, cut: false };
}

/** How many versions that deleted something are read for one page of deleted notes. */
export const DELETED_PAGE = 200;

/**
 * Notes that were deleted and are not back, newest deletion first, one page at a time. A page
 * starts at the version before `before` (or at the newest), and `next` is the `before` of the
 * next page (null when there is no more).
 */
export async function deletedNotes(
  place: GitPlace,
  exists: (path: string) => boolean,
  { before = null as string | null, page = DELETED_PAGE } = {},
): Promise<{ notes: DeletedNote[]; next: string | null }> {
  if (!(await hasCommits(place))) return { notes: [], next: null };
  const start = before ? `${checkId(before)}^` : 'HEAD';
  // Renames are found (-M), so a renamed note isn't listed as deleted under its old name.
  const out = await git(
    place,
    ['log', '--diff-filter=D', '-M', `--max-count=${page}`, '--name-only', '-z', `--format=${RS}%H${US}%aI${US}%P`, start],
    { bare: true },
  );
  const records = out.split(RS).filter(Boolean);
  const seen = new Set<string>();
  const notes: DeletedNote[] = [];
  for (const record of records) {
    const [id, date, paths, parent] = parseRecord(record);
    // The text is in the version before the one that deleted it.
    if (!ID.test(id) || !ID.test(parent)) continue;
    for (const p of paths) {
      if (seen.has(p) || !p.toLowerCase().endsWith('.md')) continue;
      seen.add(p);
      try {
        checkNotePath(p);
      } catch {
        continue;
      }
      if (exists(p)) continue;
      notes.push({ path: p, deleted: date, id: parent });
    }
  }
  const last = records.length === page ? parseRecord(records[records.length - 1]!)[0] : '';
  return { notes, next: ID.test(last) ? last : null };
}
