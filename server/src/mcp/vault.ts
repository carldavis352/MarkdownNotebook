import type { AiRules } from '../notebooks/layout.js';
import { MIGRATION_META_FILE } from '../notes/migration-meta.js';
import { isPrivate } from '../notes/private.js';

/**
 * What the MCP server's tools work on: one notebook, reached either through the Google Drive API
 * (`vault-drive.ts`) or in the notebook folder on this computer (`vault-local.ts`). Both follow
 * the rules here, so an AI app sees the same notebook, with the same parts kept from it, whichever
 * way it is reached.
 *
 *   - Paths are notebook-relative, with forward slashes: `Garden Journal/Spring planting.md`. `''`
 *     is the top of the notebook. A path that climbs out (`..`), is absolute, or uses backslashes
 *     is refused before anything is looked up.
 *   - The private area (`private/`, any letter case, see notes/private.ts) is never listed, read,
 *     searched or written, and neither is any folder named in `MCP_HIDDEN` (default: `private`),
 *     wherever it is in the notebook, nor anything whose name starts with a dot (`.layout`,
 *     `.notebook`, `.git`: app and tool state, which may name private notes).
 *   - Writing can be limited to some folders (`MCP_WRITE_PATHS`): everything else still reads.
 *   - The notebook's own AI access rules (its `ai` setting, see notebooks/layout.ts) limit both:
 *     only folders in its `read` or `write` lists are listed, read or searched, only those in
 *     `write` are changed, and notes at the top of the notebook can be read but not changed.
 *     `MCP_READ_PATHS` limits reading the same way, for a notebook with no such setting here.
 *     Folders are matched by whole names (`AIOS` is not `AIOS-old`), in any letter case where the
 *     disk ignores it, and never by look-alike letters.
 *   - Only text is read or written, and only up to the sizes below.
 */

export interface VaultEntry {
  /** Notebook-relative path, forward slashes. */
  path: string;
  isFolder: boolean;
  /** Whether this server may change it: the notebook's own rules and this server's together. */
  writable: boolean;
  /** Bytes, when known. */
  size: number | null;
}

export interface WriteResult {
  path: string;
  created: boolean;
}

/** One notebook, as the tools see it. */
export interface Vault {
  list(path: string): Promise<VaultEntry[]>;
  read(path: string): Promise<{ path: string; text: string; writable: boolean }>;
  search(query: string, limit: number): Promise<VaultEntry[]>;
  append(path: string, text: string): Promise<WriteResult>;
  create(path: string, text: string): Promise<WriteResult>;
  write(path: string, text: string): Promise<WriteResult>;
}

/** A refusal whose message says what to do. Never holds a token or a full path on this computer. */
export class VaultPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VaultPathError';
  }
}

/** Longest path accepted. */
export const MAX_PATH = 1024;
/** The most text one write may send (a note, not a book). */
export const MAX_WRITE_BYTES = 2 * 1024 * 1024;
/** The largest file read back. */
export const MAX_READ_BYTES = 5 * 1024 * 1024;
/** Longest search. */
export const MAX_QUERY = 500;
/** The most entries one listing returns. */
export const MAX_LIST = 2000;

/** Text an AI can usefully be handed. Anything else is refused by name. */
const TEXT_EXTENSIONS = new Set(['.md', '.txt', '.json', '.csv', '.yml', '.yaml', '.html', '.xml']);

export function isTextPath(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 && TEXT_EXTENSIONS.has(name.slice(dot).toLowerCase());
}

/** A name as a rule should compare it: any case, without the trailing dots and spaces Windows drops. */
function ruleName(name: string): string {
  let end = name.length;
  while (end > 0 && (name[end - 1] === '.' || name[end - 1] === ' ')) end--;
  return name.slice(0, end).normalize('NFC').toLowerCase();
}

/** Whether a path's text may be written: the size limit. */
export function checkWriteSize(text: string): void {
  if (Buffer.byteLength(text, 'utf8') > MAX_WRITE_BYTES) {
    throw new VaultPathError(`That is more than ${MAX_WRITE_BYTES / 1024 / 1024} MB of text. Write a smaller note, or split it.`);
  }
}

