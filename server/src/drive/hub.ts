import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { writeFileAtomic } from '../notes/atomicWrite.js';
import { nameProblem } from '../notes/paths.js';
import { DEFAULT_ID, folderNameFor, NOTEBOOK_STATE_DIR } from '../notebooks/registry.js';
import type { Notebook } from '../notebooks/runtime.js';
import type { ClientOptions } from './client.js';
import type { DriveConnection } from './connection.js';
import { defaultLog, type Log } from './google.js';
import { validFolderId, type FolderChoice } from './chooser.js';
import { DriveSync } from './runner.js';
import { driveRouter } from '../routes/drive.js';

/**
 * Google Drive sync for every notebook. The connection (the sign-in and its token) is one for the
 * app; each notebook syncs with its own folder in Drive, and keeps its own records, local trash,
 * held deletes and conflicts in `<state>/notebook-state/<id>/drive/`:
 *
 *   folder.json   the name of its Drive folder, fixed when it first syncs (renaming the notebook
 *                 doesn't move it to another folder)
 *   sync.json     what the last sync agreed on (see syncState.ts)
 *   trash/        notes the sync removed here, for 30 days (see trash.ts)
 *
 * config.json's notebook syncs with `drive.folderName` ("Markdown Notebook"); each other one with
 * "Markdown Notebook - <its name>".
 */

export interface HubOptions {
  /** The app's state folder; null: the folder of the token (tests, and an app without one). */
  stateDir: string | null;
  log?: Log;
  client?: ClientOptions;
  nudgeMs?: number;
  now?: () => Date;
}

const FOLDER_FILE = 'folder.json';

export class DriveHub {
  private readonly syncs = new Map<string, DriveSync>();
  private readonly watchers = new Map<string, () => boolean>();
  private readonly log: Log;

  constructor(
    readonly connection: DriveConnection,
    private readonly opts: HubOptions,
  ) {
    this.log = opts.log ?? defaultLog;
    connection.onChange = async (connected) => {
      const all = [...this.syncs.values()];
      if (connected) for (const sync of all) sync.start();
      else await Promise.all(all.map((sync) => sync.halt()));
    };
  }

  private get base(): string {
    return this.opts.stateDir ?? dirname(this.connection.config.tokenPath);
  }

  /** A notebook's own folder for Drive's records. */
  dirFor(id: string): string {
    return join(this.base, NOTEBOOK_STATE_DIR, id, 'drive');
  }

  /** Whether a notebook has synced with Drive before (so it is started with the app). */
  hasSynced(id: string): boolean {
    return existsSync(join(this.dirFor(id), 'sync.json'));
  }

  /** The notebook's sync, while it runs. */
  get(id: string): DriveSync | null {
    return this.syncs.get(id) ?? null;
  }

  /** The folder watcher of a notebook is running when this says so (see DriveSync.watching). */
  watching(id: string, isWatching: () => boolean): void {
    this.watchers.set(id, isWatching);
    this.syncs.get(id)?.watching(isWatching);
  }

  /** These paths of a notebook changed outside the app. */
  hint(id: string, paths: readonly string[] | null): void {
    this.syncs.get(id)?.hint(paths);
  }

  /** Sync a notebook with Drive while it runs (NotebookServices.attach). */
  attach(nb: Notebook): DriveSync | null {
    // `/drive…` in the notebook's API: its own sync, and the app's one connection.
    nb.addRoutes(driveRouter(this.connection, () => this.get(nb.id)));
    if (!this.connection.config.enabled || !nb.config.notesRoot || this.syncs.has(nb.id)) return null;
    const dir = this.dirFor(nb.id);
    if (nb.id === DEFAULT_ID) this.migrate(dir);
    const sync = new DriveSync(nb.config, this.connection, {
      dir,
      choice: this.choiceOf(nb),
      saveChoice: (choice) => this.saveChoice(nb.id, choice),
      // Another notebook's folder is never this one's.
      taken: (folderId) => [...this.syncs].some(([id, other]) => id !== nb.id && other.folderId() === folderId),
      others: () => this.otherFolders(nb.id),
      log: nb.isDefault ? this.log : (m) => this.log(`notebook "${nb.id}": ${m}`),
      onLocalChange: (paths) => nb.changedOutside(paths),
      ...(this.opts.client ? { client: this.opts.client } : {}),
      ...(this.opts.nudgeMs !== undefined ? { nudgeMs: this.opts.nudgeMs } : {}),
      ...(this.opts.now ? { now: this.opts.now } : {}),
    });
    const watching = this.watchers.get(nb.id);
    if (watching) sync.watching(watching);
    this.syncs.set(nb.id, sync);
    // What the app changes in the notebook, the sync looks at soon after.
    const off = nb.onAppWrite((paths) => sync.hint(paths));
    nb.addService({
      close: async () => {
        off();
        if (this.syncs.get(nb.id) === sync) this.syncs.delete(nb.id);
        await sync.halt();
      },
    });
    sync.start();
    return sync;
  }

