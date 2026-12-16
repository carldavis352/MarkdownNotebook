import { existsSync, mkdirSync } from 'node:fs';
import { basename, isAbsolute, join, relative } from 'node:path';
import type { Router } from 'express';
import { listensBeyondThisComputer, notesState, type Config, type NotesState } from '../config.js';
import type { History } from '../history/history.js';
import { SharedHistory } from '../history/shared.js';
import { readHistoryChoice, writeHistoryChoice } from '../history/switch.js';
import { ChangeHub, type ChangeEvent } from '../live/events.js';
import { NotebookError, requireExactRoot } from '../notes/paths.js';
import { notesChanged } from '../notes/search.js';
import { SyncHub } from '../remote/hub.js';
import type { ReplicaSync } from '../remote/replica.js';
import { startReplica } from './replica.js';
import type { SyncRules } from '../remote/manifest.js';
import { notebookApi } from './api.js';
import { applyLayout, checkAiRules, defaultTemplatesFolder, isEmptyNotebook, LAYOUT_DAILY, LAYOUT_TEMPLATES, missingFromLayout, RECOMMENDED_AI, type AiRules } from './layout.js';
import { UsageMeter, type NotebookUsage } from './usage.js';
import {
  checkExcludes,
  DEFAULT_ID,
  FOLDER_SETTINGS,
  folderNameFor,
  folderProblem,
  MAX_NOTEBOOKS,
  nameIssue,
  NOTEBOOK_STATE_DIR,
  readEntries,
  remoteIssue,
  slugify,
  validId,
  writeEntries,
  type FolderSetting,
  type NotebookEntry,
  type RemoteSpec,
} from './registry.js';
import { checkServerUrl } from '../remote/hub-client.js';
import { remoteProblem } from '../remote/remote-guard.js';
import { checkNotebookRoot, checkRootByName, displayPath, notebooksDirProblem, rootsOverlap, stillRealFolder, verifyRoot, type RootRules } from './roots.js';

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
   * it made with `nb.changedOutside`, add routes to its API with `nb.addRoutes`, and register
   * itself with `nb.addService` to be stopped when the notebook is removed or the app stops.
   */
  attach?(nb: Notebook): void;
}

export interface NotebookInfo {
  id: string;
  name: string;
  isDefault: boolean;
  /**
   * Where its folder is, for showing: `~/…` under the home folder, else the folder's own name (null:
   * config.json has none yet). Full paths are only shown while adding one.
   */
  root: string | null;
  notes: NotesState;
  history: boolean;
  /** How much room it takes on this computer, as last measured (null until the first is done). */
  usage: NotebookUsage | null;
  /** A copy of a notebook on another server (peer sync): only then. */
  remote?: RemoteSpec;
}

interface Closable {
  close(): void | Promise<void>;
}

/** A notebook's folder is checked again at most this often (see verifyRoot in roots.ts). */
export const VERIFY_MS = 1_000;
/** And at least this often while it runs, so a swapped folder stops its watcher and history too. */
const VERIFY_EVERY_MS = 2_000;

/** One notebook, live. */
export class Notebook {
  readonly hub: ChangeHub;
  /** How much room it takes (see usage.ts): measured when asked, at most once a minute. */
  readonly usage: UsageMeter;
  private api: Router | null = null;
  private historyRef: History | null = null;
  private started = false;
  private stopping: Promise<void> | null = null;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private checkedAt = Number.NEGATIVE_INFINITY;
  private problem: string | null = null;
  private readonly services: Closable[] = [];
  private readonly extraRoutes: Router[] = [];
  private readonly listeners = new Set<(event: ChangeEvent) => void>();
  private syncHubRef: SyncHub | null = null;
  /** A copy of a notebook on another server: it keeps itself in step with that one (see replica.ts). */
  remote: RemoteSpec | null = null;
  /** That sync, while the notebook runs. */
  replica: ReplicaSync | null = null;
  /** Whether this computer keeps its history, as chosen in the app (see history/switch.ts); null: the settings decide. */
  private historyChoice: boolean | null;
  /** One switch of history at a time. */
  private switching: Promise<void> = Promise.resolve();

