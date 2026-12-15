import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Runs git for version history, the one way the app ever runs it:
 *
 *   - `execFile` with an argument list, never a shell, so nothing in a note's name is ever
 *     interpreted;
 *   - always `--git-dir` (the history repository, outside the notebook) and `--work-tree` (the
 *     notebook), so the notebook never holds a `.git` folder or file for a sync program to trip on;
 *   - with none of the computer's or the person's own git settings: no system config
 *     (`GIT_CONFIG_NOSYSTEM`), `HOME` set to the app's state folder (so no `~/.gitconfig`), hooks
 *     pointed at an empty folder, no commit signing, no pager, no prompts, no colour;
 *   - with a fixed, impersonal author, so no name or email address ends up in the history;
 *   - with `GIT_*` variables from the environment removed, so a `GIT_DIR` set elsewhere can't
 *     redirect it.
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

function environment(stateDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.toUpperCase().startsWith('GIT_')) env[k] = v;
  return {
    ...env,
    HOME: stateDir,
    XDG_CONFIG_HOME: stateDir,
    GIT_CONFIG_NOSYSTEM: '1',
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
  const hooks = join(place.stateDir, 'history-hooks');
  mkdirSync(hooks, { recursive: true });
  return [
    `core.hooksPath=${slashed(hooks)}`,
    'commit.gpgsign=false',
    'tag.gpgsign=false',
    'core.autocrlf=false',
    'core.safecrlf=false',
    'core.quotepath=false',
    'core.fsmonitor=false',
    'core.longpaths=true',
    'gc.auto=256',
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
}

/** Run one git command for the history. Resolves with its standard output. */
export function git(place: GitPlace, args: string[], { maxBuffer = 32 * 1024 * 1024, bare = false }: RunOptions = {}): Promise<string> {
  const full = [...settings(place), `--git-dir=${place.gitDir}`, ...(bare ? [] : [`--work-tree=${place.workTree}`]), ...args];
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      full,
      { cwd: bare ? place.stateDir : place.workTree, env: environment(place.stateDir), maxBuffer, windowsHide: true, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err) {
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
