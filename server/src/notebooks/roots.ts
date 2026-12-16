import { accessSync, constants, lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, posix, relative, resolve, sep, win32 } from 'node:path';
import { NotebookError } from '../notes/paths.js';

/**
 * Checks a folder on the server that someone wants to add as a notebook, and checks it again
 * while the notebook is in use.
 *
 * This is the most sensitive thing the app does: a notebook's folder can be read and changed by
 * whoever can open the app, so adding one hands the browser that folder. The rules, in order:
 *
 *   1. Text only, an absolute path (or `~/…`), no control characters. On Windows no network
 *      (`\\server\share`) or device (`\\?\`, `\\.\`) paths: looking at a network path would make
 *      Windows sign in to that server.
 *   2. By its name alone, before the disk is touched: under one of the `notebookRoots` folders
 *      (default: the home folder) or the folder for new notebooks; not a system folder, the top of
 *      a drive, the home folder, a whole Documents or OneDrive folder, or a dot-folder; not
 *      inside, or holding, the app's state folder, settings or program, or another notebook.
 *   3. On disk: it exists and is a folder, not a link or a junction, and no folder on the way to it
 *      is one: its real location must be the path given (letter case aside on Windows and macOS).
 *      Then step 2 again, for the real location.
 *   4. The app can write there.
 *
 * Only one rule is waived, for the folder the app makes new notebooks in (`<state>/notebooks` by
 * default): a folder inside it may be in the state folder, and below AppData or a dot-folder such
 * as `~/.local`, on the way to it. Every other rule holds there too.
 *
 * What it returns is the folder's real, full path: the one that is stored, and shown to the
 * person before they confirm. `verifyRoot` runs the same checks on a notebook in use (a folder can
 * be swapped for a link, or appear where none was, after it was added).
 */

export interface RootRules {
  /** Folders a notebook may be in (already absolute). */
  allowed: string[];
  /** The app's state folder (history, notebooks.json). */
  stateDir: string | null;
  /** Where new notebooks' folders are made (already checked with `notebooksDirProblem`), or null. */
  notebooksDir: string | null;
  /** Folders a notebook must not be inside or hold: the settings folder, the app itself, history repositories. */
  protectedDirs: string[];
  /** The folders of the other notebooks. */
  notebooks: { name: string; root: string }[];
  /** The user's home folder (tests set it). */
  home?: string;
}

const MAX_PATH = 1024;
const foldsCase = process.platform === 'win32' || process.platform === 'darwin';
const fold = (p: string): string => (foldsCase ? p.normalize('NFC').toLowerCase() : p);
const same = (a: string, b: string): boolean => fold(resolve(a)) === fold(resolve(b));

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

/**
 * On a Mac, the folders iCloud Drive and the cloud apps sync are in ~/Library: iCloud Drive in
 * `Mobile Documents/com~apple~CloudDocs`, and Dropbox, OneDrive, Google Drive and Box each in a
 * folder of `CloudStorage` (Google Drive's with `My Drive` in it). A folder inside one of them is
 * 'inside': the Library rule does not apply to it. The synced folder itself is 'whole'.
 */
