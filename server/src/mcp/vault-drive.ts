import { escapeQuery, FOLDER, type DriveClient, type DriveFile } from '../drive/client.js';
import { isNotePath } from '../notes/paths.js';
import {
  appended,
  checkWriteSize,
  isTextPath,
  MAX_LIST,
  MAX_QUERY,
  MAX_READ_BYTES,
  splitVaultPath,
  VaultPathError,
  type Vault,
  type VaultEntry,
  type VaultRules,
  type WriteResult,
} from './vault.js';

/**
 * One Google Drive folder, addressed by path, for the MCP server's Drive mode.
 *
 * **Google's permissions are the ceiling.** Every call goes through the Drive API as the signed-in
 * account, so a note shared read-only is read-only because Drive says so, whatever this code does.
 * With the app's default permission (`drive.file`) the account's reach is smaller still: only the
 * folders and files the app (or this server) made.
 *
 * **The chosen folder is the floor.** Every path resolves inside it; one that climbs out is refused
 * before a request is made, and search results are kept only when walking their parents leads back
 * to it.
 *
 * Reading is open within the folder, including files the account cannot change: "may not change
 * this" is not "may not see this". The private area and the hidden folders are the exception: never
 * listed, read, searched or written (vault.ts); and so is whatever the notebook's AI access rules
 * leave out (vault.ts, mcp/access.ts).
 */

const FIELDS = 'id,name,mimeType,size,parents,trashed,modifiedTime,capabilities(canEdit)';

interface DriveItem extends DriveFile {
  modifiedTime?: string;
  capabilities?: { canEdit?: boolean; canAddChildren?: boolean };
}

/** The most parents walked to find where a search hit is. */
const MAX_DEPTH = 32;

export class DriveVault implements Vault {
  /** Path -> Drive id, for the life of the process. */
  private readonly ids = new Map<string, string>();

  constructor(
    private readonly client: DriveClient,
    private readonly rootId: string,
    private readonly rules: VaultRules,
  ) {}

  private toEntry(file: DriveItem, path: string): VaultEntry {
    const isFolder = file.mimeType === FOLDER;
    return {
      path,
      isFolder,
      // Both rules at once. No capabilities said is read as writable: Drive decides on the write.
      writable: !isFolder && file.capabilities?.canEdit !== false && this.rules.inWriteScope(path) && isNotePath(path),
      size: file.size ? Number(file.size) : null,
    };
  }

  /** The child of a folder with this name (exactly), or null. */
  private async child(parentId: string, name: string): Promise<DriveItem | null> {
    const q = `name = '${escapeQuery(name)}' and '${escapeQuery(parentId)}' in parents and trashed = false`;
    return (await this.client.query<DriveItem>(q, FIELDS, 10))[0] ?? null;
  }

  /** The Drive file at a notebook path, or null. */
  async resolve(path: string): Promise<DriveItem | null> {
    const segments = splitVaultPath(path);
    if (segments.length === 0) return this.client.fileWith<DriveItem>(this.rootId, FIELDS);
    this.rules.checkVisible(segments.join('/'), path);
    let parentId = this.rootId;
    let walked = '';
    for (const [depth, segment] of segments.entries()) {
      walked = walked ? `${walked}/${segment}` : segment;
      const last = depth === segments.length - 1;
      const cached = this.ids.get(walked);
      if (cached && !last) {
        parentId = cached;
        continue;
      }
      const found = await this.child(parentId, segment);
      if (!found) return null;
      this.ids.set(walked, found.id);
      if (last) return found;
      if (found.mimeType !== FOLDER) throw new VaultPathError(`"${walked}" is a file, so "${path}" cannot be under it.`);
      parentId = found.id;
    }
    return null;
  }

  async list(path = ''): Promise<VaultEntry[]> {
    const segments = splitVaultPath(path);
    const prefix = segments.join('/');
    let folderId = this.rootId;
    if (segments.length > 0) {
      this.rules.checkReadable(prefix, true, path);
      const found = await this.resolve(path);
      if (!found) throw new VaultPathError(`No folder at "${path}".`);
      if (found.mimeType !== FOLDER) throw new VaultPathError(`"${path}" is a file.`);
      folderId = found.id;
    }
    const children = await this.client.query<DriveItem>(`'${escapeQuery(folderId)}' in parents and trashed = false`, FIELDS, MAX_LIST);
    return children
      .map((f) => this.toEntry(f, prefix ? `${prefix}/${f.name}` : f.name))
      .filter((e) => !this.rules.isHidden(e.path) && this.rules.canRead(e.path, e.isFolder))
      .sort((a, b) => Number(b.isFolder) - Number(a.isFolder) || a.path.localeCompare(b.path));
  }

  async read(path: string): Promise<{ path: string; text: string; writable: boolean }> {
    const joined = splitVaultPath(path).join('/');
    if (!joined) throw new VaultPathError('A file path is required.');
    this.rules.checkReadable(joined, false, path);
    if (!isTextPath(joined)) throw new VaultPathError(`"${path}" is not a text file. Only notes and other text can be read as text.`);
    const file = await this.resolve(joined);
    if (!file) throw new VaultPathError(`No file at "${path}".`);
    if (file.mimeType === FOLDER) throw new VaultPathError(`"${path}" is a folder.`);
    const bytes = await this.client.download(file, MAX_READ_BYTES).catch((err: unknown) => {
      throw (err as { status?: number }).status === 413 ? new VaultPathError(`"${path}" is too large to read here.`) : err;
    });
    return { path: joined, text: bytes.toString('utf8'), writable: this.toEntry(file, joined).writable };
  }