  /** Stop every sync (the app is stopping). */
  stopAll(): void {
    for (const sync of this.syncs.values()) sync.stop();
  }

  /**
   * The Drive folder a notebook syncs with: the name it was given when it first synced (or a new
   * one, never another notebook's), and the folder chosen for it with full access, if any.
   */
  private choiceOf(nb: Notebook): FolderChoice {
    const file = join(this.dirFor(nb.id), FOLDER_FILE);
    const kept = readChoice(file);
    if (nb.isDefault) return { ...kept, name: this.connection.config.folderName };
    if (kept?.name) return kept as FolderChoice;
    const used = new Set([this.connection.config.folderName.toLowerCase(), ...this.choices(nb.id).map((c) => c.name?.toLowerCase())]);
    const base = `${this.connection.config.folderName} - ${folderNameFor(nb.name)}`.slice(0, 120).trim();
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} ${n}`;
    const choice: FolderChoice = { ...kept, name };
    this.saveChoice(nb.id, choice);
    return choice;
  }

  private saveChoice(id: string, choice: FolderChoice): void {
    const file = join(this.dirFor(id), FOLDER_FILE);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileAtomic(file, `${JSON.stringify(choice)}\n`, { mode: 0o600 });
  }

  /** What the other notebooks' folder.json files say. */
  private choices(except: string): Partial<FolderChoice>[] {
    let ids: string[];
    try {
      ids = readdirSync(join(this.base, NOTEBOOK_STATE_DIR));
    } catch {
      return [];
    }
    return ids.filter((id) => id !== except).flatMap((id) => readChoice(join(this.dirFor(id), FOLDER_FILE)) ?? []);
  }

  /** The Drive folders the other notebooks sync with, or were set to: running or not. */
  private otherFolders(except: string): string[] {
    const ids = new Set<string>();
    for (const [id, sync] of this.syncs) if (id !== except) for (const f of sync.folderIds()) ids.add(f);
    for (const c of this.choices(except)) if (c.chosen) ids.add(c.chosen.id);
    let names: string[] = [];
    try {
      names = readdirSync(join(this.base, NOTEBOOK_STATE_DIR));
    } catch {
      // none yet
    }
    for (const id of names) {
      if (id === except || this.syncs.has(id)) continue;
      try {
        const { folderId } = JSON.parse(readFileSync(join(this.dirFor(id), 'sync.json'), 'utf8')) as { folderId?: unknown };
        if (validFolderId(folderId)) ids.add(folderId);
      } catch {
        // never synced
      }
    }
    return [...ids];
  }

  /**
   * config.json's notebook kept its records beside the token before there was a Drive folder per
   * notebook: `drive-sync.json`, and its trash in `notebook-state/default/drive-trash`. They move,
   * once, to where every notebook's are now, so nothing syncs afresh and nothing in the trash is lost.
   */
  private migrate(dir: string): void {
    const old = dirname(this.connection.config.tokenPath);
    const moves: [string, string][] = [
      [join(old, 'drive-sync.json'), join(dir, 'sync.json')],
      [join(old, NOTEBOOK_STATE_DIR, DEFAULT_ID, 'drive-trash'), join(dir, 'trash')],
    ];
    for (const [from, to] of moves) {
      if (!existsSync(from) || existsSync(to)) continue;
      try {
        mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
        try {
          renameSync(from, to);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
          cpSync(from, to, { recursive: true });
          rmSync(from, { recursive: true, force: true });
        }
        this.log(`moved Google Drive's records of the notebook to ${to}`);
      } catch (err) {
        this.log(`could not move Google Drive's records from ${from} to ${to}: ${(err as Error).message}`);
      }
    }
  }
}

/** A notebook's folder.json, checked, or null. */
function readChoice(file: string): Partial<FolderChoice> | null {
  let raw: { name?: unknown; chosen?: { id?: unknown; name?: unknown; location?: unknown } };
  try {
    raw = JSON.parse(readFileSync(file, 'utf8')) as typeof raw;
  } catch {
    return null;
  }
  const out: Partial<FolderChoice> = {};
  if (typeof raw.name === 'string' && raw.name.length <= 200 && nameProblem(raw.name) === null) out.name = raw.name;
  const c = raw.chosen;
  if (c && validFolderId(c.id) && typeof c.name === 'string' && c.name.length <= 500 && typeof c.location === 'string' && c.location.length <= 2000) {
    out.chosen = { id: c.id, name: c.name, location: c.location };
  }
  return out;
}
