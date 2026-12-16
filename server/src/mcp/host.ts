import { randomInt } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { AccessTokens, authUrl, createPkce, exchangeCode, newState, TokenStore, type Pkce } from '../drive/auth.js';
import { DriveClient, escapeQuery, FOLDER, type DriveFile } from '../drive/client.js';
import { GOOGLE, scopeFor, type FetchLike, type GoogleEndpoints } from '../drive/google.js';
import { codeFromRedirect } from '../drive/redirect.js';
import { loadClient, type OAuthClient } from '../drive/secrets.js';
import { configPath, normalizeConfig, portFromEnv, readRawConfig, stateDir, type Config, type DriveScope } from '../config.js';
import { writeFileAtomic } from '../notes/atomicWrite.js';
import { readEntries } from '../notebooks/registry.js';
import { proofAddress } from '../platform/localKey.js';
import type { AiRules } from '../notebooks/layout.js';
import { accessForDriveFolder, accessForRoot } from './access.js';
import { AppApi } from './app-api.js';
import { LocalVault } from './vault-local.js';
import { DriveVault } from './vault-drive.js';
import { VaultPathError, VaultRules, type Vault } from './vault.js';

/**
 * Everything the MCP server needs, and what to say when it has none of it.
 *
 * Two modes (`MCP_MODE`):
 *
 *   - `local`: the notebook folder on this computer (`MCP_NOTEBOOK`, or config.json's `notesRoot`).
 *     The default whenever a notebook is known.
 *   - `drive`: one Google Drive folder, through the Drive API, with this server's own Google
 *     sign-in (kept apart from the app's) and its own choice of folder. It uses the app's OAuth
 *     client (`drive.secretsPath`) and permission (`drive.scope`).
 *
 * **Setup problems are reported, never fatal.** A server that exits because nobody has signed in
 * leaves its AI app with a failed start and a line in a log nobody reads. This one starts anyway,
 * and every tool answers with what is missing and who can fix it.
 *
 * **Signing in is split between a person and the assistant.** The consent page needs a browser and
 * a person choosing an account. The assistant hands over the link and passes back the address the
 * browser ends on (Google sends it to 127.0.0.1, where nothing listens, so the page fails to load
 * and the code sits in the address bar). It never sees a credential: the refresh token is written
 * by this process to its own file (mode 600) in the app's state folder, and never leaves it.
 *
 * **An older install's variables still work** (see olderPlaces): `MCP_DATA_DIR` (the folder of
 * this server's sign-in and folder choice), `MCP_TOKEN_PATH` (the sign-in file itself) and
 * `MCP_SECRETS_DIR` (the folder of the OAuth client file, when the app's settings name none that
 * exists). With either of the first two, the Google Drive permission is the whole Drive, as that
 * install asked for, unless `MCP_DRIVE_SCOPE` says otherwise.
 */

export const TOKEN_FILE = 'mcp-drive-token.json';
export const FOLDER_FILE = 'mcp-drive-folder.json';

export type Mode = 'local' | 'drive';

export interface HostState {
  mode: Mode;
  ready: boolean;
  /** Why not, in words for whoever must act. */
  reason: string | null;
  /** What is served: the notebook folder's name, or the Drive folder's. */
  served: string | null;
  account: string | null;
  scope: DriveScope;
  writeRoots: readonly string[];
  /** The notebook's own AI access rules (its settings in the app), when it has them. */
  access: AiRules | null;
  /** Folders reading is limited to, and writing; null when not limited. */
  readScope: string[] | null;
  writeScope: string[] | null;
  /** Local mode: whether writes go through the running app. */
  throughApp: boolean;
  awaitingRedirect: boolean;
}

export interface HostOptions {
  env?: NodeJS.ProcessEnv;
  /** Where the app is installed: config.json may be beside it. */
  appDir?: string;
  fetcher?: FetchLike;
  endpoints?: GoogleEndpoints;
}

const ID = /^[\w-]{1,200}$/;
/** How often the notebook's AI access rules are read again, at most (a person may change them in the app). */
const ACCESS_EVERY_MS = 1000;

export class VaultHost {
  readonly mode: Mode;
  private vault: Vault | null = null;
  private reason: string | null = null;
  private account: string | null = null;
  private served: string | null = null;
  private config: Config | null = null;
  private app: AppApi | null = null;
  private pending: { pkce: Pkce; state: string; redirectUri: string } | null = null;
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetcher: FetchLike;
  private readonly endpoints: GoogleEndpoints;
  readonly rules: VaultRules;
  private readonly scope: DriveScope;
  private readonly state_: string;
  private readonly older: OlderPlaces;
  /** Where the served notebook's AI access rules come from: its folder, or its Drive folder's id. */
  private accessFrom: { root: string } | { folderId: string } | null = null;
  private accessAt = 0;

