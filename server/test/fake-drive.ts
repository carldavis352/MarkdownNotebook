import { createHash, randomBytes } from 'node:crypto';
import { FULL_DRIVE_SCOPE } from '../src/drive/google.js';
import { FAKE, FakeGoogle, json } from './fake-google.js';

/**
 * A pretend Google Drive (API v3) in the process, on top of the pretend Google sign-in: files and
 * folders with ids, parents and the trash; listings and changes page by page; multipart and
 * resumable uploads; and trouble on request (429, 5xx, rate-limit 403s, a dropped connection).
 * Like `drive.file`, it shows the app only files the app (this OAuth client) made: other files
 * can be added "by someone else" and are never listed.
 *
 * Helpers named `remote…` act as another computer or a person in Drive's web page would.
 */

const FOLDER = 'application/vnd.google-apps.folder';

interface Item {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  trashed: boolean;
  content: Buffer | null;
  /** Made through this OAuth client, so `drive.file` shows it. */
  mine: boolean;
  /** Shared with the person by someone else (in "Shared with me"). */
  shared?: boolean;
  /** The person may only view it. */
  readOnly?: boolean;
  /** A shortcut: what it points at. */
  target?: string;
}

const SHORTCUT = 'application/vnd.google-apps.shortcut';

export class FakeDrive extends FakeGoogle {
  readonly items = new Map<string, Item>();
  /** Every change, in order: file ids. */
  private readonly log: string[] = [];
  private readonly sessions = new Map<string, { target: string | null; metadata: Record<string, unknown>; parentsQuery: string | null }>();
  private nextId = 1;
  /** Changes and listings per page. */
  pageSize = 1000;
  /** Answer the next requests to the Drive API with these statuses (then work normally). */
  readonly trouble: { status: number; reason?: string; retryAfter?: string; drop?: boolean; when?: (url: string) => boolean }[] = [];
  /** Wait this long in every Drive API request (to see overlap). */
  delayMs = 0;
  active = 0;
  maxActive = 0;
  readonly uploads: string[] = [];
  /** The app's folder the `remote…` helpers work in (one per notebook). */
  appName = 'Markdown Notebook';

  /** An access token, as if the app had connected. */
  grant(): { get(): Promise<string>; invalidate(): void } {
    const token = `ya29.fake-${randomBytes(8).toString('hex')}`;
    this.accessTokens.add(token);
    this.secrets.add(token);
    return { get: async () => token, invalidate: () => undefined };
  }

  private add(name: string, mimeType: string, parent: string, content: Buffer | null, mine = true): Item {
    const item: Item = { id: `f${String(this.nextId++).padStart(4, '0')}${randomBytes(3).toString('hex')}`, name, mimeType, parents: [parent], trashed: false, content, mine };
    this.items.set(item.id, item);
    this.touch(item.id);
    return item;
  }

  private touch(id: string): void {
    this.log.push(id);
  }

  private meta(item: Item): Record<string, unknown> {
    return {
      ...(item.target ? { shortcutDetails: { targetId: item.target, targetMimeType: this.items.get(item.target)?.mimeType } } : {}),
      ...(item.mimeType === FOLDER ? { capabilities: { canAddChildren: !item.readOnly } } : item.readOnly ? { capabilities: { canEdit: false } } : {}),
      id: item.id,
      name: item.name,
      mimeType: item.mimeType,
      parents: item.parents,
      trashed: item.trashed,
      ...(item.content ? { md5Checksum: createHash('md5').update(item.content).digest('hex'), size: String(item.content.length) } : {}),
    };
  }

  // ---- as another computer, or a person in Drive's web page ----

  appFolder(name = this.appName): Item | undefined {
    return [...this.items.values()].find((i) => i.name === name && i.parents[0] === 'root' && !i.trashed && i.mimeType === FOLDER);
  }

  /** The item at a path inside the app's folder. */
  find(path: string): Item | undefined {
    let at = this.appFolder();
    for (const name of path.split('/')) {
      if (!at) return undefined;
      at = [...this.items.values()].find((i) => i.parents[0] === at!.id && i.name === name && !i.trashed);
    }
    return at;
  }