  constructor(
    readonly id: string,
    public name: string,
    /** The settings it runs with: config.json's, with its own folder, history and folders. */
    readonly config: Config,
    /** Its own folder for state outside the notes (history, Drive's records); null when there is none. */
    readonly stateDir: string | null,
    private readonly plug: NotebookServices,
    hub?: ChangeHub,
    /** Checks its folder is still the one added: null, or why not (see verifyRoot). None for config.json's. */
    private readonly verify: (() => string | null) | null = null,
    private readonly log: (m: string) => void = () => undefined,
  ) {
    this.hub = hub ?? new ChangeHub();
    this.usage = new UsageMeter({
      root: () => (this.notesState() === 'ready' ? this.config.notesRoot : null),
      history: () => [this.config.historyGitDir ?? (stateDir ? join(stateDir, 'history.git') : null)],
      // What the computers that sync with it keep and this one only lists (peer sync, remote/hub.ts).
      elsewhere: () =>
        (this.syncHubRef?.listings() ?? []).map((l) => ({ device: l.device, files: l.files.length, bytes: l.files.reduce((n, f) => n + f.size, 0) })),
    });
    this.historyChoice = readHistoryChoice(stateDir);
  }

  private sharedRef: SharedHistory | null = null;
  /** History is being turned off here: it is writing its last shared copy. */
  private handingOver = false;

  /** The folder the shared history's mirror is kept in (history/shared.ts), in the state folder. */
  static readonly SHARED_MIRROR = 'history-shared.git';

  /**
   * The history another computer shares through the notebook (`historyShare`), when this one keeps
   * none of its own; null otherwise. Read-only.
   */
  get shared(): SharedHistory | null {
    if (this.historyRef || this.handingOver || !this.config.historyShare || !this.config.notesRoot || !this.stateDir) return null;
    return (this.sharedRef ??= new SharedHistory({
      bundle: this.config.historyShare,
      mirrorDir: join(this.stateDir, Notebook.SHARED_MIRROR),
      workTree: this.config.notesRoot,
      stateDir: this.stateDir,
      log: (m) => this.log(m),
    }));
  }

  /** Whether this computer keeps the notebook's version history: the choice made in the app, else the settings. */
  get historyEnabled(): boolean {
    return this.historyChoice ?? this.config.history;
  }

  /** Whether history can be turned on or off from the app here (the choice needs the state folder). */
  get historySwitchable(): boolean {
    return this.stateDir !== null;
  }