  constructor(options: HostOptions = {}) {
    this.env = options.env ?? process.env;
    this.fetcher = options.fetcher ?? ((url, init) => fetch(url, init));
    this.endpoints = options.endpoints ?? GOOGLE;
    this.state_ = stateDir(this.env);
    let configProblem: string | null = null;
    try {
      const path = configPath(options.appDir ?? process.cwd(), this.env);
      this.config = normalizeConfig(readRawConfig(path), resolve(path, '..'));
    } catch (err) {
      configProblem = `The app's settings can't be read: ${(err as Error).message}`;
    }
    // Never a sign-in file in a notebook folder: a synced folder could carry it anywhere.
    const notebooks = [this.config?.notesRoot, this.env.MCP_NOTEBOOK?.trim(), ...readEntries(this.state_).map((e) => e.root)];
    this.older = olderPlaces(this.env, notebooks.filter((r): r is string => !!r && isAbsolute(r)));
    const wanted = (this.env.MCP_MODE ?? '').trim().toLowerCase();
    const notebookKnown = Boolean(this.env.MCP_NOTEBOOK || this.config?.notesRoot);
    this.mode = wanted === 'drive' || wanted === 'local' ? wanted : notebookKnown ? 'local' : 'drive';
    // The notebook's folder names match in any case where its disk ignores case (Drive's names are matched so too).
    this.rules = VaultRules.fromEnv(this.env, this.mode === 'drive' || process.platform === 'win32' || process.platform === 'darwin');
    const envScope = (this.env.MCP_DRIVE_SCOPE ?? '').trim();
    this.scope = envScope === 'full' || envScope === 'file' ? envScope : this.older.tokenPath ? 'full' : (this.config?.drive.scope ?? 'file');
    if (this.older.used.length > 0) console.error(`[markdown-notebook-mcp] read an older install's ${this.older.used.join(', ')} (they keep working)`);
    if (this.older.tokenPath && envScope !== 'full' && envScope !== 'file') {
      console.error('[markdown-notebook-mcp] Drive mode asks for the whole Drive, as the older install did (MCP_DRIVE_SCOPE=file changes that)');
    }
    if (configProblem && !(this.mode === 'local' && this.env.MCP_NOTEBOOK)) this.reason = configProblem;
    else this.rebuild();
  }

  state(): HostState {
    return {
      mode: this.mode,
      ready: this.vault !== null,
      reason: this.reason,
      served: this.served,
      account: this.account,
      scope: this.scope,
      writeRoots: this.rules.writeRoots,
      access: this.rules.access,
      readScope: this.rules.readScope(),
      writeScope: this.rules.writeScope(),
      throughApp: this.app !== null,
      awaitingRedirect: this.pending !== null,
    };
  }

  /** The notebook, or the reason there isn't one, for the tool to pass on. */
  require(): Vault {
    if (!this.vault) throw new VaultPathError(this.reason ?? 'The notebook is not available.');
    this.refreshAccess();
    return this.vault;
  }

  /** Read the served notebook's AI access rules again, at most once a second, so a change in the app applies at once. */
  refreshAccess(force = false): void {
    const now = Date.now();
    if (!force && now - this.accessAt < ACCESS_EVERY_MS) return;
    this.accessAt = now;
    const from = this.accessFrom;
    try {
      if (!from) this.rules.access = null;
      else if ('root' in from) this.rules.access = accessForRoot(this.state_, this.config?.notesRoot ?? null, from.root);
      else this.rules.access = accessForDriveFolder(this.state_, from.folderId);
    } catch {
      // Rules that can't be read now let AI apps reach nothing, rather than everything.
      this.rules.access = { read: [], write: [] };
    }
  }

  private get tokenStore(): TokenStore {
    return new TokenStore(this.older.tokenPath ?? join(this.state_, TOKEN_FILE));
  }

  private get folderFile(): string {
    return this.older.dataDir ? join(this.older.dataDir, FOLDER_FILE) : join(this.state_, FOLDER_FILE);
  }

