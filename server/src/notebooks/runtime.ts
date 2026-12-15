import { existsSync, mkdirSync } from 'node:fs';
import { basename, isAbsolute, join, relative } from 'node:path';
import type { Router } from 'express';
import { notesState, type Config, type NotesState } from '../config.js';
import type { History } from '../history/history.js';
import { ChangeHub, type ChangeEvent } from '../live/events.js';
import { NotebookError } from '../notes/paths.js';
import { notesChanged } from '../notes/search.js';
import { notebookApi } from './api.js';
import { DEFAULT_ID, folderNameFor, MAX_NOTEBOOKS, nameIssue, NOTEBOOK_STATE_DIR, readEntries, slugify, validId, writeEntries, type NotebookEntry } from './registry.js';
import { checkNotebookRoot, rootsOverlap, type RootRules } from './roots.js';

/**
 * The notebooks this app serves, each one live: its folder, its settings, its change stream, its
 * version history, its API, and whatever else is attached to it (Google Drive sync, piece 14).
 *
 * A notebook starts the first time it is used (its API is asked something), not when the app
 * starts, so twenty notebooks cost nothing until they are opened. config.json's notebook starts
 * at once, as it always did.
 */

/** What server.ts plugs in for each notebook as it starts. Tests leave out what they don't need. */
export interface NotebookServices {
  /** Its version history, or null for none. */
  history?(nb: Notebook): History | null;
  /** Watch its folder; call `changed` with notebook-relative paths changed outside the app. */
  watch?(nb: Notebook, changed: (paths: string[]) => void): { close(): void } | null;
  /**
   * Anything else that runs per notebook (Google Drive sync): it can read `nb.config.notesRoot`
   * and keep its own files in `nb.stateDir`, hear every change with `nb.onChange`, report changes
   * it made with `nb.changedOutside`, and register itself with `nb.addService` to be stopped when
   * the notebook is removed or the app stops.
   */
  attach?(nb: Notebook): void;
}

export interface NotebookInfo {
  id: string;
  name: string;
  isDefault: boolean;
  /** The folder's full path on the server (null: config.json has none yet). */
  root: string | null;
  notes: NotesState;
  history: boolean;
}

interface Closable {
  close(): void | Promise<void>;
}

/** One notebook, live. */
export class Notebook {
  readonly hub: ChangeHub;
  private api: Router | null = null;
  private historyRef: History | null = null;
  private started = false;
  private readonly services: Closable[] = [];
  private readonly listeners = new Set<(event: ChangeEvent) => void>();

  constructor(
    readonly id: string,
    public name: string,
    /** The settings it runs with: config.json's, with its own folder, history and folders. */
    readonly config: Config,
    /** Its own folder for state outside the notes (history, Drive's records); null when there is none. */
    readonly stateDir: string | null,
    private readonly plug: NotebookServices,
    hub?: ChangeHub,
  ) {
    this.hub = hub ?? new ChangeHub();
  }

  get isDefault(): boolean {
    return this.id === DEFAULT_ID;
  }

  get history(): History | null {
    return this.historyRef;
  }

  get running(): boolean {
    return this.started;
  }

