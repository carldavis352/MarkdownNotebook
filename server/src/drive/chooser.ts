import { FOLDER, SHORTCUT, type DriveClient, type DriveFile } from './client.js';
import { DriveProblem } from './google.js';

/**
 * Choosing a notebook's Drive folder, with full access to the Drive (`drive.scope: "full"`): any
 * folder already there, in My Drive, shared with the person, or in a Computers backup (Google
 * Drive for desktop's), which no list shows: only searching finds one.
 *
 * What the browser sends is checked here against Drive itself: a folder id the account can open,
 * a folder (never a Google Doc or another file; a shortcut counts as the folder it points at), not
 * in the trash, one the app may add files to, not the whole of My Drive, and not another notebook's
 * folder, inside one, or around one.
 */

/** A folder in the chooser: `where` says where it is, so two folders called "Notes" can be told apart. */
export interface FolderEntry {
  id: string;
  name: string;
  where: string;
}

/** A folder the person chose: its id, its name, and where it is (for showing). */
export interface ChosenFolder {
  id: string;
  name: string;
  location: string;
}

/**
 * The folder a notebook syncs with: the app's own, by `name` (made in My Drive when it isn't
 * there), unless a folder was chosen with full access to the Drive.
 */
export interface FolderChoice {
  name: string;
  chosen?: ChosenFolder;
}

/** Drive ids are letters, digits, `-` and `_`. */
export const validFolderId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(id);

/**
 * Folders deeper than this are refused when checking a choice: past it, the app couldn't tell
 * whether one notebook's folder is inside another's. (Drive itself allows about 100 levels.)
 */
const MAX_DEPTH = 200;
const UNREACHABLE = 'Shared with me, or a Computers backup';

export class FolderChooser {
  private rootId: string | null = null;
  private readonly cache = new Map<string, DriveFile | null>();

  constructor(private readonly client: DriveClient) {}

  /** My Drive's own id. */
  private async root(): Promise<string> {
    this.rootId ??= (await this.client.folderInfo('root'))?.id ?? 'root';
    return this.rootId;
  }

  private async info(id: string): Promise<DriveFile | null> {
    if (!this.cache.has(id)) this.cache.set(id, await this.client.folderInfo(id));
    return this.cache.get(id)!;
  }

  /**
   * The folders above one, nearest first, up to the top this account can see. A loop (which Drive
   * shouldn't have) ends the walk; so does MAX_DEPTH, where `strict` refuses instead of guessing.
   */
  private async ancestors(id: string, strict = false): Promise<DriveFile[]> {
    const out: DriveFile[] = [];
    const seen = new Set([id]);
    let parent = (await this.info(id))?.parents?.[0];
    while (parent && !seen.has(parent)) {
      if (out.length >= MAX_DEPTH) {
        if (strict) throw new DriveProblem(`That folder is more than ${MAX_DEPTH} folders deep. Choose one nearer the top of your Drive.`);
        break;
      }
      seen.add(parent);
      const file = await this.info(parent);
      if (!file) break;
      out.push(file);
      parent = file.parents?.[0];
    }
    return out;
  }

  /** Where a folder is, in words: `My Drive / Projects`, or the top of a Computers backup. */
  private async whereIs(id: string): Promise<string> {
    const above = await this.ancestors(id);
    if (!above.length) return UNREACHABLE;
    const root = await this.root();
    return above
      .reverse()
      .map((f) => (f.id === root ? 'My Drive' : f.name))
      .join(' / ');
  }

  private entry(f: DriveFile, where: string): FolderEntry {
    return { id: f.mimeType === SHORTCUT ? f.shortcutDetails!.targetId! : f.id, name: f.name, where };
  }

  /** The folders in a folder; without one, the top of My Drive and what is shared with the person. */
  async list(parent?: unknown): Promise<FolderEntry[]> {
    if (parent !== undefined && parent !== '') {
      if (!validFolderId(parent)) throw new DriveProblem('That is not a Drive folder.');
      const where = await this.whereIs(parent).catch(() => '');
      const name = (await this.info(parent))?.name ?? '';
      const inside = where === UNREACHABLE ? name : `${where} / ${name}`;
      return (await this.client.folders({ parent })).map((f) => this.entry(f, inside));
    }
    const [mine, shared] = await Promise.all([this.client.folders({ parent: 'root' }), this.client.folders({ shared: true })]);
    return [...mine.map((f) => this.entry(f, 'My Drive')), ...shared.map((f) => this.entry(f, 'Shared with me'))];
  }

  /** Folders anywhere whose names contain the text, Computers backups included. */
  async search(text: unknown): Promise<FolderEntry[]> {
    if (typeof text !== 'string' || !text.trim() || text.length > 100) throw new DriveProblem('Type part of a folder’s name, up to 100 characters.');
    const hits = (await this.client.folders({ search: text.trim() })).slice(0, 50);
    return Promise.all(hits.map(async (f) => this.entry(f, await this.whereIs(f.id).catch(() => UNREACHABLE))));
  }

  /** Check a folder the browser chose. `others` are the folders other notebooks sync with. */
  async check(id: unknown, others: string[]): Promise<ChosenFolder> {
    if (!validFolderId(id)) throw new DriveProblem('That is not a Drive folder.');
    let file = await this.info(id);
    if (file?.mimeType === SHORTCUT && validFolderId(file.shortcutDetails?.targetId)) file = await this.info(file.shortcutDetails.targetId);
    if (!file) throw new DriveProblem('That folder isn’t in your Drive, or this account can’t open it.', 404);
    if (file.mimeType !== FOLDER) throw new DriveProblem('That is not a folder. A notebook syncs with a folder, never a Google Doc or another file.');
    if (file.trashed) throw new DriveProblem('That folder is in the Drive trash.');
    if (file.id === (await this.root())) throw new DriveProblem('Choose a folder in My Drive, not the whole of it.');
    if (file.capabilities?.canAddChildren === false) throw new DriveProblem('You can only view that folder, so the app couldn’t add notes to it. Choose one you can edit.');
    const above = (await this.ancestors(file.id, true)).map((f) => f.id);
    for (const other of others) {
      if (other === file.id || above.includes(other) || (await this.ancestors(other, true)).some((f) => f.id === file.id)) {
        throw new DriveProblem('Another notebook syncs with that folder, or with one inside it or around it. Choose another.', 409);
      }
    }
    return { id: file.id, name: file.name, location: await this.whereIs(file.id) };
  }
}