  /** Work out the state from what is on disk. Called at start and after anything that changes it. */
  rebuild(): void {
    this.vault = null;
    this.served = null;
    this.app = null;
    this.accessFrom = null;
    if (this.mode === 'local') this.rebuildLocal();
    else this.rebuildDrive();
    this.refreshAccess(true);
  }

  private rebuildLocal(): void {
    const given = this.env.MCP_NOTEBOOK?.trim();
    if (given && !isAbsolute(given)) {
      this.reason = 'MCP_NOTEBOOK must be the full path of the notebook folder.';
      return;
    }
    const root = given ? resolve(given) : this.config?.notesRoot;
    if (!root) {
      this.reason = 'No notebook is set. A person needs to set MCP_NOTEBOOK to the notebook folder in this AI app\'s MCP settings, or choose a notes folder in Markdown Notebook.';
      return;
    }
    if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
      this.reason = `The notebook folder "${basename(root)}" is not there. It may be on a drive that is not connected yet.`;
      return;
    }
    // The app serves config.json's notebook at /api/: write through it when it is that one.
    const config = this.config;
    const sameAsApp = config?.notesRoot && resolve(config.notesRoot) === root;
    // Only an exact loopback address the app listens on: 127.0.0.1 first, else ::1 (not a name like
    // localhost, which could reach another address than the one the app is on).
    const address = ['127.0.0.1', '::1'].find((a) => config?.bind.some((b) => proofAddress(b) === a));
    if (sameAsApp && address && this.env.MCP_APP_API !== 'off') {
      this.app = new AppApi(address, portFromEnv(this.env) ?? config.port, this.state_, this.fetcher);
    }
    this.vault = new LocalVault(root, this.rules, this.app, config && sameAsApp ? [config.attachmentsDir] : []);
    this.accessFrom = { root };
    this.served = basename(root);
    this.reason = null;
  }

  private client(): OAuthClient | null {
    const given = this.config?.drive.secretsPath;
    const path = given && existsSync(given) ? given : this.older.secretsPath && existsSync(this.older.secretsPath) ? this.older.secretsPath : given;
    if (!path) return null;
    try {
      return loadClient(path);
    } catch {
      return null;
    }
  }

  private driveClient(client: OAuthClient, refreshToken: string): DriveClient {
    const store = this.tokenStore;
    const tokens = new AccessTokens(this.fetcher, client, refreshToken, this.endpoints, (rotated) => {
      const token = store.load();
      if (token) store.save({ ...token, refreshToken: rotated });
    });
    return new DriveClient(tokens, { fetcher: this.fetcher, endpoints: this.endpoints });
  }

  /** A Drive client for the signed-in account, or the reason there is none. */
  private signedIn(): DriveClient {
    const client = this.client();
    if (!client) throw new VaultPathError(this.reason ?? 'No Google OAuth client.');
    const token = this.tokenStore.load();
    if (!token) throw new VaultPathError(this.reason ?? 'Not signed in to Google Drive.');
    return this.driveClient(client, token.refreshToken);
  }

  private rebuildDrive(): void {
    const client = this.client();
    if (!client) {
      this.reason =
        'No Google OAuth client on this computer. A person needs to make one (type "Desktop app", with the Drive API turned on) ' +
        "in Google Cloud and save its JSON where Markdown Notebook's settings say (drive.secretsPath; see the Google Drive setup guide). " +
        'That cannot be done from here.';
      return;
    }
    let token;
    try {
      token = this.tokenStore.load();
    } catch (err) {
      this.reason = (err as Error).message;
      return;
    }
    if (!token) {
      this.reason =
        'Not signed in to Google Drive yet. Call drive_login_start to get a link, ask the person you are helping to open it and allow access, ' +
        'then give the address their browser ends on to drive_login_finish. That page fails to load: that is expected.';
      return;
    }
    this.account = token.account;
    if (token.scope !== scopeFor(this.scope)) {
      this.reason = `Signed in with a different Google Drive permission than the settings now ask for (${this.scope === 'full' ? 'the whole Drive' : 'only what the app made'}). Sign in again: drive_login_start.`;
      return;
    }
    const chosen = this.readFolder();
    if (!chosen) {
      this.reason = 'Signed in, but no folder is chosen. Call drive_list_folders to see what this account can reach, then drive_set_folder with the notebook folder.';
      return;
    }
    this.vault = new DriveVault(this.driveClient(client, token.refreshToken), chosen.id, this.rules);
    this.accessFrom = { folderId: chosen.id };
    this.served = chosen.name;
    this.reason = null;
  }

  private readFolder(): { id: string; name: string } | null {
    const fromEnv = this.env.DRIVE_FOLDER_ID?.trim();
    if (fromEnv && ID.test(fromEnv)) return { id: fromEnv, name: '(the folder in DRIVE_FOLDER_ID)' };
    if (!existsSync(this.folderFile)) return null;
    try {
      const o = JSON.parse(readFileSync(this.folderFile, 'utf8')) as { id?: unknown; name?: unknown };
      return typeof o.id === 'string' && ID.test(o.id) ? { id: o.id, name: typeof o.name === 'string' ? o.name : '(unnamed)' } : null;
    } catch {
      return null;
    }
  }

  private needDrive(): void {
    if (this.mode !== 'drive') {
      throw new VaultPathError('This server reads the notebook folder on this computer (local mode). Google Drive tools work only when a person sets MCP_MODE=drive.');
    }
  }

  /** Step one of signing in: the link a person opens. */
  beginLogin(): { url: string; redirectUri: string } {
    this.needDrive();
    const client = this.client();
    if (!client) throw new VaultPathError(this.reason ?? 'No Google OAuth client.');
    const pkce = createPkce();
    const state = newState();
    // A port picked at random: nothing listens there, and nothing else is likely to.
    const redirectUri = `http://127.0.0.1:${randomInt(49_152, 65_535)}/`;
    this.pending = { pkce, state, redirectUri };
    return { url: authUrl(client, redirectUri, pkce, state, this.endpoints, scopeFor(this.scope)), redirectUri };
  }

  /** Step two: the address the browser was left on. PKCE ties it to the sign-in that began it. */
  async finishLogin(pasted: string): Promise<HostState> {
    this.needDrive();
    const pending = this.pending;
    if (!pending) throw new VaultPathError('No sign-in is waiting. Call drive_login_start first.');
    const client = this.client();
    if (!client) throw new VaultPathError(this.reason ?? 'No Google OAuth client.');
    const code = codeFromRedirect(pasted, { redirectUri: pending.redirectUri, state: pending.state });
    const granted = await exchangeCode(this.fetcher, client, code, pending.redirectUri, pending.pkce, this.endpoints, scopeFor(this.scope));
    this.pending = null;
    const drive = this.driveClient(client, granted.token.refreshToken);
    const account = await drive.account().catch(() => null);
    this.tokenStore.save({ ...granted.token, account });
    this.rebuild();
    return this.state();
  }

  /** Folders this account can reach. With a query, searches everywhere it can see. */
  async listFolders(query?: string): Promise<{ id: string; name: string; where: string }[]> {
    this.needDrive();
    const drive = this.signedIn();
    const fields = 'id,name,mimeType,parents,shortcutDetails(targetId,targetMimeType)';
    type Item = DriveFile & { shortcutDetails?: { targetId?: string; targetMimeType?: string } };
    const folderOrShortcut = `(mimeType = '${FOLDER}' or mimeType = 'application/vnd.google-apps.shortcut')`;
    const usable = (f: Item) => f.mimeType === FOLDER || f.shortcutDetails?.targetMimeType === FOLDER;
    const out: { id: string; name: string; where: string }[] = [];
    const text = query?.trim() ?? '';
    if (text) {
      if (text.length > 200) throw new VaultPathError('That search is too long.');
      const hits = await drive.query<Item>(`name contains '${escapeQuery(text)}' and ${folderOrShortcut} and trashed = false`, fields, 50);
      for (const f of hits.filter(usable)) out.push({ id: f.shortcutDetails?.targetId ?? f.id, name: f.name, where: await this.locationOf(drive, f.parents?.[0]) });
    } else {
      const mine = await drive.query<Item>(`'root' in parents and ${folderOrShortcut} and trashed = false`, fields, 200);
      out.push(...mine.filter(usable).map((f) => ({ id: f.shortcutDetails?.targetId ?? f.id, name: f.name, where: 'My Drive' })));
      if (this.scope === 'full') {
        const shared = await drive.query<Item>(`sharedWithMe and ${folderOrShortcut} and trashed = false`, fields, 200);
        out.push(...shared.filter(usable).map((f) => ({ id: f.shortcutDetails?.targetId ?? f.id, name: f.name, where: 'Shared with me' })));
      }
    }
    return out.filter((f) => !this.rules.isHidden(f.name));
  }

  /** Where a folder is, by its parents' names: to tell two folders of one name apart. */
  private async locationOf(drive: DriveClient, parentId: string | undefined): Promise<string> {
    const names: string[] = [];
    for (let depth = 0; parentId && depth < 16; depth++) {
      const parent = await drive.fileWith(parentId, 'id,name,parents').catch(() => null);
      if (!parent) break;
      names.unshift(parent.name);
      parentId = parent.parents?.[0];
    }
    return names.join('/') || 'Shared with me, or a computer backed up to Drive';
  }

  /**
   * Choose the folder served, by id. Only when none is chosen yet (or `MCP_ALLOW_FOLDER_CHANGE=1`):
   * once a person has chosen, an AI app talked into it must not quietly point this server somewhere
   * else for good. A hidden folder, or one inside a hidden folder, is refused.
   */
  async setFolder(id: string): Promise<HostState> {
    this.needDrive();
    if (this.readFolder() && this.env.MCP_ALLOW_FOLDER_CHANGE !== '1') {
      throw new VaultPathError(
        `A notebook folder is already chosen ("${this.served ?? this.readFolder()?.name}"), and this server does not change it on its own. ` +
          `To choose another, a person can delete ${FOLDER_FILE} in Markdown Notebook's state folder (or set MCP_ALLOW_FOLDER_CHANGE=1 in this AI app's MCP settings), then ask again.`,
      );
    }
    if (!ID.test(id)) throw new VaultPathError('That is not a Drive folder id.');
    const drive = this.signedIn();
    const file = await drive.fileWith(id, 'id,name,mimeType,parents');
    if (!file) throw new VaultPathError(`No folder with id "${id}" that this account can see.`);
    if (file.mimeType !== FOLDER) throw new VaultPathError(`"${file.name}" is a file, not a folder.`);
    const chain = [file.name];
    let parentId = file.parents?.[0];
    for (let depth = 0; parentId && depth < 32; depth++) {
      const parent = await drive.fileWith(parentId, 'id,name,parents').catch(() => null);
      if (!parent) break;
      chain.push(parent.name);
      parentId = parent.parents?.[0];
    }
    if (chain.some((name) => this.rules.isHidden(name))) throw new VaultPathError(`"${file.name}" is not available to this server.`);
    mkdirSync(this.state_, { recursive: true, mode: 0o700 });
    writeFileAtomic(this.folderFile, `${JSON.stringify({ id, name: file.name }, null, 2)}\n`, { mode: 0o600 });
    this.rebuild();
    return this.state();
  }

  /** The signed-in account, asked of Google: the cheapest proof the sign-in still works. */
  async whoami(): Promise<string | null> {
    if (this.mode !== 'drive' || !this.vault) return null;
    try {
      this.account = (await this.signedIn().account()) ?? this.account;
    } catch {
      // The status says what is known; a tool call will say what Google refused.
    }
    return this.account;
  }
}