  /**
   * Turn version history on or off on this computer, and remember it (history-enabled.json).
   * Turning it off saves what is pending first and keeps the repository: nothing is deleted.
   */
  setHistoryEnabled(enabled: boolean): Promise<void> {
    const run = async (): Promise<void> => {
      if (!this.stateDir) throw new NotebookError('BAD_REQUEST', 'Version history can only be turned on or off here when the app has its state folder.');
      writeHistoryChoice(this.stateDir, enabled);
      this.historyChoice = enabled;
      if (!enabled && this.historyRef) {
        const history = this.historyRef;
        this.historyRef = null;
        // Not read from the shared copy while this one is still writing its last copy there.
        this.handingOver = true;
        try {
          await history.close();
        } finally {
          this.handingOver = false;
        }
      } else if (enabled && this.started && !this.historyRef) {
        this.historyRef = this.plug.history?.(this) ?? null;
      }
      this.log(`version history${this.isDefault ? '' : ` of notebook "${this.id}"`} turned ${enabled ? 'on' : 'off'} on this computer`);
    };
    const next = this.switching.then(run, run);
    this.switching = next.catch(() => undefined);
    return next;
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

  /**
   * Why its folder can't be used now, or null: checked again at most once a second. A folder that
   * fails (swapped for a link, outside a narrowed notebookRoots, not there) is served as missing,
   * and whatever ran for it stops until it passes again.
   */
  rootProblem(now = Date.now()): string | null {
    if (!this.verify) return null;
    // Uncached, on every call: still a real folder at its own path (no link swapped in since).
    if (!this.problem && !stillRealFolder(this.config.notesRoot!)) this.checkedAt = Number.NEGATIVE_INFINITY;
    if (now - this.checkedAt < VERIFY_MS) return this.problem;
    this.checkedAt = now;
    const before = this.problem;
    this.problem = this.verify();
    if (this.problem !== before && this.problem && this.problem !== 'missing') this.log(`notebook "${this.id}" is not served: ${this.problem}`);
    if (this.problem && this.started) void this.stop();
    return this.problem;
  }

  /** Start its history, watcher and attached services, once (again after a stop). */
  start(): void {
    if (this.started || this.stopping || this.rootProblem()) return;
    this.started = true;
    this.historyRef = this.historyEnabled ? (this.plug.history?.(this) ?? null) : null;
    const watcher = this.plug.watch?.(this, (paths) => this.changedOutside(paths));
    if (watcher) this.services.push(watcher);
    this.plug.attach?.(this);
    if (this.remote && this.stateDir) this.services.push(startReplica(this, this.remote, this.log));
    if (this.verify) {
      this.watchdog = setInterval(() => this.rootProblem(), VERIFY_EVERY_MS);
      this.watchdog.unref?.();
    }
  }

  /** Stop what runs for it (not its change stream): its folder can't be used now. */
  private stop(): Promise<void> {
    this.started = false;
    this.api = null;
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
    this.listeners.clear();
    this.extraRoutes.length = 0;
    const services = this.services.splice(0).reverse();
    const history = this.historyRef;
    this.historyRef = null;
    this.stopping = (async () => {
      for (const service of services) {
        try {
          await service.close();
        } catch (err) {
          console.error('[markdown-notebook] stopping a notebook service failed', err);
        }
      }
      await history?.close();
    })().finally(() => (this.stopping = null));
    return this.stopping;
  }

  /** Its API (see api.ts), started on first use. */
  get router(): Router {
    this.start();
    return (this.api ??= notebookApi(this));
  }

  /**
   * The side of peer sync that other computers' copies talk to (see remote/hub.ts), made the first
   * time a device asks. Null while the notebook has no folder.
   */
  get syncHub(): SyncHub | null {
    if (!this.config.notesRoot) return null;
    return (this.syncHubRef ??= new SyncHub(this.config.notesRoot, this.stateDir ? join(this.stateDir, 'sync') : null, this.syncRules()));
  }

  /**
   * What peer sync leaves out here: config.json's `sync` block, and the notebook's own
   * `syncExclude` (its settings), read each time so a change there applies at once.
   */
  syncRules(): SyncRules {
    const config = this.config;
    return {
      exclude: config.sync.exclude,
      allowPluginFiles: config.sync.allowPluginFiles,
      get patterns() {
        return config.syncExclude;
      },
    };
  }

  /**
   * Tell its open pages, and anything attached, about a change. Peer sync's own writes say
   * `bump: false`: they have already moved the sync hub's counter themselves.
   */
  publish(event: ChangeEvent, { bump = true }: { bump?: boolean } = {}): void {
    if (bump) this.syncHubRef?.bump();
    this.usage.changed();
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

  private readonly writeListeners = new Set<(paths: string[] | null) => void>();

  /**
   * Hear every change made through this notebook's API, as it happens: its paths, or null when it
   * may have changed anything (Google Drive sync uses it). Returns a function to stop.
   */
  onAppWrite(listener: (paths: string[] | null) => void): () => void {
    this.writeListeners.add(listener);
    return () => this.writeListeners.delete(listener);
  }

  /** The API changed something (see api.ts). */
  appWrote(paths: string[] | null, { bump = true }: { bump?: boolean } = {}): void {
    if (bump) this.syncHubRef?.bump();
    for (const listener of this.writeListeners) listener(paths);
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

  /** Routes something attached adds to this notebook's API (Google Drive's), while it runs. */
  addRoutes(router: Router): void {
    this.extraRoutes.push(router);
  }

  /** The routes attached services added (see notebookApi). */
  get routes(): readonly Router[] {
    return this.extraRoutes;
  }

  /** Whether its folder can be used now: config.json's rule, and for the others the checks in roots.ts too. */
  notesState(): NotesState {
    const state = notesState(this.config);
    return state === 'ready' && this.rootProblem() ? 'missing' : state;
  }

  info(home?: string): NotebookInfo {
    const root = this.config.notesRoot ? displayPath(this.config.notesRoot, home) : null;
    return { id: this.id, name: this.name, isDefault: this.isDefault, root, notes: this.notesState(), history: this.historyEnabled, usage: this.usage.latest(), ...(this.remote ? { remote: this.remote } : {}) };
  }

  /** Stop everything it runs; versions not saved yet are saved first. */
  async close(): Promise<void> {
    await (this.started ? this.stop() : this.stopping);
    this.hub.close();
  }
}

/** What the notebook settings dialog shows and changes. */
export interface NotebookSettings {
  history: boolean;
  dailyFolder: string;
  templatesFolder: string;
  attachmentsDir: string;
  syncExclude: string[];
  /** What AI apps may reach (see layout.ts); null: no limits of its own. */
  ai: AiRules | null;
}

/** Without slashes at either end. */
function trimSlashes(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && text[start] === '/') start++;
  while (end > start && text[end - 1] === '/') end--;
  return text.slice(start, end);
}

/** An entry's own settings, over config.json's (AI access is not one of config.json's). */
function overrides(entry: NotebookEntry | undefined): Partial<Omit<NotebookSettings, 'ai'>> {
  const { ai: _ai, ...rest } = settingsOf(entry);
  return rest;
}

type OwnSettings = Partial<Omit<NotebookSettings, 'ai'>> & { ai?: AiRules };

function settingsOf(entry: NotebookEntry | undefined): OwnSettings {
  const out: OwnSettings = {};
  if (!entry) return out;
  if (entry.history !== undefined) out.history = entry.history;
  for (const key of FOLDER_SETTINGS) if (entry[key] !== undefined) out[key] = entry[key];
  if (entry.syncExclude !== undefined) out.syncExclude = entry.syncExclude;
  if (entry.ai !== undefined) out.ai = entry.ai;
  return out;
}

/** The templates folder a notebook uses: its setting, else `AIOS/templates` when it has that and no `Templates`. */
function withTemplatesDefault(config: Config, entry: NotebookEntry | undefined, base: Config): Config {
  const explicit = entry?.templatesFolder !== undefined || (base.older ? base.older.templatesFolderSet : true);
  config.templatesFolder = defaultTemplatesFolder(config.notesRoot, config.templatesFolder, explicit);
  return config;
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
  /** The folder is new or has nothing in it, so the recommended layout can be offered. */
  empty: boolean;
  /** A copy of a notebook on another server, kept in step with it. */
  remote?: RemoteSpec;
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
    // Its own copy of the settings, so what its settings dialog changes is its own.
    this.default = new Notebook(DEFAULT_ID, name, withTemplatesDefault({ ...base, ...overrides(own) }, own, base), opts.stateDir, opts.services ?? {}, opts.defaultHub, null, this.log);
    this.list.push(this.default);
    for (const entry of this.entries) {
      if (entry.id === DEFAULT_ID || !entry.root) continue;
      if (this.list.length >= MAX_NOTEBOOKS) {
        this.log(`more than ${MAX_NOTEBOOKS} notebooks in notebooks.json: "${entry.id}" and later ones are not served`);
        break;
      }
      // The same rules as when it was added, again: notebookRoots may have narrowed since, or the
      // folder been swapped for a link. A folder that is not there now (a drive not plugged in) is
      // kept if its path alone passes, shows as missing, and is checked in full when it appears.
      const problem = verifyRoot(entry.root, this.rules(), process.platform);
      if (problem && problem !== 'missing') {
        this.log(`notebook "${entry.id}" is not served: ${problem}`);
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
    const config: Config = withTemplatesDefault(
      {
        ...this.base,
        notesRoot: entry.root,
        ...overrides(entry),
        historyGitDir: join(stateDir, 'history.git'),
        // One backup file names one notebook: config.json's.
        historyBackupPath: null,
        historyShare: null,
      },
      entry,
      this.base,
    );
    const root = entry.root;
    requireExactRoot(root);
    const nb = new Notebook(entry.id, entry.name, config, stateDir, this.opts.services ?? {}, undefined, () => verifyRoot(root, this.rules(entry.id)), this.log);
    nb.remote = entry.remote ?? null;
    return nb;
  }

  /** What the list shows of a notebook. */
  info(nb: Notebook): NotebookInfo {
    return nb.info(this.opts.home);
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
    const ownName = this.default.name !== (this.base.notesRoot ? basename(this.base.notesRoot) : 'Notes');
    const ownSettings = settingsOf(this.entries.find((e) => e.id === DEFAULT_ID));
    const entries: NotebookEntry[] = ownName || Object.keys(ownSettings).length ? [{ id: DEFAULT_ID, name: this.default.name, ...ownSettings }] : [];
    for (const nb of this.list) {
      if (nb.isDefault) continue;
      const old = this.entries.find((e) => e.id === nb.id);
      entries.push({ ...old, id: nb.id, name: nb.name, root: nb.config.notesRoot!, ...(nb.remote ? { remote: nb.remote } : {}) });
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

  /** The rules a notebook's folder must keep to (see roots.ts); `except` is the notebook being checked. */
  private rules(except?: string): RootRules {
    return {
      allowed: this.base.notebookRoots,
      stateDir: this.opts.stateDir,
      notebooksDir: this.notebooksDir().dir,
      protectedDirs: this.protectedDirs(),
      notebooks: this.list.filter((nb) => nb.id !== except && nb.config.notesRoot).map((nb) => ({ name: nb.name, root: nb.config.notesRoot! })),
      ...(this.opts.home ? { home: this.opts.home } : {}),
    };
  }

  private protectedDirs(): string[] {
    return [...(this.opts.protectedDirs ?? []), ...(this.base.historyGitDir ? [this.base.historyGitDir] : [])];
  }

  /** Where new notebooks' folders go: `notebooksDir`, or `<state>/notebooks`; null (and why) when it can't be used. */
  private notebooksDir(): { dir: string | null; problem: string | null } {
    if (!this.opts.stateDir) return { dir: null, problem: 'Other notebooks need the app’s state folder, which this app does not have.' };
    const dir = this.base.notebooksDir ?? join(this.opts.stateDir, 'notebooks');
    const problem = notebooksDirProblem(dir, { stateDir: this.opts.stateDir, protectedDirs: this.protectedDirs(), ...(this.opts.home ? { home: this.opts.home } : {}) }, this.base.notebooksDir === null);
    return problem ? { dir: null, problem: `"notebooksDir" in config.json (${dir}) can't be used: ${problem}.` } : { dir, problem: null };
  }

  /** Check a request to add a notebook, without changing anything: what would be made, and where. */
  plan(input: { name?: unknown; root?: unknown; remote?: unknown }): NotebookPlan {
    if (!this.enabled) throw new NotebookError('BAD_REQUEST', 'Other notebooks need the app’s state folder, which this app does not have.');
    if (this.list.length >= MAX_NOTEBOOKS) throw new NotebookError('BAD_REQUEST', `There can be at most ${MAX_NOTEBOOKS} notebooks.`);
    const name = this.checkName(input.name);
    let id = slugify(name);
    const taken = (candidate: string) => this.list.some((nb) => nb.id === candidate) || existsSync(join(this.opts.stateDir!, NOTEBOOK_STATE_DIR, candidate));
    for (let n = 2; taken(id); n++) id = `${slugify(name)}-${n}`;

    const chosen = typeof input.root === 'string' && input.root.trim() !== '';
    let remote: RemoteSpec | undefined;
    if (input.remote !== undefined && input.remote !== null) {
      const issue = remoteIssue(input.remote);
      if (issue) throw new NotebookError('BAD_REQUEST', issue);
      // A copy starts in a new, empty folder, filled from the other server.
      if (chosen) throw new NotebookError('BAD_REQUEST', 'A copy of a notebook on another server gets a new folder of its own: leave the folder empty.');
      const r = input.remote as RemoteSpec;
      remote = { url: checkServerUrl(r.url), notebook: r.notebook };
      const unsafe = remoteProblem(remote.url, this.base.sync.allowedRemotes);
      if (unsafe) throw new NotebookError('BAD_REQUEST', `This server won't connect to ${remote.url}: ${unsafe}.`);
    }
    if (chosen) {
      // Reached from other computers, the app hands out only folders the settings name themselves.
      if (listensBeyondThisComputer(this.base) && !this.base.notebookRootsSet) {
        throw new NotebookError(
          'BAD_REQUEST',
          'This app can be reached from other computers, so it adds existing folders only from the folders "notebookRoots" in config.json lists. Set it (see the user guide, Notebooks), or leave the folder empty for a new notebook.',
        );
      }
      const root = checkNotebookRoot(input.root, this.rules());
      return { id, name, root, create: false, empty: isEmptyNotebook(root) };
    }
    if (input.root !== undefined && typeof input.root !== 'string') throw new NotebookError('BAD_REQUEST', 'The folder must be given as text.');

    const { dir, problem } = this.notebooksDir();
    if (!dir) throw new NotebookError('BAD_REQUEST', problem!);
    const folder = folderNameFor(name);
    let root = join(dir, folder);
    for (let n = 2; existsSync(root); n++) root = join(dir, `${folder} ${n}`);
    // folderNameFor() leaves one plain name, so this always holds; said again for static analysis.
    const rel = relative(dir, root);
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new NotebookError('BAD_REQUEST', 'That name cannot be a folder name.');
    const clash = this.list.find((nb) => nb.config.notesRoot && rootsOverlap(nb.config.notesRoot, root));
    if (clash) throw new NotebookError('EXISTS', `New notebooks' folder (${dir}) overlaps the notebook "${clash.name}". Set "notebooksDir" in config.json to somewhere else.`);
    checkRootByName(root, this.rules());
    return { id, name, root, create: true, empty: true, ...(remote ? { remote } : {}) };
  }

  /** Add a notebook: an existing folder (checked by roots.ts), or a new one made for it. */
  add(input: { name?: unknown; root?: unknown; remote?: unknown; layout?: unknown }): Notebook {
    const plan = this.plan(input);
    if (input.layout !== undefined && typeof input.layout !== 'boolean') throw new NotebookError('BAD_REQUEST', '"layout" must be true or false.');
    const layout = input.layout === true;
    if (layout && (plan.remote || !plan.empty)) {
      throw new NotebookError('BAD_REQUEST', 'The recommended layout is offered only for a new, empty notebook. For one with notes, use “Add the recommended folders” in the notebook menu.');
    }
    if (plan.create) mkdirSync(plan.root, { recursive: true });
    // A notebook that starts with the layout uses its folders for daily notes and templates, and its AI rules.
    const own: Partial<NotebookEntry> = layout ? { dailyFolder: LAYOUT_DAILY, templatesFolder: LAYOUT_TEMPLATES, ai: { read: [...RECOMMENDED_AI.read], write: [...RECOMMENDED_AI.write] } } : {};
    if (layout) {
      applyLayout(plan.root);
      this.entries = [...this.entries.filter((e) => e.id !== plan.id), { id: plan.id, name: plan.name, root: plan.root, ...own }];
    }
    const nb = this.build({ id: plan.id, name: plan.name, root: plan.root, ...own, ...(plan.remote ? { remote: plan.remote } : {}) });
    this.list.push(nb);
    try {
      this.save();
    } catch (err) {
      this.list.pop();
      this.entries = this.entries.filter((e) => e.id !== nb.id);
      throw err;
    }
    this.log(`notebook "${nb.id}" added${layout ? ', with the recommended layout' : ''}`);
    // A copy of a notebook on another server starts filling at once, not when first opened.
    if (nb.remote) nb.start();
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

  /** A notebook's own settings, and what it would have without them (config.json's). */
  settings(id: string): { settings: NotebookSettings; defaults: NotebookSettings; editable: boolean } {
    const nb = this.need(id);
    const c = nb.config;
    return {
      settings: {
        history: nb.historyEnabled,
        dailyFolder: c.dailyFolder,
        templatesFolder: c.templatesFolder,
        attachmentsDir: c.attachmentsDir,
        syncExclude: [...c.syncExclude],
        ai: this.aiOf(nb.id),
      },
      defaults: {
        history: this.base.history,
        dailyFolder: this.base.dailyFolder,
        templatesFolder: this.base.templatesFolder,
        attachmentsDir: this.base.attachmentsDir,
        syncExclude: [...this.base.syncExclude],
        ai: null,
      },
      editable: this.enabled,
    };
  }

  /** One settings change at a time, so two dialogs saving at once can't interleave. */
  private settingsQueue: Promise<unknown> = Promise.resolve();

  async updateSettings(id: string, input: Record<string, unknown>): Promise<Notebook> {
    // Every value is checked now, before anything changes; a wrong one changes nothing.
    const { nb, changes } = this.checkSettings(id, input);
    const { history, ...rest } = changes;
    // The history switch is queued the moment the request arrives, in the notebook's own queue
    // that the History panel uses too, so the last request made is the one that holds.
    const switched = history !== undefined ? nb.setHistoryEnabled(history) : Promise.resolve();
    const run = () => this.saveSettings(nb, rest);
    const saved = this.settingsQueue.then(run, run);
    this.settingsQueue = saved.catch(() => undefined);
    await Promise.all([switched, saved]);
    return nb;
  }

  /**
   * Change a notebook's settings (the notebook settings dialog), checked as config.json's are at
   * start: every value given is checked before any is saved. Folders and the not-synced list are
   * saved in notebooks.json. Version history is the one per-computer switch (history-enabled.json,
   * see history/switch.ts): the dialog and the History panel turn the same thing on or off, and
   * turning it off keeps the repository. All are used at
   * once. Turning history off keeps its repository.
   */
  private checkSettings(id: string, input: Record<string, unknown>): { nb: Notebook; changes: Partial<NotebookSettings> } {
    const nb = this.need(id);
    if (!this.enabled) throw new NotebookError('BAD_REQUEST', 'Notebook settings need the app’s state folder, which this app does not have.');
    const changes: Partial<NotebookSettings> = {};
    const known = new Set<string>(['history', 'syncExclude', 'ai', ...FOLDER_SETTINGS]);
    for (const key of Object.keys(input)) if (!known.has(key)) throw new NotebookError('BAD_REQUEST', `There is no setting "${key}".`);
    if (input['history'] !== undefined) {
      if (typeof input['history'] !== 'boolean') throw new NotebookError('BAD_REQUEST', '"history" must be true or false.');
      changes.history = input['history'];
    }
    const labels: Record<FolderSetting, string> = { dailyFolder: 'The folder for daily notes', templatesFolder: 'The templates folder', attachmentsDir: 'The attachments folder' };
    for (const key of FOLDER_SETTINGS) {
      const value = input[key];
      if (value === undefined) continue;
      const trimmed = typeof value === 'string' ? trimSlashes(value.trim()) : value;
      const problem = folderProblem(trimmed);
      if (problem) throw new NotebookError('BAD_REQUEST', `${labels[key]} can't be used. ${problem}`);
      changes[key] = trimmed as string;
    }
    if (input['syncExclude'] !== undefined) {
      const { list, problem } = checkExcludes(input['syncExclude']);
      if (!list) throw new NotebookError('BAD_REQUEST', `Not synced: ${problem}`);
      changes.syncExclude = list;
    }
    if (input['ai'] !== undefined) changes.ai = input['ai'] === null ? null : checkAiRules(input['ai']);
    return { nb, changes };
  }

  /** Save and use the checked folder and not-synced settings (one save at a time). */
  private saveSettings(nb: Notebook, changes: Omit<Partial<NotebookSettings>, 'history'>): void {
    if (!Object.keys(changes).length) return;
    // Saved as the notebook's own only where it differs from config.json's.
    const old = this.entries.find((e) => e.id === nb.id);
    const entry: NotebookEntry = { ...(old ?? { id: nb.id, name: nb.name }) };
    const differs = <K extends Exclude<keyof NotebookSettings, 'ai'>>(key: K): boolean => !nb.isDefault || JSON.stringify(changes[key]) !== JSON.stringify(this.base[key]);
    // Each known setting by name: nothing from the request names a property.
    for (const key of FOLDER_SETTINGS) {
      const value = changes[key];
      if (value === undefined) continue;
      if (differs(key)) entry[key] = value;
      else delete entry[key];
    }
    if (changes.syncExclude !== undefined) {
      if (differs('syncExclude')) entry.syncExclude = changes.syncExclude;
      else delete entry.syncExclude;
    }
    const { ai, ...forConfig } = changes;
    if (ai !== undefined) {
      if (ai) entry.ai = ai;
      else delete entry.ai;
    }
    const before = { ...nb.config };
    Object.assign(nb.config, forConfig);
    this.entries = [...this.entries.filter((e) => e.id !== nb.id), entry];
    try {
      this.save();
    } catch (err) {
      Object.assign(nb.config, before);
      throw err;
    }
    this.log(`settings of notebook "${nb.id}" changed: ${Object.keys(changes).join(', ')}`);
  }

  /** A notebook's AI access rules (see layout.ts), or null when it has none of its own. */
  aiOf(id: string): AiRules | null {
    const ai = this.entries.find((e) => e.id === id)?.ai;
    return ai ? { read: [...ai.read], write: [...ai.write] } : null;
  }

  /** What the recommended layout would add to a notebook, and whether it has nothing in it yet. */
  layout(id: string): { empty: boolean; missing: string[] } {
    const nb = this.need(id);
    const root = this.usableRoot(nb);
    return { empty: isEmptyNotebook(root), missing: missingFromLayout(root) };
  }

  /**
   * Add the recommended folders a notebook lacks (never changing a file that is there). With
   * `settings`, for a notebook that had nothing in it, it also takes the layout's settings: daily
   * notes in Calendar, templates in AIOS/templates, and the AI access rules.
   */
  async applyLayout(id: string, input: Record<string, unknown>): Promise<{ made: string[]; settings: boolean }> {
    const nb = this.need(id);
    for (const key of Object.keys(input)) if (key !== 'settings') throw new NotebookError('BAD_REQUEST', `There is no option "${key}".`);
    if (input['settings'] !== undefined && typeof input['settings'] !== 'boolean') throw new NotebookError('BAD_REQUEST', '"settings" must be true or false.');
    const root = this.usableRoot(nb);
    const settings = input['settings'] === true;
    if (settings && !isEmptyNotebook(root)) {
      throw new NotebookError('BAD_REQUEST', 'This notebook already has files, so its settings are left as they are. Only the missing folders can be added.');
    }
    if (settings && !this.enabled) throw new NotebookError('BAD_REQUEST', 'Notebook settings need the app’s state folder, which this app does not have.');
    const made = applyLayout(root);
    if (settings) {
      await this.updateSettings(id, { dailyFolder: LAYOUT_DAILY, templatesFolder: LAYOUT_TEMPLATES, ai: { read: [...RECOMMENDED_AI.read], write: [...RECOMMENDED_AI.write] } });
    } else {
      const entry = this.entries.find((e) => e.id === id);
      nb.config.templatesFolder = defaultTemplatesFolder(root, nb.config.templatesFolder, entry?.templatesFolder !== undefined || (this.base.older ? this.base.older.templatesFolderSet : true));
    }
    if (made.length) this.log(`notebook "${id}": added the recommended folders (${made.length})`);
    return { made, settings };
  }

  /** The notebook's folder, when it can be used now. */
  private usableRoot(nb: Notebook): string {
    const root = nb.config.notesRoot;
    if (!root || nb.rootProblem() || !existsSync(root)) throw new NotebookError('NO_NOTEBOOK', "This notebook's folder is not available.");
    return root;
  }

  /** Take a notebook off the list. Its folder and every file in it stay where they are, and so does its history. */
  async remove(id: string): Promise<void> {
    const nb = this.need(id);
    if (nb.isDefault) throw new NotebookError('BAD_REQUEST', 'The notebook in config.json cannot be removed from the list. Change "notesRoot" there instead.');
    this.list.splice(this.list.indexOf(nb), 1);
    this.save();
    await nb.close();
    requireExactRoot(nb.config.notesRoot!, false);
    this.log(`notebook "${id}" removed from the list (its files are untouched)`);
  }

  async closeAll(): Promise<void> {
    await Promise.all(this.list.map((nb) => nb.close()));
  }
}