  /** Start its history, watcher and attached services, once. */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.historyRef = this.plug.history?.(this) ?? null;
    const watcher = this.plug.watch?.(this, (paths) => this.changedOutside(paths));
    if (watcher) this.services.push(watcher);
    this.plug.attach?.(this);
  }

  /** Its API (see api.ts), started on first use. */
  get router(): Router {
    this.start();
    return (this.api ??= notebookApi(this));
  }

  /** Tell its open pages, and anything attached, about a change. */
  publish(event: ChangeEvent): void {
    this.hub.publish(event);
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (err) {
        console.error('[markdown-notebook] a change listener failed', err);
      }
    }
  }

  /**
   * Files changed outside the app (another program, a sync engine): searches look again, pages
   * hear, and a version is saved once the changes settle (30 s without another).
   */
  changedOutside(paths: string[]): void {
    notesChanged();
    this.publish({ paths, origin: null });
    this.historyRef?.record();
  }

  /** Hear every change to this notebook, the app's own and others'. Returns a function to stop. */
  onChange(listener: (event: ChangeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Something that runs for this notebook and is stopped with it. */
  addService(service: Closable): void {
    this.services.push(service);
  }

  info(): NotebookInfo {
    return { id: this.id, name: this.name, isDefault: this.isDefault, root: this.config.notesRoot, notes: notesState(this.config), history: this.config.history };
  }

  /** Stop everything it runs; versions not saved yet are saved first. */
  async close(): Promise<void> {
    this.listeners.clear();
    for (const service of this.services.splice(0).reverse()) {
      try {
        await service.close();
      } catch (err) {
        console.error('[markdown-notebook] stopping a notebook service failed', err);
      }
    }
    await this.historyRef?.close();
    this.hub.close();
  }
}

export interface NotebooksOptions {
  /** The app's state folder: notebooks.json and each notebook's history. Null: only config.json's notebook. */
  stateDir: string | null;
  services?: NotebookServices;
  /** Folders a notebook must not hold (the settings folder, the app itself). */
  protectedDirs?: string[];
  /** The change stream of config.json's notebook (tests listen to it). */
  defaultHub?: ChangeHub;
  /** The home folder, for the system-folder rules (tests). */
  home?: string;
  log?: (m: string) => void;
}

/** A request to add a notebook, checked: what would be made, and where. */
export interface NotebookPlan {
  id: string;
  name: string;
  /** The folder's real full path. */
  root: string;
  /** No folder was chosen: this new one will be made for it. */
  create: boolean;
}

export class Notebooks {
  private readonly list: Notebook[] = [];
  private entries: NotebookEntry[];
  readonly default: Notebook;
  private readonly log: (m: string) => void;

  constructor(
    private readonly base: Config,
    private readonly opts: NotebooksOptions,
  ) {
    // One line per message: nothing read from notebooks.json can start a line of its own.
    this.log = opts.log ?? ((m) => console.log(`[markdown-notebook] ${m.replace(/[\r\n]+/g, ' ')}`));
    this.entries = opts.stateDir ? readEntries(opts.stateDir, this.log) : [];
    const own = this.entries.find((e) => e.id === DEFAULT_ID);
    const name = own?.name ?? (base.notesRoot ? basename(base.notesRoot) || 'Notes' : 'Notes');
    this.default = new Notebook(DEFAULT_ID, name, base, opts.stateDir, opts.services ?? {}, opts.defaultHub);
    this.list.push(this.default);
    for (const entry of this.entries) {
      if (entry.id === DEFAULT_ID || !entry.root) continue;
      if (this.list.length >= MAX_NOTEBOOKS) {
        this.log(`more than ${MAX_NOTEBOOKS} notebooks in notebooks.json: "${entry.id}" and later ones are not served`);
        break;
      }
      // The same rules as when it was added, again: notebookRoots may have narrowed since, or the
      // folder been swapped for a link. A folder that is not there now (a drive not plugged in) is
      // kept, and shows as missing.
      try {
        if (existsSync(entry.root)) checkNotebookRoot(entry.root, this.rules(), process.platform, { writable: false });
        else {
          const clash = this.list.find((nb) => nb.config.notesRoot && rootsOverlap(nb.config.notesRoot, entry.root!));
          if (clash) throw new Error(`its folder overlaps the notebook "${clash.id}"`);
        }
      } catch (err) {
        this.log(`notebook "${entry.id}" is not served: ${(err as Error).message}`);
        continue;
      }
      this.list.push(this.build({ ...entry, root: entry.root }));
    }
  }

  get enabled(): boolean {
    return this.opts.stateDir !== null;
  }

  private build(entry: NotebookEntry & { root: string }): Notebook {
    const stateDir = join(this.opts.stateDir!, NOTEBOOK_STATE_DIR, entry.id);
    const config: Config = {
      ...this.base,
      notesRoot: entry.root,
      dailyFolder: entry.dailyFolder ?? this.base.dailyFolder,
      templatesFolder: entry.templatesFolder ?? this.base.templatesFolder,
      attachmentsDir: entry.attachmentsDir ?? this.base.attachmentsDir,
      history: entry.history ?? this.base.history,
      historyGitDir: join(stateDir, 'history.git'),
      // One backup file names one notebook: config.json's.
      historyBackupPath: null,
    };
    return new Notebook(entry.id, entry.name, config, stateDir, this.opts.services ?? {});
  }

  all(): Notebook[] {
    return [...this.list];
  }

  get(id: string): Notebook | undefined {
    return validId(id) ? this.list.find((nb) => nb.id === id) : undefined;
  }

  private need(id: string): Notebook {
    const nb = this.get(id);
    if (!nb) throw new NotebookError('NOT_FOUND', 'There is no such notebook.');
    return nb;
  }

  private save(): void {
    const own = this.default.name !== (this.base.notesRoot ? basename(this.base.notesRoot) : 'Notes');
    const entries: NotebookEntry[] = own ? [{ id: DEFAULT_ID, name: this.default.name }] : [];
    for (const nb of this.list) {
      if (nb.isDefault) continue;
      const old = this.entries.find((e) => e.id === nb.id);
      entries.push({ ...old, id: nb.id, name: nb.name, root: nb.config.notesRoot! });
    }
    writeEntries(this.opts.stateDir!, entries);
    this.entries = entries;
  }

  private checkName(name: unknown, except?: string): string {
    const issue = nameIssue(name);
    if (issue) throw new NotebookError('BAD_REQUEST', issue);
    const trimmed = (name as string).trim();
    const same = this.list.find((nb) => nb.id !== except && nb.name.toLowerCase() === trimmed.toLowerCase());
    if (same) throw new NotebookError('EXISTS', `There is already a notebook called "${same.name}".`);
    return trimmed;
  }

  private rules(): RootRules {
    return {
      allowed: this.base.notebookRoots,
      stateDir: this.opts.stateDir,
      notebooksDir: this.notebooksDir(),
      protectedDirs: [...(this.opts.protectedDirs ?? []), ...(this.base.historyGitDir ? [this.base.historyGitDir] : [])],
      notebooks: this.list.filter((nb) => nb.config.notesRoot).map((nb) => ({ name: nb.name, root: nb.config.notesRoot! })),
      ...(this.opts.home ? { home: this.opts.home } : {}),
    };
  }

  private notebooksDir(): string | null {
    return this.base.notebooksDir ?? (this.opts.stateDir ? join(this.opts.stateDir, 'notebooks') : null);
  }

  /** Check a request to add a notebook, without changing anything: what would be made, and where. */
  plan(input: { name?: unknown; root?: unknown }): NotebookPlan {
    if (!this.enabled) throw new NotebookError('BAD_REQUEST', 'Other notebooks need the app’s state folder, which this app does not have.');
    if (this.list.length >= MAX_NOTEBOOKS) throw new NotebookError('BAD_REQUEST', `There can be at most ${MAX_NOTEBOOKS} notebooks.`);
    const name = this.checkName(input.name);
    let id = slugify(name);
    const taken = (candidate: string) => this.list.some((nb) => nb.id === candidate) || existsSync(join(this.opts.stateDir!, NOTEBOOK_STATE_DIR, candidate));
    for (let n = 2; taken(id); n++) id = `${slugify(name)}-${n}`;

    const chosen = typeof input.root === 'string' && input.root.trim() !== '';
    if (chosen) return { id, name, root: checkNotebookRoot(input.root, this.rules()), create: false };
    if (input.root !== undefined && typeof input.root !== 'string') throw new NotebookError('BAD_REQUEST', 'The folder must be given as text.');

    const dir = this.notebooksDir()!;
    const folder = folderNameFor(name);
    let root = join(dir, folder);
    for (let n = 2; existsSync(root); n++) root = join(dir, `${folder} ${n}`);
    // folderNameFor() leaves one plain name, so this always holds; said again for static analysis.
    const rel = relative(dir, root);
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new NotebookError('BAD_REQUEST', 'That name cannot be a folder name.');
    const clash = this.list.find((nb) => nb.config.notesRoot && rootsOverlap(nb.config.notesRoot, root));
    if (clash) throw new NotebookError('EXISTS', `New notebooks' folder (${dir}) overlaps the notebook "${clash.name}". Set "notebooksDir" in config.json to somewhere else.`);
    return { id, name, root, create: true };
  }

  /** Add a notebook: an existing folder (checked by roots.ts), or a new one made for it. */
  add(input: { name?: unknown; root?: unknown }): Notebook {
    const plan = this.plan(input);
    if (plan.create) mkdirSync(plan.root, { recursive: true });
    const nb = this.build({ id: plan.id, name: plan.name, root: plan.root });
    this.list.push(nb);
    try {
      this.save();
    } catch (err) {
      this.list.pop();
      throw err;
    }
    this.log(`notebook "${nb.id}" added`);
    return nb;
  }

  rename(id: string, name: unknown): Notebook {
    const nb = this.need(id);
    if (!this.enabled) throw new NotebookError('BAD_REQUEST', 'Renaming needs the app’s state folder, which this app does not have.');
    const trimmed = this.checkName(name, id);
    const before = nb.name;
    nb.name = trimmed;
    try {
      this.save();
    } catch (err) {
      nb.name = before;
      throw err;
    }
    return nb;
  }

  /** Take a notebook off the list. Its folder and every file in it stay where they are, and so does its history. */
  async remove(id: string): Promise<void> {
    const nb = this.need(id);
    if (nb.isDefault) throw new NotebookError('BAD_REQUEST', 'The notebook in config.json cannot be removed from the list. Change "notesRoot" there instead.');
    this.list.splice(this.list.indexOf(nb), 1);
    this.save();
    await nb.close();
    this.log(`notebook "${id}" removed from the list (its files are untouched)`);
  }

  async closeAll(): Promise<void> {
    await Promise.all(this.list.map((nb) => nb.close()));
  }
}