  /** Everything a write must pass, and the file when there is one. Shared by every write. */
  private async guardWrite(path: string, text: string): Promise<{ joined: string; existing: DriveItem | null }> {
    const joined = splitVaultPath(path).join('/');
    if (!joined) throw new VaultPathError('A file path is required.');
    this.rules.checkWrite(joined, path);
    // Notes only, as in local mode: not settings, pages or data files another program reads.
    if (!isNotePath(joined)) throw new VaultPathError(`"${path}" is not a note. Only notes (.md files) are written.`);
    checkWriteSize(text);
    const existing = await this.resolve(joined);
    if (!existing) return { joined, existing: null };
    if (existing.mimeType === FOLDER) throw new VaultPathError(`"${path}" is a folder.`);
    if (existing.capabilities?.canEdit === false) {
      throw new VaultPathError(`"${path}" is read-only for this account. It can be read but not changed: its owner would have to allow editing.`);
    }
    return { joined, existing };
  }

  /** Replace a file entirely, or create it. Drive has no partial update: this is what a write is. */
  async write(path: string, text: string): Promise<WriteResult> {
    const { joined, existing } = await this.guardWrite(path, text);
    const body = Buffer.from(text, 'utf8');
    if (existing) {
      await this.client.put(body, 'text/markdown', { id: existing.id });
      return { path: joined, created: false };
    }
    const segments = joined.split('/');
    const parentId = await this.folderId(segments.slice(0, -1).join('/'));
    const made = await this.client.put(body, 'text/markdown', { name: segments[segments.length - 1]!, parentId });
    this.ids.set(joined, made.id);
    return { path: joined, created: true };
  }

  /** Add to the end, the caller sending only what is new: nothing it never saw can be lost. */
  async append(path: string, text: string): Promise<WriteResult> {
    const { joined, existing } = await this.guardWrite(path, text);
    if (!existing) return this.write(joined, text);
    const current = (await this.client.download(existing, MAX_READ_BYTES)).toString('utf8');
    const next = appended(current, text);
    checkWriteSize(next);
    await this.client.put(Buffer.from(next, 'utf8'), 'text/markdown', { id: existing.id });
    return { path: joined, created: false };
  }

  /** A new file: refused when something is there, so "make" can't quietly become "replace". */
  async create(path: string, text: string): Promise<WriteResult> {
    const { joined, existing } = await this.guardWrite(path, text);
    if (existing) throw new VaultPathError(`"${joined}" already exists. Use append_note to add to it, or write_note to replace it deliberately.`);
    await this.write(joined, text);
    return { path: joined, created: true };
  }

  /** An existing folder's id. Never made on the way: a typo would file a note where nobody looks. */
  private async folderId(path: string): Promise<string> {
    if (path === '') return this.rootId;
    const folder = await this.resolve(path);
    if (!folder) throw new VaultPathError(`No folder "${path}". Create it first, or check the path: folders are not made automatically.`);
    if (folder.mimeType !== FOLDER) throw new VaultPathError(`"${path}" is a file.`);
    return folder.id;
  }

  /**
   * Notes whose name or text match, in this folder only. Drive searches everything the account
   * can see, so each hit's parents are walked back to the folder; one that never gets there, or
   * passes through a hidden folder, is dropped.
   */
  async search(query: string, limit: number): Promise<VaultEntry[]> {
    const words = query.trim();
    if (!words) throw new VaultPathError('Say what to look for.');
    if (words.length > MAX_QUERY) throw new VaultPathError('That search is too long.');
    const q = escapeQuery(words);
    const hits = await this.client.query<DriveItem>(
      `(name contains '${q}' or fullText contains '${q}') and mimeType != '${FOLDER}' and trashed = false`,
      FIELDS,
      Math.min(limit * 4, 100),
    );
    const names = new Map<string, { name: string; parent?: string } | null>();
    const out: VaultEntry[] = [];
    for (const file of hits) {
      if (out.length >= limit) break;
      const path = await this.pathWithin(file, names);
      if (path === null || this.rules.isHidden(path) || !this.rules.canRead(path, false)) continue;
      out.push(this.toEntry(file, path));
    }
    return out;
  }

  /** A file's path in the folder, or null when it is not in it. */
  private async pathWithin(file: DriveItem, memo: Map<string, { name: string; parent?: string } | null>): Promise<string | null> {
    const names = [file.name];
    let parentId = file.parents?.[0];
    for (let depth = 0; depth < MAX_DEPTH; depth++) {
      if (!parentId) return null;
      if (parentId === this.rootId) return names.join('/');
      let parent = memo.get(parentId);
      if (parent === undefined) {
        const found = await this.client.fileWith(parentId, 'id,name,parents');
        parent = found ? { name: found.name, parent: found.parents?.[0] } : null;
        memo.set(parentId, parent);
      }
      if (!parent) return null;
      names.unshift(parent.name);
      parentId = parent.parent;
    }
    return null;
  }
}
