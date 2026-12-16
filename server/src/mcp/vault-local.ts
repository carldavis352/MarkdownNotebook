import { closeSync, fstatSync, openSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { TEMP_MARK } from '../notes/atomicWrite.js';
import { createNote, readNote, saveNote } from '../notes/notes.js';
import { checkPath, isNotePath, locate, nameProblem, NotebookError } from '../notes/paths.js';
import { isPrivate } from '../notes/private.js';
import { searchNotes } from '../notes/search.js';
import type { AppApi } from './app-api.js';
import {
  appended,
  checkWriteSize,
  isTextPath,
  MAX_LIST,
  MAX_QUERY,
  MAX_READ_BYTES,
  splitVaultPath,
  VaultPathError,
  VaultRules,
  type Vault,
  type VaultEntry,
  type WriteResult,
} from './vault.js';

/**
 * The notebook folder on this computer, for the MCP server's local mode.
 *
 * Every path goes through the app's own path rules (notes/paths.ts): nothing outside the notebook,
 * no dot-folders (`.git`, `.notebook`), no names Windows would treat as something else. The private
 * area and the hidden folders are refused before the disk is touched (see vault.ts).
 *
 * Only notes (`.md`) are written, through the app's own note functions: atomically, never replacing
 * a note that changed since it was read. When the app is running on this notebook, writes go
 * through its API instead (see app-api.ts), so it saves a version and refreshes open pages at once.
 */
export class LocalVault implements Vault {
  constructor(
    readonly root: string,
    private readonly rules: VaultRules,
    /** The running app, when it serves this same notebook. */
    private readonly app: AppApi | null = null,
    /** Folders the app keeps for itself (attachments): listed, but not searched. */
    private readonly appFolders: string[] = [],
  ) {}

  /** A path the tools named, checked: notebook-relative, inside, not hidden, and readable (or, to write, writable). */
  private checked(path: string, kind: 'note' | 'folder' | 'file', purpose: 'read' | 'write' = 'read'): string {
    const joined = splitVaultPath(path).join('/');
    if (joined === '' && kind !== 'folder') throw new VaultPathError('A file path is required.');
    if (purpose === 'write') this.rules.checkWrite(joined, path);
    else this.rules.checkReadable(joined, kind === 'folder', path);
    try {
      checkPath(joined, kind, { allowRoot: true });
    } catch (err) {
      throw asVaultError(err);
    }
    return joined;
  }

  private located(path: string, kind: 'note' | 'folder' | 'file'): string {
    try {
      return locate(this.root, path, kind, { allowRoot: true });
    } catch (err) {
      throw asVaultError(err);
    }
  }

  private toEntry(path: string, isFolder: boolean, size: number | null): VaultEntry {
    const writable = !isFolder && isNotePath(path) && this.rules.inWriteScope(path);
    return { path, isFolder, writable, size };
  }

  async list(path = ''): Promise<VaultEntry[]> {
    const folder = this.checked(path, 'folder');
    const full = this.located(folder, 'folder');
    if (!statSync(full, { throwIfNoEntry: false })?.isDirectory()) throw new VaultPathError(`No folder at "${path}".`);
    const out: VaultEntry[] = [];
    for (const entry of readdirSync(full, { withFileTypes: true })) {
      // Tool folders, hidden files, half-written temporary files, names the app can't use. Links
      // are not followed: one could lead out of the notebook.
      if (entry.name.startsWith('.') || entry.name.includes(TEMP_MARK) || nameProblem(entry.name)) continue;
      const child = folder ? `${folder}/${entry.name}` : entry.name;
      if (this.rules.isHidden(child) || !this.rules.canRead(child, entry.isDirectory())) continue;
      if (entry.isDirectory()) out.push(this.toEntry(child, true, null));
      else if (entry.isFile()) out.push(this.toEntry(child, false, statSync(`${full}/${entry.name}`, { throwIfNoEntry: false })?.size ?? null));
      if (out.length >= MAX_LIST) break;
    }
    return out.sort((a, b) => Number(b.isFolder) - Number(a.isFolder) || a.path.localeCompare(b.path));
  }

  async read(path: string): Promise<{ path: string; text: string; writable: boolean }> {
    const file = this.checked(path, 'file');
    if (!isTextPath(file)) throw new VaultPathError(`"${path}" is not a text file. Only notes and other text can be read as text.`);
    const full = this.located(file, 'file');
    // One open file, checked and read: what is read is what was checked.
    let fd: number;
    try {
      fd = openSync(full, 'r');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') throw new VaultPathError(`No file at "${path}".`);
      if (code === 'EISDIR') throw new VaultPathError(`"${path}" is a folder.`);
      throw asVaultError(err);
    }
    try {
      const stat = fstatSync(fd);
      if (stat.isDirectory()) throw new VaultPathError(`"${path}" is a folder.`);
      if (stat.size > MAX_READ_BYTES) throw new VaultPathError(`"${path}" is too large to read here (over ${MAX_READ_BYTES / 1024 / 1024} MB).`);
      return { path: file, text: readFileSync(fd, 'utf8'), writable: this.toEntry(file, false, null).writable };
    } catch (err) {
      throw asVaultError(err);
    } finally {
      closeSync(fd);
    }
  }

  async search(query: string, limit: number): Promise<VaultEntry[]> {
    if (query.length > MAX_QUERY) throw new VaultPathError('That search is too long.');
    // The private folder is left out before anything in it is read, whatever its letter case.
    let top: string[] = [];
    try {
      top = readdirSync(this.root, { withFileTypes: true })
        .filter((e) => e.isDirectory() && (isPrivate(e.name) || this.rules.isHidden(e.name) || !this.rules.canRead(e.name, true)))
        .map((e) => e.name);
    } catch {
      throw new VaultPathError('The notebook folder is not available.');
    }
    const { hits } = searchNotes(this.root, query, { hidden: [...this.appFolders, ...top], limit: Math.min(limit * 4, 200) });
    return hits
      .filter((h) => !this.rules.isHidden(h.path) && this.rules.canRead(h.path, false))
      .slice(0, limit)
      .map((h) => this.toEntry(h.path, false, null));
  }

  /** Everything a write must pass, and the note's checked path. Only notes are written. */
  private writable(path: string, text: string): string {
    const note = this.checked(path, 'file', 'write');
    if (!isNotePath(note)) throw new VaultPathError(`"${path}" is not a note. In this notebook only notes (.md files) are written.`);
    try {
      checkPath(note, 'note');
    } catch (err) {
      throw asVaultError(err);
    }
    checkWriteSize(text);
    this.located(note, 'note');
    return note;
  }

  async append(path: string, text: string): Promise<WriteResult> {
    const note = this.writable(path, text);
    // Twice at most: a note that changes between reading it and saving it is read again.
    for (let attempt = 0; ; attempt++) {
      const current = await this.current(note);
      if (!current) return this.made(note, text);
      try {
        await this.save(note, appended(current.content, text), current.hash);
        return { path: note, created: false };
      } catch (err) {
        if (attempt > 0 || !(err instanceof NotebookError) || err.code !== 'CONFLICT') throw asVaultError(err);
      }
    }
  }

  async create(path: string, text: string): Promise<WriteResult> {
    const note = this.writable(path, text);
    try {
      await this.made(note, text);
    } catch (err) {
      if (err instanceof VaultPathError && /already exists/.test(err.message)) {
        throw new VaultPathError(`"${note}" already exists. Use append_note to add to it, or write_note to replace it deliberately.`);
      }
      throw err;
    }
    return { path: note, created: true };
  }

  async write(path: string, text: string): Promise<WriteResult> {
    const note = this.writable(path, text);
    const current = await this.current(note);
    if (!current) return this.made(note, text);
    try {
      await this.save(note, text, current.hash);
    } catch (err) {
      throw asVaultError(err);
    }
    return { path: note, created: false };
  }

  private async current(note: string): Promise<{ content: string; hash: string } | null> {
    try {
      if (this.app && (await this.app.available())) return await this.app.read(note);
      return readNote(this.root, note);
    } catch (err) {
      if (err instanceof NotebookError && err.code === 'NOT_FOUND') return null;
      throw asVaultError(err);
    }
  }

  private async save(note: string, content: string, hash: string): Promise<void> {
    if (this.app && (await this.app.available())) return this.app.save(note, content, hash);
    saveNote(this.root, note, content, hash);
  }

  /** A new note. Its folder must already be there: a typo must not make a folder nobody looks in. */
  private async made(note: string, text: string): Promise<WriteResult> {
    try {
      if (this.app && (await this.app.available())) await this.app.create(note, text);
      else createNote(this.root, note, text);
    } catch (err) {
      if (err instanceof NotebookError && err.code === 'NOT_FOUND') {
        throw new VaultPathError(`No folder for "${note}". Create it first, or check the path: folders are not made automatically.`);
      }
      throw asVaultError(err);
    }
    return { path: note, created: true };
  }
}

/** The app's refusals as the tools say them. Anything unexpected is not repeated: it may hold a path. */
export function asVaultError(err: unknown): Error {
  if (err instanceof VaultPathError) return err;
  if (err instanceof NotebookError) return new VaultPathError(err.message);
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOENT') return new VaultPathError('That file or folder is not there.');
  if (code === 'EACCES' || code === 'EPERM') return new VaultPathError('This computer refused access to that file.');
  return new VaultPathError('Something went wrong reading or writing the notebook.');
}