  private folderFor(path: string): Item {
    let at = this.appFolder() ?? this.add(this.appName, FOLDER, 'root', null);
    if (!path) return at;
    for (const name of path.split('/')) {
      at = [...this.items.values()].find((i) => i.parents[0] === at.id && i.name === name && !i.trashed && i.mimeType === FOLDER) ?? this.add(name, FOLDER, at.id, null);
    }
    return at;
  }

  remoteWrite(path: string, content: string | Buffer, mimeType = 'text/markdown'): Item {
    const bytes = Buffer.from(content);
    const existing = this.find(path);
    if (existing) {
      existing.content = bytes;
      this.touch(existing.id);
      return existing;
    }
    const slash = path.lastIndexOf('/');
    return this.add(path.slice(slash + 1), mimeType, this.folderFor(slash < 0 ? '' : path.slice(0, slash)).id, bytes);
  }

  remoteRead(path: string): string | undefined {
    return this.find(path)?.content?.toString('utf8');
  }

  remoteTrash(path: string): void {
    const item = this.find(path)!;
    item.trashed = true;
    this.touch(item.id);
  }

  /** Out of the trash again (the item, by id: a trashed path can't be found). */
  remoteUntrash(id: string): void {
    const item = this.items.get(id)!;
    item.trashed = false;
    this.touch(id);
  }

  remoteMove(path: string, to: string): void {
    const item = this.find(path)!;
    const slash = to.lastIndexOf('/');
    item.name = to.slice(slash + 1);
    item.parents = [this.folderFor(slash < 0 ? '' : to.slice(0, slash)).id];
    this.touch(item.id);
  }

  /** A Google Doc, which has no bytes to sync. */
  remoteGoogleDoc(path: string): void {
    const slash = path.lastIndexOf('/');
    this.add(path.slice(slash + 1), 'application/vnd.google-apps.document', this.folderFor(slash < 0 ? '' : path.slice(0, slash)).id, null);
  }

  // ---- the person's own Drive, which only full access (`drive`) shows ----

  /** My Drive itself. */
  readonly root: Item = (() => {
    const root: Item = { id: 'root', name: 'My Drive', mimeType: FOLDER, parents: [], trashed: false, content: null, mine: false };
    this.items.set('root', root);
    return root;
  })();

  /** A folder the person made in Drive themselves (`parent` is an id; none for a Computers backup's top). */
  userFolder(name: string, parent: string | null = 'root', extra: Partial<Item> = {}): Item {
    const item = this.add(name, FOLDER, parent ?? '', null, false);
    if (parent === null) item.parents = [];
    Object.assign(item, extra);
    return item;
  }

  /** A file the person made in a folder (a Google Doc, by its type). */
  userFile(name: string, parent: string, content: string | null = 'notes', mimeType = 'text/markdown'): Item {
    return this.add(name, mimeType, parent, content === null ? null : Buffer.from(content), false);
  }

  /** A shortcut to something. */
  shortcut(name: string, parent: string, target: string): Item {
    const item = this.add(name, SHORTCUT, parent, null, false);
    item.target = target;
    return item;
  }

  /** Every file path in a folder, by id (not folders, not the trash), sorted. */
  pathsIn(folderId: string): string[] {
    const out: string[] = [];
    const walk = (id: string, prefix: string) => {
      for (const i of this.items.values()) {
        if (i.parents[0] !== id || i.trashed) continue;
        const path = prefix ? `${prefix}/${i.name}` : i.name;
        if (i.mimeType === FOLDER) walk(i.id, path);
        else out.push(path);
      }
    };
    walk(folderId, '');
    return out.sort();
  }

  /** A file someone made in Drive outside this app: `drive.file` never shows it. */
  foreign(name: string, parent = 'root'): Item {
    return this.add(name, 'text/markdown', parent, Buffer.from('not the app’s'), false);
  }