function macCloudFolder(path: string, home: string): 'inside' | 'whole' | null {
  const places: [string, number][] = [
    [join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs'), 0],
    [join(home, 'Library', 'CloudStorage'), 1],
  ];
  for (const [place, depth] of places) {
    if (!within(place, path)) continue;
    const names = relative(fold(resolve(place)), fold(resolve(path))).split(sep).filter(Boolean);
    if (names.length <= depth) return 'whole';
    if (depth === 1 && names.length === 2 && /^(my drive|shared drives|other computers)$/i.test(names[1]!)) return 'whole';
    return 'inside';
  }
  return null;
}

/**
 * Why a folder can't hold notes, by its name alone: a system folder, the top of a drive, a home
 * folder (or every user's), a whole Documents or OneDrive, a dot-folder, programs' own files.
 * `waivedBelow`: the folder for new notebooks: dot-folders and AppData above it don't count.
 */
function systemProblem(path: string, home: string, platform: NodeJS.Platform, { listed = false, waivedBelow = null as string | null } = {}): string | null {
  const { root } = parse(path);
  if (same(path, root)) return 'the top of a drive cannot be a notebook';
  // `.ssh`, `.config`, `.git`: tools' and programs' own folders, often with keys in them.
  const named = waivedBelow ? relative(waivedBelow, path) : relative(root, path);
  if (named.split(sep).some((name) => name.startsWith('.'))) return 'folders whose names start with a dot belong to programs, not notes';
  if (same(path, home)) return 'your whole home folder cannot be a notebook (the app keeps its own files in it). Choose a folder inside it';
  // Documents, Downloads, a whole OneDrive: far more than notes. A folder inside one is fine.
  if (!listed && same(dirname(path), home) && BROAD.test(basename(path))) return `that holds far more than notes. Make or choose a folder inside it, such as ${join(path, 'Notes')}`;
  if (platform === 'win32') {
    const env = process.env;
    const inside = [env.SystemRoot ?? join(root, 'Windows'), env.ProgramFiles ?? join(root, 'Program Files'), env['ProgramFiles(x86)'] ?? join(root, 'Program Files (x86)'), env.ProgramData ?? join(root, 'ProgramData'), join(root, '$Recycle.Bin'), join(root, 'System Volume Information')];
    if (inside.some((d) => within(d, path))) return 'that is a Windows system folder';
    if (same(path, join(root, 'Users'))) return 'that folder holds every user’s files';
    if (!waivedBelow && within(join(home, 'AppData'), path)) return 'that is a folder for programs’ own files (AppData)';
  } else {
    const inside = ['/bin', '/boot', '/dev', '/etc', '/lib', '/lib32', '/lib64', '/proc', '/run', '/sbin', '/sys', '/usr', '/var', '/snap', '/System', '/Library', '/Applications', '/private', '/cores', '/Volumes/Macintosh HD'];
    if (inside.some((d) => within(d, path))) return 'that is a system folder';
    const cloud = platform === 'darwin' ? macCloudFolder(path, home) : null;
    if (cloud === 'whole' && !listed) return `that is a whole synced folder, with far more than notes. Make or choose a folder inside it, such as ${join(path, 'Notes')}`;
    if (!cloud && !waivedBelow && within(join(home, 'Library'), path)) return 'that is a folder for programs’ own files (Library)';
    if (['/home', '/Users', '/root', '/opt', '/srv', '/mnt', '/media', '/tmp', '/Volumes'].some((d) => same(path, d))) return 'that folder is too broad to be a notebook';
  }
  return null;
}

/**
 * Why `notebooksDir` (where new notebooks' folders are made) can't be used, or null. `isDefault`:
 * it is `<state>/notebooks`, the app's own, which may be below AppData or `~/.local`.
 */
export function notebooksDirProblem(dir: string, rules: Pick<RootRules, 'stateDir' | 'protectedDirs' | 'home'>, isDefault: boolean, platform: NodeJS.Platform = process.platform): string | null {
  const home = resolve(rules.home ?? homedir());
  if (!isDefault) {
    const system = systemProblem(dir, home, platform);
    if (system) return system;
    if (rules.stateDir && overlaps(dir, rules.stateDir)) return 'it must not be inside, or hold, the app’s state folder';
    if (rules.protectedDirs.some((p) => overlaps(dir, p))) return 'it must not be inside, or hold, the app’s settings or program';
    return null;
  }
  const { root } = parse(dir);
  if (same(dir, root) || within(dir, home)) return 'it must be a folder of its own, not a drive or a home folder';
  return null;
}

/**
 * Every rule that needs only the path (step 2). `path` is absolute; `real` says whether the other
 * folders should be compared by their real locations (once the path is known to be real itself).
 */
function nameProblem(path: string, rules: RootRules, platform: NodeJS.Platform, realOthers: boolean): string | null {
  const at = (p: string): string => (realOthers ? real(p) : resolve(p));
  const newOnes = rules.notebooksDir ? at(rules.notebooksDir) : null;
  // Inside the folder for new notebooks (one removed from the list and added back, say).
  const inNewOnes = newOnes !== null && within(newOnes, path) && !same(newOnes, path);
  if (!inNewOnes && !rules.allowed.some((a) => within(at(a), path))) {
    return `Notebooks can only be added from ${rules.allowed.join(' or ')}. To allow another folder, add it to "notebookRoots" in config.json.`;
  }
  const listed = rules.allowed.some((a) => same(at(a), path));
  const system = systemProblem(path, resolve(rules.home ?? homedir()), platform, { listed, waivedBelow: inNewOnes ? newOnes : null });
  if (system) return `${path}: ${system}.`;
  const state = rules.stateDir ? at(rules.stateDir) : null;
  if (state && within(path, state)) return `${path} holds the app's own files (its state folder). Choose a folder inside it that does not.`;
  if (state && within(state, path) && !inNewOnes) return `${path} is inside the app's own state folder.`;
  for (const dir of rules.protectedDirs) {
    if (overlaps(path, at(dir)) && !(inNewOnes && within(dir, newOnes!))) {
      return `${path} is inside, or holds, the app's own files (settings, the program or version history).`;
    }
  }
  return null;
}

function otherNotebook(path: string, rules: RootRules, realOthers: boolean): never | void {
  for (const nb of rules.notebooks) {
    if (overlaps(path, realOthers ? real(nb.root) : nb.root)) {
      throw new NotebookError('EXISTS', `${path} is inside, or holds, the notebook "${nb.name}" (${nb.root}). Notebooks cannot be inside one another.`);
    }
  }
}

/** The rules that need only the path, for a notebook folder that isn't there yet. Throws why not. */
export function checkRootByName(path: string, rules: RootRules, platform: NodeJS.Platform = process.platform): void {
  const problem = nameProblem(resolve(path), rules, platform, false);
  if (problem) refuse(problem);
  otherNotebook(resolve(path), rules, false);
}

/**
 * Check a folder someone wants to add as a notebook. Returns its real full path; throws a
 * NotebookError ('BAD_PATH' or 'EXISTS') that says why not.
 */
export function checkNotebookRoot(raw: unknown, rules: RootRules, platform: NodeJS.Platform = process.platform, { writable = true } = {}): string {
  const path = parseRootInput(raw, platform);
  // Before the disk is touched: nothing outside the allowed folders is looked at. (The plain
  // relative-path check is the same rule again, in a form static analysis recognises.)
  const bases = [...rules.allowed, ...(rules.notebooksDir ? [rules.notebooksDir] : [])];
  const base = bases.find((a) => within(a, path));
  const rel = base === undefined ? '..' : relative(base, path);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    return refuse(`Notebooks can only be added from ${rules.allowed.join(' or ')}. To allow another folder, add it to "notebookRoots" in config.json.`);
  }
  const byName = nameProblem(path, rules, platform, false);
  if (byName) refuse(byName);
  otherNotebook(path, rules, false);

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
  const onDisk = nameProblem(actual, rules, platform, true);
  if (onDisk) refuse(onDisk);
  otherNotebook(actual, rules, true);

  if (!writable) return actual;
  try {
    accessSync(actual, constants.R_OK | constants.W_OK);
  } catch {
    refuse(`The app cannot write to ${actual}. On a Linux server, the service may only write to the folders listed in its ReadWritePaths (see the server guide).`);
  }
  return actual;
}