/**
 * Split a notebook-relative path into its names, refusing anything that leaves the notebook.
 * Absolute paths and backslashes are refused rather than reinterpreted: they usually mean a path
 * on this computer was passed by mistake, and guessing would act on the wrong file.
 */
export function splitVaultPath(path: string): string[] {
  if (typeof path !== 'string') throw new VaultPathError('A path must be text.');
  if (path.length > MAX_PATH) throw new VaultPathError('That path is too long.');
  let start = 0;
  let end = path.length;
  while (start < end && (path[start] === '/' || path[start] === ' ')) start++;
  while (end > start && (path[end - 1] === '/' || path[end - 1] === ' ')) end--;
  const trimmed = path.slice(start, end);
  if (trimmed === '') return [];
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) throw new VaultPathError(`"${path}" has a control character in it.`);
  if (trimmed.includes('\\')) {
    throw new VaultPathError(`"${path}" looks like a Windows path. Use notebook-relative paths with forward slashes, such as Garden Journal/Spring planting.md`);
  }
  if (/^[A-Za-z]:/.test(trimmed)) throw new VaultPathError(`"${path}" is a full path. Use one relative to the notebook.`);
  const segments = trimmed.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new VaultPathError(`"${path}" tries to leave the notebook. Only paths inside it can be reached.`);
    }
  }
  return segments;
}

/** The rules both kinds of notebook share: what is hidden, and where reading and writing are allowed. */
export class VaultRules {
  private readonly hidden: Set<string>;
  /** The notebook's own AI access rules, when it has them (the host keeps them current). */
  access: AiRules | null = null;

  constructor(
    hidden: Iterable<string>,
    /** Folders writing is limited to. Empty: anywhere the notebook allows. */
    readonly writeRoots: readonly string[] = [],
    /** Folders reading is limited to (with `writeRoots`). Empty: no limit of this server's own. */
    readonly readRoots: readonly string[] = [],
    /**
     * Whether folder names in the notebook's own lists match in any letter case (the disk ignores
     * case). `MCP_WRITE_PATHS` and `MCP_READ_PATHS` always do, as they always have.
     */
    private readonly anyCase = true,
  ) {
    this.hidden = new Set([...hidden].map(ruleName).filter(Boolean));
  }