  /** Every file path in the app's folder (not folders, not the trash), sorted. */
  remotePaths(folder = this.appName): string[] {
    const root = this.appFolder(folder);
    const out: string[] = [];
    const walk = (id: string, prefix: string) => {
      for (const i of this.items.values()) {
        if (i.parents[0] !== id || i.trashed) continue;
        const path = prefix ? `${prefix}/${i.name}` : i.name;
        if (i.mimeType === FOLDER) walk(i.id, path);
        else out.push(path);
      }
    };
    if (root) walk(root.id, '');
    return out.sort();
  }

  // ---- the API ----

  protected override async api(req: Request, url: URL): Promise<Response | null> {
    this.active++;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
      const at = this.trouble.findIndex((t) => !t.when || t.when(url.href));
      const t = at < 0 ? undefined : this.trouble.splice(at, 1)[0];
      if (t?.drop) throw new TypeError('fetch failed');
      if (t) {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (t.retryAfter) headers['Retry-After'] = t.retryAfter;
        return new Response(JSON.stringify({ error: { code: t.status, message: 'Trouble (fake)', errors: t.reason ? [{ reason: t.reason }] : [] } }), { status: t.status, headers });
      }
      return await this.route(req, url);
    } finally {
      this.active--;
    }
  }

  /** The request's token has full access to the Drive. */
  private full = false;

  private visible(id: string): Item | undefined {
    const item = this.items.get(id);
    return item && (item.mine || this.full) ? item : undefined;
  }

  private async route(req: Request, url: URL): Promise<Response | null> {
    // Whole scopes compared, never a part of one (`drive.file` is not `drive`).
    this.full = this.scopeOf(req)
      .split(' ')
      .some((scope) => scope === FULL_DRIVE_SCOPE);
    const path = url.href.startsWith(FAKE.upload) ? `upload:${url.pathname.slice(new URL(FAKE.upload).pathname.length)}` : url.pathname.slice(new URL(FAKE.api).pathname.length);
    const p = url.searchParams;
    if (path === '/changes/startPageToken') return json(200, { startPageToken: String(this.log.length) });
    if (path === '/changes') return this.changes(Number(p.get('pageToken')));
    if (path === '/files' && req.method === 'GET') return this.list(p.get('q') ?? '', Number(p.get('pageToken') ?? 0));
    if (path === '/files' && req.method === 'POST') {
      const body = (await req.json()) as { name: string; mimeType: string; parents?: string[] };
      return json(200, this.meta(this.add(body.name, body.mimeType, body.parents?.[0] ?? 'root', null)));
    }
    const one = /^\/files\/([^/]+)$/.exec(path);
    if (one) {
      const item = this.visible(decodeURIComponent(one[1]!));
      if (!item) return null;
      if (req.method === 'GET') return p.get('alt') === 'media' ? new Response(new Uint8Array(item.content ?? Buffer.alloc(0))) : json(200, this.meta(item));
      if (req.method === 'PATCH') {
        const body = (await req.json()) as { name?: string; trashed?: boolean };
        if (body.name) item.name = body.name;
        if (item.readOnly || (item.parents[0] && this.items.get(item.parents[0])?.readOnly)) return json(403, { error: { code: 403, message: 'Read only (fake)', errors: [{ reason: 'insufficientFilePermissions' }] } });
        if (body.trashed) item.trashed = true;
        if (p.get('addParents')) item.parents = [p.get('addParents')!];
        this.touch(item.id);
        return json(200, this.meta(item));
      }
    }
    const up = /^upload:\/files(?:\/([^/]+))?$/.exec(path);
    if (up) {
      const target = up[1] ? decodeURIComponent(up[1]) : null;
      if (target && !this.visible(target)) return null;
      if (target && this.items.get(target)?.readOnly) return json(403, { error: { code: 403, message: 'Read only (fake)', errors: [{ reason: 'insufficientFilePermissions' }] } });
      this.uploads.push(p.get('uploadType') ?? '');
      if (p.get('uploadType') === 'resumable') {
        const sid = randomBytes(8).toString('hex');
        this.sessions.set(sid, { target, metadata: (await req.json()) as Record<string, unknown>, parentsQuery: null });
        return new Response(null, { status: 200, headers: { Location: `${FAKE.upload}/session/${sid}` } });
      }
      const { metadata, content } = multipart(req.headers.get('content-type') ?? '', Buffer.from(await req.arrayBuffer()));
      return json(200, this.meta(this.store(target, metadata, content, req.headers.get('content-type') ?? '')));
    }
    const session = /^upload:\/session\/(\w+)$/.exec(path);
    if (session && req.method === 'PUT') {
      const s = this.sessions.get(session[1]!);
      if (!s) return json(404, { error: { code: 404, message: 'No such upload' } });
      this.sessions.delete(session[1]!);
      return json(200, this.meta(this.store(s.target, s.metadata, Buffer.from(await req.arrayBuffer()), req.headers.get('content-type') ?? '')));
    }
    return null;
  }

  private store(target: string | null, metadata: Record<string, unknown>, content: Buffer, _type: string): Item {
    if (target) {
      const item = this.visible(target)!;
      item.content = content;
      this.touch(item.id);
      return item;
    }
    const parents = metadata['parents'] as string[] | undefined;
    return this.add(String(metadata['name']), 'text/markdown', parents?.[0] ?? 'root', content);
  }

  private list(q: string, offset: number): Response {
    const parent = /'([^']+)' in parents/.exec(q)?.[1];
    const name = /name = '((?:[^'\\]|\\.)*)'/.exec(q)?.[1]?.replace(/\\(.)/g, '$1');
    const contains = /name contains '((?:[^'\\]|\\.)*)'/.exec(q)?.[1]?.replace(/\\(.)/g, '$1').toLowerCase();
    const mimes = [...q.matchAll(/mimeType = '([^']+)'/g)].map((m) => m[1]);
    const shared = q.includes('sharedWithMe = true');
    const all = [...this.items.values()].filter(
      (i) =>
        (i.mine || this.full) &&
        i.id !== 'root' &&
        !i.trashed &&
        (!parent || i.parents[0] === parent) &&
        (!name || i.name === name) &&
        (contains === undefined || i.name.toLowerCase().includes(contains)) &&
        (!shared || i.shared) &&
        (!mimes.length || mimes.includes(i.mimeType)),
    );
    const page = all.slice(offset, offset + this.pageSize);
    const next = offset + this.pageSize < all.length ? { nextPageToken: String(offset + this.pageSize) } : {};
    return json(200, { files: page.map((i) => this.meta(i)), ...next });
  }

  private changes(from: number): Response {
    const ids = this.log.slice(from, from + this.pageSize);
    const end = from + ids.length;
    const changes = [...new Set(ids)]
      .map((id) => this.items.get(id)!)
      .filter((i) => i.mine || this.full)
      // Like Drive: a file in the trash is a change with trashed: true; its folder's trash says nothing of it.
      .map((i) => ({ fileId: i.id, removed: false, file: this.meta(i) }));
    return json(200, { changes, ...(end < this.log.length ? { nextPageToken: String(end) } : { newStartPageToken: String(end) }) });
  }
}

/** The JSON and the bytes of a `multipart/related` upload. */
function multipart(type: string, body: Buffer): { metadata: Record<string, unknown>; content: Buffer } {
  const boundary = /boundary=([^;]+)/.exec(type)?.[1];
  if (!boundary) throw new Error('fake drive: no boundary');
  const sep = Buffer.from(`--${boundary}`);
  const first = body.indexOf(sep);
  const second = body.indexOf(sep, first + sep.length);
  const last = body.lastIndexOf(Buffer.from(`\r\n--${boundary}--`));
  const part = (start: number, end: number) => {
    const chunk = body.subarray(start, end);
    const blank = chunk.indexOf('\r\n\r\n');
    return chunk.subarray(blank + 4);
  };
  const metaPart = part(first + sep.length, second).toString('utf8').trim();
  return { metadata: JSON.parse(metaPart) as Record<string, unknown>, content: Buffer.from(part(second + sep.length, last)) };
}