/** Where an older install's variables put this server's files. Each is used only when set to a full path. */
interface OlderPlaces {
  /** `MCP_DATA_DIR`: the folder of the sign-in and the folder choice. */
  dataDir: string | null;
  /** `MCP_TOKEN_PATH`, else the sign-in file in `MCP_DATA_DIR`. */
  tokenPath: string | null;
  /** `MCP_SECRETS_DIR` (else `MCP_DATA_DIR`), with the OAuth client file in it. */
  secretsPath: string | null;
  /** The variables read, by name, for the start-up line. */
  used: string[];
}

export function olderPlaces(env: NodeJS.ProcessEnv, notebooks: readonly string[] = []): OlderPlaces {
  const used: string[] = [];
  const inside = (dir: string, path: string) => {
    const rel = relative(resolve(dir), path);
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  };
  const full = (name: string): string | null => {
    const v = env[name]?.trim();
    if (!v) return null;
    if (!isAbsolute(v)) {
      console.error(`[markdown-notebook-mcp] ${name} is not a full path, so it is not used`);
      return null;
    }
    const path = resolve(v);
    if (notebooks.some((root) => inside(root, path))) {
      console.error(`[markdown-notebook-mcp] ${name} is inside a notebook folder, so it is not used`);
      return null;
    }
    used.push(name);
    return path;
  };
  const dataDir = full('MCP_DATA_DIR');
  const tokenFile = full('MCP_TOKEN_PATH');
  const secretsDir = full('MCP_SECRETS_DIR') ?? dataDir;
  return {
    dataDir,
    tokenPath: tokenFile ?? (dataDir ? join(dataDir, TOKEN_FILE) : null),
    secretsPath: secretsDir ? join(secretsDir, 'secrets.json') : null,
    used,
  };
}
