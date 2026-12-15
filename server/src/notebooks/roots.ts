import { accessSync, constants, lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, posix, relative, resolve, sep, win32 } from 'node:path';
import { NotebookError } from '../notes/paths.js';

/**
 * Checks a folder on the server that someone wants to add as a notebook.
 *
 * This is the most sensitive thing the app does: a notebook's folder can be read and changed by
 * whoever can open the app, so adding one hands the browser that folder. The rules, in order:
 *
 *   1. Text only, an absolute path (or `~/…`), no control characters. On Windows no network
 *      (`\\server\share`) or device (`\\?\`, `\\.\`) paths: looking at a network path would make
 *      Windows sign in to that server.
 *   2. Under one of the `notebookRoots` folders (default: the home folder), compared before the
 *      disk is touched, so nothing outside them is even looked at.
 *   3. It exists and is a folder, not a link or a junction, and no folder on the way to it is one:
 *      its real location must be the path given (letter case aside on Windows and macOS). Then the
 *      real location is checked against `notebookRoots` again.
 *   4. Not a system folder, the top of a drive, or a folder of every user's homes; not the home
 *      folder itself (it holds the app's own state).
 *   5. Not inside the app's state folder (unless in the folder for new notebooks), and not holding
 *      it, the settings folder or the app itself, nor inside or holding another notebook. Nested
 *      notebooks would each watch, sync and record the other's files.
 *
 * What it returns is the folder's real, full path: the one that is stored, and shown to the
 * person before they confirm.
 */

export interface RootRules {
  /** Folders a notebook may be in (already absolute). */
  allowed: string[];
  /** The app's state folder (history, notebooks.json). */
  stateDir: string | null;
  /** Where new notebooks' folders are made; inside it is allowed even when it is in `stateDir`. */
  notebooksDir: string | null;
  /** Other folders a notebook must not hold: the settings folder, the app itself, history repositories. */
  protectedDirs: string[];
  /** The folders of the notebooks there are now. */
  notebooks: { name: string; root: string }[];
  /** The user's home folder (tests set it). */
  home?: string;
}

const MAX_PATH = 1024;
const foldsCase = process.platform === 'win32' || process.platform === 'darwin';
const fold = (p: string): string => (foldsCase ? p.normalize('NFC').toLowerCase() : p);

const refuse = (why: string): never => {
  throw new NotebookError('BAD_PATH', why);
};