  /** From `MCP_HIDDEN`, `MCP_WRITE_PATHS` and `MCP_READ_PATHS`. `private` is always hidden. */
  static fromEnv(env: NodeJS.ProcessEnv = process.env, anyCase = true): VaultRules {
    const list = (value: string | undefined): string[] =>
      (value ?? '')
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean);
    const roots = (value: string | undefined) => list(value).map((root) => splitVaultPath(root).join('/')).filter(Boolean);
    return new VaultRules(['private', ...list(env.MCP_HIDDEN)], roots(env.MCP_WRITE_PATHS), roots(env.MCP_READ_PATHS), anyCase);
  }

  /** A name as a list compares it: one Unicode form, and one case if `anyCase`. Look-alike letters stay apart. */
  private static fold(name: string, anyCase: boolean): string {
    const nfc = name.normalize('NFC');
    return anyCase ? nfc.toLowerCase() : nfc;
  }

  /** Whether `path` is one of `folders`, or inside one, by whole names. */
  private static under(path: string, folders: readonly string[], anyCase: boolean): boolean {
    const names = path.split('/').map((n) => VaultRules.fold(n, anyCase));
    return folders.some((folder) => {
      const want = folder.split('/').map((n) => VaultRules.fold(n, anyCase));
      return want.length <= names.length && want.every((n, i) => n === names[i]);
    });
  }

  /** Whether `path` is a folder on the way to one of `folders` (`Atlas` for `Atlas/Garden`). */
  private static onTheWay(path: string, folders: readonly string[], anyCase: boolean): boolean {
    const names = path.split('/').map((n) => VaultRules.fold(n, anyCase));
    return folders.some((folder) => {
      const want = folder.split('/').map((n) => VaultRules.fold(n, anyCase));
      return want.length > names.length && names.every((n, i) => n === want[i]);
    });
  }

  /** Each limit on reading in force: the folders it lets through, and how their names match. */
  private readLimits(): { folders: readonly string[]; anyCase: boolean }[] {
    const limits: { folders: readonly string[]; anyCase: boolean }[] = [];
    if (this.access) limits.push({ folders: [...this.access.read, ...this.access.write], anyCase: this.anyCase });
    if (this.readRoots.length > 0) limits.push({ folders: [...this.readRoots, ...this.writeRoots], anyCase: true });
    return limits;
  }

  /** The folders reading is limited to, for the status; null when reading is not limited. */
  readScope(): string[] | null {
    const limits = this.readLimits();
    if (limits.length === 0) return null;
    return limits[0]!.folders.filter((f, i, all) => all.indexOf(f) === i && limits.every((l) => VaultRules.under(f, l.folders, l.anyCase)));
  }

  /** The folders writing is limited to, for the status; null when writing is not limited. */
  writeScope(): string[] | null {
    if (!this.access) return this.writeRoots.length > 0 ? [...this.writeRoots] : null;
    return this.access.write.filter((f) => this.writeRoots.length === 0 || VaultRules.under(f, this.writeRoots, true));
  }

  /**
   * Whether the rules let a path be read (hidden paths aside: see isHidden). A folder on the way to
   * a readable one can be listed, showing only what leads there; a note at the top of the notebook
   * can be read.
   */
  canRead(path: string, isFolder: boolean): boolean {
    if (path === '') return true;
    const top = !path.includes('/');
    return this.readLimits().every((l) => VaultRules.under(path, l.folders, l.anyCase) || (isFolder ? VaultRules.onTheWay(path, l.folders, l.anyCase) : top));
  }

  /**
   * Whether a path is one this server never shows: the private area at the top of the notebook,
   * or any folder or file named in the hidden list, wherever it is. Any letter case: `Private` and
   * `private` are one folder on Windows and macOS, and a sync client may change which it is.
   */
  isHidden(path: string): boolean {
    if (isPrivate(path)) return true;
    // An older install's titles file names notes, private ones included (see notes/migration-meta.ts).
    if (ruleName(path.replace(/^\/+/, '')) === MIGRATION_META_FILE) return true;
    // Dot-folders and dot-files belong to tools and to the app (`.notebook`, `.layout`, `.git`); some
    // are named after notes, private ones too, so nothing in them is ever shown.
    return path.split('/').some((segment) => segment.trimStart().startsWith('.') || this.hidden.has(ruleName(segment)));
  }

  inWriteScope(path: string): boolean {
    if (this.writeRoots.length > 0 && !VaultRules.under(path, this.writeRoots, true)) return false;
    return !this.access || VaultRules.under(path, this.access.write, this.anyCase);
  }

  /** Refuse a hidden path, before anything is looked up. */
  checkVisible(path: string, given: string = path): void {
    if (this.isHidden(path)) throw new VaultPathError(`"${given}" is not available to this server.`);
  }

  /** Refuse a path the rules don't let be read (a folder, or a file), before anything is looked up. */
  checkReadable(path: string, isFolder: boolean, given: string = path): void {
    this.checkVisible(path, given);
    if (!this.canRead(path, isFolder)) {
      const scope = this.readScope() ?? [];
      throw new VaultPathError(
        `"${given}" is outside the folders AI apps may read in this notebook (${scope.length ? scope.join(', ') : 'none'}, and notes at its top). ` +
          "That is the notebook owner's choice, not a fault: they set it in the notebook's settings, under AI access.",
      );
    }
  }

  /** Everything our own rules require of a write, before anything is looked up. */
  checkWrite(path: string, given: string = path): void {
    this.checkVisible(path, given);
    if (!this.inWriteScope(path)) {
      const scope = this.writeScope() ?? [];
      throw new VaultPathError(
        `"${given}" is outside where this server may write. Writing is limited to: ${scope.length ? scope.join(', ') : 'nowhere'}. ` +
          'Everything else can be read but not changed: that is deliberate, not a fault.',
      );
    }
    if (!isTextPath(path)) throw new VaultPathError(`"${given}" is not a text file. Only text can be written here.`);
  }
}

const NEWLINE = '\n';

/** Old text and new, joined with one line break unless the old already ends with one. */
export function appended(current: string, text: string): string {
  const separator = current.length === 0 || current.endsWith(NEWLINE) ? '' : NEWLINE;
  return current + separator + text;
}