/**
 * A notebook in use, checked again: null when its folder is still the one that was added, or why
 * not ('missing' when it simply isn't there). A folder swapped for a link or junction, one that
 * appeared where it may not be, or one outside a narrowed `notebookRoots`, fails.
 */
export function verifyRoot(root: string, rules: RootRules, platform: NodeJS.Platform = process.platform): string | null {
  try {
    lstatSync(root);
  } catch {
    try {
      checkRootByName(root, rules, platform);
      return 'missing';
    } catch (err) {
      return (err as Error).message;
    }
  }
  try {
    const actual = checkNotebookRoot(root, rules, platform, { writable: false });
    return same(actual, root) ? null : `its folder is now at ${actual}`;
  } catch (err) {
    return (err as Error).message;
  }
}

/**
 * The quick check made on every request, uncached: the folder is there, is not a link or junction,
 * and is still its own real location. (`verifyRoot` checks the rest, at most once a second.)
 */
export function stillRealFolder(root: string): boolean {
  try {
    if (!lstatSync(root).isDirectory()) return false;
    return same(realpathSync.native(root), root);
  } catch {
    return false;
  }
}

/** Whether two notebook folders overlap (one is, or holds, the other). */
export function rootsOverlap(a: string, b: string): boolean {
  return overlaps(real(a), real(b));
}

/** A notebook's folder for showing in the list: `~/Notes/Acme Co` under the home folder, else its own name. */
export function displayPath(root: string, home: string = homedir()): string {
  if (within(home, root) && !same(home, root)) return `~${sep}${relative(resolve(home), resolve(root))}`;
  return basename(root) || root;
}