/** Whether `inner` is `outer` or inside it, by name, with this platform's case rules. */
export function within(outer: string, inner: string): boolean {
  const rel = relative(fold(resolve(outer)), fold(resolve(inner)));
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

const overlaps = (a: string, b: string): boolean => within(a, b) || within(b, a);

/** The real location of a folder, or the path as given when it isn't there. */
function real(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

/** The path someone typed, made absolute; throws when it can't be a notebook folder at all. */
export function parseRootInput(raw: unknown, platform: NodeJS.Platform = process.platform): string {
  if (typeof raw !== 'string') return refuse('The folder must be given as text.');
  // Windows Explorer's "Copy as path" puts quotes round it.
  let text = raw.trim().replace(/^"(.*)"$/s, '$1').trim();
  if (text === '') refuse('Type the full path of a folder on the server.');
  if (text.length > MAX_PATH) refuse('That path is too long.');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(text)) refuse('That path contains a control character.');
  const path = platform === 'win32' ? win32 : posix;
  if (/^~(?=$|[\\/])/.test(text)) text = path.join(homedir(), text.slice(1));
  if (platform === 'win32') {
    if (/^[\\/]{2}/.test(text)) refuse('Network and device paths (starting with \\\\) cannot be notebooks. Use a folder on a drive of the server.');
    if (!/^[a-zA-Z]:[\\/]/.test(text)) refuse('Type the full path of the folder, starting with its drive, such as C:\\Users\\you\\Notes.');
  } else if (!text.startsWith('/')) {
    refuse('Type the full path of the folder, starting with / (or ~ for your home folder).');
  }
  return path.resolve(text);
}

/** Folders in a home folder that hold a person's other files too. */
const BROAD = /^(documents|my documents|desktop|downloads|pictures|photos|videos|movies|music|onedrive|onedrive - .*|dropbox|google drive|my drive|icloud drive|box)$/i;

/** System folders, and folders that hold every user's homes: never a notebook, nor inside one (some). */
function systemProblem(path: string, home: string, platform: NodeJS.Platform, listed = false): string | null {
  const { root } = parse(path);
  if (fold(path) === fold(root)) return 'the top of a drive cannot be a notebook';
  // `.ssh`, `.config`, `.git`: tools' and programs' own folders, often with keys in them.
  if (relative(root, path).split(sep).some((name) => name.startsWith('.'))) return 'folders whose names start with a dot belong to programs, not notes';
  if (fold(path) === fold(home)) return 'your whole home folder cannot be a notebook (the app keeps its own files in it). Choose a folder inside it';
  // Documents, Downloads, a whole OneDrive: far more than notes. A folder inside one is fine.
  if (!listed && fold(dirname(path)) === fold(home) && BROAD.test(basename(path))) return `that holds far more than notes. Make or choose a folder inside it, such as ${join(path, 'Notes')}`;
  if (platform === 'win32') {
    const drive = root;
    const env = process.env;
    const inside = [env.SystemRoot ?? join(drive, 'Windows'), env.ProgramFiles ?? join(drive, 'Program Files'), env['ProgramFiles(x86)'] ?? join(drive, 'Program Files (x86)'), env.ProgramData ?? join(drive, 'ProgramData'), join(drive, '$Recycle.Bin'), join(drive, 'System Volume Information')];
    if (inside.some((d) => within(d, path))) return 'that is a Windows system folder';
    if (fold(path) === fold(join(drive, 'Users'))) return 'that folder holds every user’s files';
    if (within(join(home, 'AppData'), path)) return 'that is a folder for programs’ own files (AppData)';
  } else {
    const inside = ['/bin', '/boot', '/dev', '/etc', '/lib', '/lib32', '/lib64', '/proc', '/run', '/sbin', '/sys', '/usr', '/var', '/snap', '/System', '/Library', '/Applications', '/private', '/cores', '/Volumes/Macintosh HD'];
    if (inside.some((d) => within(d, path))) return 'that is a system folder';
    if (within(join(home, 'Library'), path)) return 'that is a folder for programs’ own files (Library)';
    if (['/home', '/Users', '/root', '/opt', '/srv', '/mnt', '/media', '/tmp', '/Volumes'].some((d) => fold(path) === fold(d))) return 'that folder is too broad to be a notebook';
  }
  return null;
}

/**
 * Check a folder someone wants to add as a notebook. Returns its real full path; throws a
 * NotebookError ('BAD_PATH' or 'EXISTS') that says why not.
 */
export function checkNotebookRoot(raw: unknown, rules: RootRules, platform: NodeJS.Platform = process.platform, { writable = true } = {}): string {
  const path = parseRootInput(raw, platform);
  const allowedHere = (p: string, realRoots: boolean): boolean =>
    rules.allowed.some((a) => within(realRoots ? real(a) : a, p)) || (rules.notebooksDir !== null && within(realRoots ? real(rules.notebooksDir) : rules.notebooksDir, p));
  // Before the disk is touched: nothing outside the allowed folders is looked at. (Checked twice:
  // once with this platform's case rules, once as a plain path check static analysis recognises.)
  const base = [...rules.allowed, ...(rules.notebooksDir ? [rules.notebooksDir] : [])].find((a) => within(a, path));
  const rel = base === undefined ? '..' : relative(base, path);
  if (!allowedHere(path, false) || rel.startsWith('..') || isAbsolute(rel)) {
    return refuse(`Notebooks can only be added from ${rules.allowed.join(' or ')}. To allow another folder, add it to "notebookRoots" in config.json.`);
  }

  let info;
  try {
    info = lstatSync(path);
  } catch {
    return refuse(`There is no folder at ${path}.`);
  }
  if (info.isSymbolicLink()) refuse(`${path} is a link (or junction) to another folder. Add the folder it points to instead, if it is allowed.`);
  if (!info.isDirectory()) refuse(`${path} is a file, not a folder.`);

  const actual = real(path);
  if (fold(actual) !== fold(path)) {
    refuse(`${path} is reached through a link, a junction or a short name; its real location is ${actual}. Add that path instead, if it is allowed.`);
  }
  if (!allowedHere(actual, true)) refuse(`${actual} is outside the folders notebooks can be added from.`);

  const state = rules.stateDir ? real(rules.stateDir) : null;
  const newOnes = rules.notebooksDir ? real(rules.notebooksDir) : null;
  // A folder the app made for a notebook earlier (one removed from the list, say) may be added back.
  const inNewOnes = newOnes !== null && within(newOnes, actual) && fold(newOnes) !== fold(actual);
  // A folder listed in notebookRoots itself was chosen on purpose: only the hard rules apply to it.
  const listed = rules.allowed.some((a) => fold(real(a)) === fold(actual));
  const system = inNewOnes ? null : systemProblem(actual, resolve(rules.home ?? homedir()), platform, listed);
  if (system) refuse(`${actual}: ${system}.`);
  if (state) {
    if (within(actual, state)) refuse(`${actual} holds the app's own files (its state folder). Choose a folder inside it that does not.`);
    if (within(state, actual) && !inNewOnes) refuse(`${actual} is inside the app's own state folder.`);
  }
  for (const dir of rules.protectedDirs) {
    if (within(actual, real(dir))) refuse(`${actual} holds the app's own files (settings, the program or version history). Choose a folder inside it that does not.`);
  }
  for (const nb of rules.notebooks) {
    if (overlaps(actual, real(nb.root))) {
      throw new NotebookError('EXISTS', `${actual} is inside, or holds, the notebook "${nb.name}" (${nb.root}). Notebooks cannot be inside one another.`);
    }
  }
  if (!writable) return actual;
  try {
    accessSync(actual, constants.R_OK | constants.W_OK);
  } catch {
    refuse(`The app cannot write to ${actual}. On a Linux server, the service may only write to the folders listed in its ReadWritePaths (see the server guide).`);
  }
  return actual;
}

/** Whether two notebook folders overlap (one is, or holds, the other). */
export function rootsOverlap(a: string, b: string): boolean {
  return overlaps(real(a), real(b));
}
