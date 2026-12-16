import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Runs git for version history, the one way the app ever runs it:
 *
 *   - `execFile` with an argument list, never a shell, so nothing in a note's name is ever
 *     interpreted;
 *   - always `--git-dir` (the history repository, outside the notebook) and `--work-tree` (the
 *     notebook), so the notebook never holds a `.git` folder or file for a sync program to trip on;
 *   - with none of the computer's or the person's own git settings, so nothing configured
 *     anywhere can make git run a program: no system config or attributes
 *     (`GIT_CONFIG_NOSYSTEM`, `GIT_ATTR_NOSYSTEM`), a global config that is an empty file of the
 *     app's own (`GIT_CONFIG_GLOBAL`), `HOME` a folder of the app's own, no attributes or
 *     excludes file, hooks pointed at an empty folder, no LFS filters, no transports, no commit
 *     signing, no pager, no prompts, no colour. The repository's own `info/attributes` (written
 *     by history.ts) switches off filters and diff drivers that a `.gitattributes` in the
 *     notebook could name;
 *   - with a fixed, impersonal author, so no name or email address ends up in the history;
 *   - with `GIT_*` variables from the environment removed, so a `GIT_DIR` set elsewhere can't
 *     redirect it;
 *   - with git's own upkeep (`gc --auto`, `maintenance run --auto`) done in the foreground, as part
 *     of the command that wrote: git otherwise leaves it running in the background (on Linux and
 *     macOS), where it goes on writing to the repository after the command is done, at the same
 *     time as the app's next git command.
 */

export const AUTHOR_NAME = 'Markdown Notebook';
export const AUTHOR_EMAIL = 'noreply@example.com';

export interface GitPlace {
  /** The history repository (a bare repository), outside the notebook. */
  gitDir: string;
  /** The notebook folder. */
  workTree: string;
  /** The app's state folder: git's HOME, and where the empty hooks folder is. */
  stateDir: string;
}

export class GitError extends Error {
  constructor(
    message: string,
    /** `ENOENT`: git is not installed (or not on PATH). */
    readonly code: string | undefined,
    readonly stderr: string,
  ) {
    super(message);
    this.name = 'GitError';
  }
}

/** Git's paths with forward slashes, as it writes them in `safe.directory`. */
const slashed = (path: string): string => path.replace(/\\/g, '/');

/** git's own folder in the state folder: its HOME, an empty config file, an empty hooks folder. */
interface GitHome {
  home: string;
  empty: string;
  hooks: string;
}

const homes = new Map<string, GitHome>();

function gitHome(stateDir: string): GitHome {
  const known = homes.get(stateDir);
  if (known && existsSync(known.empty)) return known;
  const home = join(stateDir, 'git-home');
  const hooks = join(home, 'hooks');
  const empty = join(home, 'empty-config');
  mkdirSync(hooks, { recursive: true });
  writeFileSync(empty, '');
  const made = { home, empty, hooks };
  homes.set(stateDir, made);
  return made;
}

function environment(stateDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.toUpperCase().startsWith('GIT_')) env[k] = v;
  const { home, empty } = gitHome(stateDir);
  return {
    ...env,
    HOME: home,
    XDG_CONFIG_HOME: home,
    GIT_CONFIG_GLOBAL: empty,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ATTR_NOSYSTEM: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
    // A note's path is a path, never a pattern: `[` or `*` in a name match only themselves.
    GIT_LITERAL_PATHSPECS: '1',
    LC_ALL: 'C',
    GIT_AUTHOR_NAME: AUTHOR_NAME,
    GIT_AUTHOR_EMAIL: AUTHOR_EMAIL,
    GIT_COMMITTER_NAME: AUTHOR_NAME,
    GIT_COMMITTER_EMAIL: AUTHOR_EMAIL,
  };
}

/** The `-c` settings every command gets. */
function settings(place: GitPlace): string[] {
  const { hooks, empty } = gitHome(place.stateDir);
  return [
    `core.hooksPath=${slashed(hooks)}`,
    `core.attributesFile=${slashed(empty)}`,
    `core.excludesFile=${slashed(empty)}`,
    'filter.lfs.process=',
    'filter.lfs.clean=',
    'filter.lfs.smudge=',
    'filter.lfs.required=false',
    'protocol.allow=never',
    'commit.gpgsign=false',
    'tag.gpgsign=false',
    'core.autocrlf=false',
    'core.safecrlf=false',
    'core.quotepath=false',
    'core.fsmonitor=false',
    'core.longpaths=true',
    'gc.auto=256',
    'gc.autoDetach=false',
    'maintenance.autoDetach=false',
    'color.ui=false',
    'i18n.logOutputEncoding=UTF-8',
    // The notebook may belong to another account (a service user on a server).
    `safe.directory=${slashed(place.workTree)}`,
    `safe.directory=${slashed(place.gitDir)}`,
  ].flatMap((s) => ['-c', s]);
}

export interface RunOptions {
  /** Bytes of output allowed (a large note's old version, a diff). */
  maxBuffer?: number;
  /** Without `--work-tree` (bundle, init). */
  bare?: boolean;
  /** More `-c` settings for this one command, after the usual ones. */
  config?: string[];
  /** How long it may run before it is stopped (GIT_TIMEOUT_MS). */
  timeoutMs?: number;
}

/**
 * The longest one git command may run. Generous (a large history's clean-up runs in the foreground
 * now), but not for ever: the history runs its commands one after another, and one that never ends
 * would stop every later save. It is stopped with SIGTERM, so git can remove its lock files.
 */
export const GIT_TIMEOUT_MS = 5 * 60_000;

/** Run one git command for the history. Resolves with its standard output. */
export function git(place: GitPlace, args: string[], { maxBuffer = 32 * 1024 * 1024, bare = false, config = [], timeoutMs = GIT_TIMEOUT_MS }: RunOptions = {}): Promise<string> {
  const full = [...settings(place), ...config.flatMap((c) => ['-c', c]), `--git-dir=${place.gitDir}`, ...(bare ? [] : [`--work-tree=${place.workTree}`]), ...args];
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      full,
      { cwd: bare ? place.stateDir : place.workTree, env: environment(place.stateDir), maxBuffer, windowsHide: true, encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGTERM' },
      (err, stdout, stderr) => {
        if (err && (err as { killed?: boolean }).killed && timeoutMs > 0) {
          const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
          const span = timeoutMs >= 60_000 ? plural(Math.round(timeoutMs / 60_000), 'minute') : plural(timeoutMs / 1000, 'second');
          reject(new GitError(`git ${args[0] ?? ''} took longer than ${span} and was stopped`, 'ETIMEDOUT', stderr));
        } else if (err) {
          const code = (err as NodeJS.ErrnoException).code;
          reject(new GitError(`git ${args[0] ?? ''} failed: ${stderr.trim() || err.message}`, typeof code === 'string' ? code : undefined, stderr));
        } else resolve(stdout);
      },
    );
  });
}

/** Whether git can be run at all. */
export async function gitVersion(stateDir: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('git', ['--version'], { env: environment(stateDir), windowsHide: true, encoding: 'utf8' }, (err, stdout) => resolve(err ? null : stdout.trim()));
  });
}
