import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DriveClient, MULTIPART_LIMIT } from '../src/drive/client.js';
import { Exclusions, isObsidianPath } from '../src/drive/local.js';
import { conflictPath } from '../src/drive/remote.js';
import { SyncEngine } from '../src/drive/sync.js';
import { LocalTrash } from '../src/drive/trash.js';
import { watchFolder } from '../src/live/watcher.js';
import { FakeDrive } from './fake-drive.js';
import { FAKE } from './fake-google.js';
import { bestTime, timeLimit } from './timing.js';

let base: string;
let drive: FakeDrive;
let logged: string[];
let sleeps: number[];
let tick = 0;
const WHEN = new Date(2026, 2, 14, 9, 30);

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'notebook-drive-sync-'));
  drive = new FakeDrive();
  logged = [];
  sleeps = [];
  for (const level of ['log', 'warn', 'error', 'info', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** One computer: a notebook folder, its sync state, and the engine. */
function computer(name = 'pc', { exclude = [] as string[], maxBytes = 10 * 1024 * 1024, appFiles = [] as string[], localScanEveryMs = undefined as number | undefined, maxDeletes = 20 } = {}) {
  const root = join(base, name, 'Garden Journal');
  mkdirSync(root, { recursive: true });
  const trash = new LocalTrash(join(base, name, 'state', 'notebook-state', 'default', 'drive-trash'), () => WHEN);
  const client = new DriveClient(drive.grant(), { fetcher: drive.fetch, endpoints: FAKE, sleep: async (ms) => void sleeps.push(ms), random: () => 0.5 });
  const make = () =>
    new SyncEngine(client, {
      root,
      folderName: 'Markdown Notebook',
      statePath: join(base, name, 'state', 'drive-sync.json'),
      exclusions: new Exclusions(exclude, root, appFiles.map((f) => join(root, f))),
      localScanEveryMs,
      trash,
      maxDeletes,
      maxBytes,
      log: (m) => logged.push(m),
      now: () => WHEN,
      caseInsensitive: false,
    });
  let engine = make();
  const at = (path: string) => join(root, ...path.split('/'));
  return {
    root,
    client,
    trash,
    get engine() {
      return engine;
    },
    /** As if the app restarted: a new engine from the saved state. */
    restart() {
      engine = make();
    },
    sync: (full = false, hints: string[] | null = null) => engine.pass({ full, hints: hints && new Set(hints) }),
    write(path: string, text: string | Buffer) {
      mkdirSync(dirname(at(path)), { recursive: true });
      writeFileSync(at(path), text);
      // A later time, as a real edit a moment later would have.
      const t = new Date(Date.now() + ++tick * 2000);
      utimesSync(at(path), t, t);
    },
    read: (path: string) => (existsSync(at(path)) ? readFileSync(at(path), 'utf8') : undefined),
    remove: (path: string) => rmSync(at(path), { recursive: true }),
    rename(from: string, to: string) {
      mkdirSync(dirname(at(to)), { recursive: true });
      const text = readFileSync(at(from));
      rmSync(at(from));
      writeFileSync(at(to), text);
    },
    files(): string[] {
      const out: string[] = [];
      const walk = (dir: string, prefix: string) => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          const p = prefix ? `${prefix}/${e.name}` : e.name;
          if (e.isDirectory()) walk(join(dir, e.name), p);
          else out.push(p);
        }
      };
      walk(root, '');
      return out.sort();
    },
  };
}

describe('the first sync', () => {
  it('makes the app’s folder in My Drive and uploads the notebook, leaving out what never syncs', async () => {
    const pc = computer('pc', { exclude: ['Private', '**/*.bak'] });
    pc.write('Welcome.md', '# Welcome\n');
    pc.write('Recipes/Tomato soup.md', 'Serves 4.\n');
    pc.write('attachments/seedlings.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
    pc.write('.git/config', '[core]');
    pc.write('.obsidian/plugins/tool/main.js', 'code');
    pc.write('Private/diary.md', 'secret thoughts');
    pc.write('Recipes/old.bak', 'x');
    pc.write('Recipes/.Tomato soup.md.mn-tmp-1-1', 'half');
    drive.foreign('Someone else’s note.md');

    const result = await pc.sync();
    expect(result).toMatchObject({ full: true, uploaded: 3, downloaded: 0 });
    expect(drive.appFolder()?.parents).toEqual(['root']);
    expect(drive.remotePaths()).toEqual(['Recipes/Tomato soup.md', 'Welcome.md', 'attachments/seedlings.png']);
    // Nothing of the state is in the notebook.
    expect(pc.files().filter((p) => p.includes('drive-sync'))).toEqual([]);
    expect(existsSync(join(base, 'pc', 'state', 'drive-sync.json'))).toBe(true);
  });

  it('on a second computer, downloads the notebook from the same folder', async () => {
    const pc = computer('pc');
    pc.write('Welcome.md', '# Welcome\n');
    pc.write('Garden/Seeds/Beans.md', 'Plant in May.\n');
    await pc.sync();
    const laptop = computer('laptop');
    const result = await laptop.sync();
    expect(result).toMatchObject({ downloaded: 2, uploaded: 0 });
    expect(laptop.files()).toEqual(['Garden/Seeds/Beans.md', 'Welcome.md']);
    expect(laptop.read('Garden/Seeds/Beans.md')).toBe('Plant in May.\n');
    expect(laptop.files().some((p) => p.includes('mn-tmp'))).toBe(false); // written whole
  });

  it('keeps both when the same note differs on each side before any sync', async () => {
    const pc = computer('pc');
    pc.write('Tasks.md', 'from the pc');
    await pc.sync();
    const laptop = computer('laptop');
    laptop.write('Tasks.md', 'from the laptop');
    const result = await laptop.sync();
    expect(result.conflicts).toHaveLength(1);
    expect(laptop.read('Tasks.md')).toBe('from the pc');
    expect(laptop.read('Tasks (conflict 2026-03-14 09-30).md')).toBe('from the laptop');
    expect(drive.remoteRead('Tasks (conflict 2026-03-14 09-30).md')).toBe('from the laptop');
  });

  it('leaves Google Docs, and names a notebook can’t hold, alone', async () => {
    const pc = computer('pc');
    await pc.sync();
    drive.remoteGoogleDoc('Plan');
    drive.remoteWrite('a:b.md', 'colon');
    drive.remoteWrite('con.md', 'device');
    drive.remoteWrite('Fine.md', 'ok');
    await pc.sync(true);
    expect(pc.files()).toEqual(['Fine.md']);
    expect([...pc.engine.skipped.badNames].sort()).toEqual(['a:b.md', 'con.md']);
    expect(pc.engine.skipped.native.size).toBe(1);
  });
});

describe('changes after that', () => {
  it('copies edits each way, using the list of changes from the saved page token', async () => {
    const pc = computer('pc');
    pc.write('Welcome.md', 'one');
    pc.write('Tasks.md', 'tasks');
    await pc.sync();
    const token = pc.engine.state.pageToken;
    expect(token).not.toBeNull();

    pc.write('Welcome.md', 'one, edited here');
    drive.remoteWrite('Tasks.md', 'tasks, edited in Drive');
    drive.remoteWrite('New from phone.md', 'hello');
    const result = await pc.sync();
    expect(result).toMatchObject({ full: false, uploaded: 1, downloaded: 2, conflicts: [] });
    expect(drive.remoteRead('Welcome.md')).toBe('one, edited here');
    expect(pc.read('Tasks.md')).toBe('tasks, edited in Drive');
    expect(pc.read('New from phone.md')).toBe('hello');
    expect(pc.engine.state.pageToken).not.toBe(token);

    // Nothing changed: the folder check and one page of changes, no listing.
    pc.client.requests = 0;
    const quiet = await pc.sync();
    expect(quiet).toMatchObject({ uploaded: 0, downloaded: 0 });
    expect(pc.client.requests).toBeLessThanOrEqual(3);
  });

  it('follows the page token across pages, and after a restart', async () => {
    const pc = computer('pc');
    await pc.sync();
    drive.pageSize = 2;
    for (let i = 1; i <= 7; i++) drive.remoteWrite(`Notes/${i}.md`, `note ${i}`);
    pc.restart();
    const result = await pc.sync();
    expect(result.full).toBe(false);
    expect(result.downloaded).toBe(7);
    expect(pc.files()).toHaveLength(7);
    const saved = JSON.parse(readFileSync(join(base, 'pc', 'state', 'drive-sync.json'), 'utf8'));
    expect(saved.pageToken).toBe(pc.engine.state.pageToken);
  });

  it('on a conflict keeps Drive’s note at its name, as the original did, and saves this computer’s beside it', async () => {
    const pc = computer('pc');
    pc.write('Recipes/Tomato soup.md', 'Serves 4.');
    await pc.sync();
    pc.write('Recipes/Tomato soup.md', 'Serves 6, here.');
    drive.remoteWrite('Recipes/Tomato soup.md', 'Serves 2, in Drive.');
    const result = await pc.sync();
    const copy = 'Recipes/Tomato soup (conflict 2026-03-14 09-30).md';
    expect(result.conflicts).toEqual([{ path: 'Recipes/Tomato soup.md', copy, at: WHEN.toISOString(), kept: 'drive' }]);
    expect(result.changedLocal).toEqual(expect.arrayContaining(['Recipes/Tomato soup.md', copy]));
    expect(pc.read('Recipes/Tomato soup.md')).toBe('Serves 2, in Drive.');
    expect(pc.read(copy)).toBe('Serves 6, here.');
    expect(drive.remoteRead('Recipes/Tomato soup.md')).toBe('Serves 2, in Drive.');
    expect(drive.remoteRead(copy)).toBe('Serves 6, here.');
    expect(pc.engine.state.conflicts).toHaveLength(1);
    // Settled: the next sync changes nothing.
    expect(await pc.sync()).toMatchObject({ uploaded: 0, downloaded: 0, conflicts: [] });
  });

  it('names conflict copies so they never overwrite each other', () => {
    const taken = new Set(['Tasks (conflict 2026-03-14 09-30).md']);
    expect(conflictPath('Tasks.md', WHEN, (p) => taken.has(p))).toBe('Tasks (conflict 2026-03-14 09-30 2).md');
    expect(conflictPath('A/photo.jpg', WHEN, () => false)).toBe('A/photo (conflict 2026-03-14 09-30).jpg');
    expect(conflictPath('A/photo.jpg', WHEN, () => false, 'drive')).toBe('A/photo (conflict from Drive 2026-03-14 09-30).jpg');
  });

  it('copies a delete only when the other side hasn’t changed, and otherwise brings the file back', async () => {
    const pc = computer('pc');
    for (const n of ['a', 'b', 'c', 'd']) pc.write(`${n}.md`, n);
    await pc.sync();
    pc.remove('a.md'); // deleted here, unchanged in Drive: trashed there
    drive.remoteTrash('b.md'); // trashed in Drive, unchanged here: deleted here
    pc.remove('c.md'); // deleted here, edited in Drive: brought back
    drive.remoteWrite('c.md', 'c edited');
    drive.remoteTrash('d.md'); // trashed in Drive, edited here: uploaded again
    pc.write('d.md', 'd edited');
    const result = await pc.sync();
    expect(result).toMatchObject({ trashedRemote: 1, deletedLocal: 1 });
    expect(pc.files()).toEqual(['c.md', 'd.md']);
    expect(pc.read('c.md')).toBe('c edited');
    expect(drive.remotePaths()).toEqual(['c.md', 'd.md']);
    expect(drive.remoteRead('d.md')).toBe('d edited');
    expect([...drive.items.values()].find((i) => i.name === 'a.md')?.trashed).toBe(true); // in the trash, not gone
  });

  it('keeps a note edited here during a sync that found it trashed in Drive', async () => {
    const real = drive.fetch;
    let editDuringPass: (() => void) | null = null;
    // Downloading another file takes a while: the note is edited here meanwhile.
    Object.defineProperty(drive, 'fetch', {
      value: async (input: string, init?: RequestInit) => {
        if (editDuringPass && input.includes('alt=media')) {
          editDuringPass();
          editDuringPass = null;
        }
        return real(input, init);
      },
    });
    const pc = computer('pc');
    pc.write('a.md', 'a');
    pc.write('b.md', 'b');
    await pc.sync();
    drive.remoteTrash('a.md');
    drive.remoteWrite('b.md', 'b edited in Drive');
    editDuringPass = () => pc.write('a.md', 'a edited here');
    const result = await pc.sync();
    expect(editDuringPass).toBeNull();
    expect(result).toMatchObject({ deletedLocal: 0, uploaded: 1 });
    expect(pc.read('a.md')).toBe('a edited here');
    expect(pc.read('b.md')).toBe('b edited in Drive');
    expect(drive.remoteRead('a.md')).toBe('a edited here'); // sent back to Drive
  });

  it('takes a file replaced in Drive (a new one made, then the old one trashed) as an edit, not a delete', async () => {
    const pc = computer('pc');
    pc.write('Seeds.md', 'old list');
    await pc.sync();
    await pc.sync();
    const old = drive.find('Seeds.md')!;
    // Some programs save this way: the new file first, then the old one to the trash.
    (drive as unknown as { add(name: string, mime: string, parent: string, content: Buffer): unknown }).add('Seeds.md', 'text/markdown', old.parents[0]!, Buffer.from('new list'));
    drive.remoteTrash('Seeds.md');
    expect(old.trashed).toBe(true);
    const result = await pc.sync();
    expect(result).toMatchObject({ full: false, deletedLocal: 0 });
    expect(pc.read('Seeds.md')).toBe('new list');
  });

  it('follows renames and moves made in Drive without downloading again', async () => {
    const pc = computer('pc');
    pc.write('Inbox/Seed swap.md', 'swap');
    pc.write('Garden/Beans.md', 'beans');
    pc.write('Garden/Peas.md', 'peas');
    await pc.sync();
    const id = drive.find('Inbox/Seed swap.md')!.id;
    drive.remoteMove('Inbox/Seed swap.md', 'Events/Seed swap 2026.md');
    drive.remoteMove('Garden', 'Vegetable garden');
    const result = await pc.sync();
    expect(result.downloaded).toBe(0);
    expect(result.moved).toBe(3);
    expect(pc.files()).toEqual(['Events/Seed swap 2026.md', 'Vegetable garden/Beans.md', 'Vegetable garden/Peas.md']);
    expect(drive.find('Events/Seed swap 2026.md')!.id).toBe(id);
  });

  it('follows renames and moves made here by moving Drive’s file, keeping its id', async () => {
    const pc = computer('pc');
    pc.write('Inbox/Seed swap.md', 'swap');
    pc.write('Garden/Beans.md', 'beans');
    await pc.sync();
    const ids = [drive.find('Inbox/Seed swap.md')!.id, drive.find('Garden/Beans.md')!.id];
    pc.rename('Inbox/Seed swap.md', 'Events/Seed swap 2026.md');
    pc.rename('Garden/Beans.md', 'Vegetables/Beans.md');
    pc.remove('Garden');
    const result = await pc.sync();
    expect(result).toMatchObject({ moved: 2, uploaded: 0, trashedRemote: 0 });
    expect(drive.find('Events/Seed swap 2026.md')!.id).toBe(ids[0]);
    expect(drive.find('Vegetables/Beans.md')!.id).toBe(ids[1]);
    // The emptied folder goes too, at the next full listing.
    await pc.sync(true);
    expect(drive.find('Garden')).toBeUndefined();
  });

  it('follows a rename made here when Drive is listed in full (after the app was closed a while)', async () => {
    const pc = computer('pc');
    pc.write('Inbox/Seed swap.md', 'swap');
    await pc.sync();
    const id = drive.find('Inbox/Seed swap.md')!.id;
    pc.rename('Inbox/Seed swap.md', 'Inbox/Seed swap 2026.md');
    const result = await pc.sync(true);
    expect(result).toMatchObject({ full: true, moved: 1, downloaded: 0, uploaded: 0, deletedLocal: 0 });
    expect(pc.files()).toEqual(['Inbox/Seed swap 2026.md']);
    expect(drive.remotePaths()).toEqual(['Inbox/Seed swap 2026.md']);
    expect(drive.find('Inbox/Seed swap 2026.md')!.id).toBe(id);
    await pc.sync();
    expect(pc.files()).toEqual(['Inbox/Seed swap 2026.md']);
  });

  it('never syncs excluded paths either way', async () => {
    const pc = computer('pc', { exclude: ['Private/**', 'Scratch.md'] });
    await pc.sync();
    drive.remoteWrite('Private/plans.md', 'from Drive');
    drive.remoteWrite('.obsidian/workspace.json', '{}');
    pc.write('Scratch.md', 'scratch');
    pc.write('Private/here.md', 'here');
    await pc.sync();
    await pc.sync(true);
    expect(pc.files()).toEqual(['Private/here.md', 'Scratch.md']);
    expect(drive.remotePaths()).toEqual(['.obsidian/workspace.json', 'Private/plans.md']);
  });

  it('leaves a path excluded after it was synced where it is on both sides, deleting nothing', async () => {
    const before = computer('pc');
    before.write('Private/diary.md', 'secret');
    before.write('Welcome.md', 'hi');
    await before.sync();
    expect(await before.sync()).toMatchObject({ full: false });
    // The notebook's settings now leave Private out.
    const pc = computer('pc', { exclude: ['Private'] });
    const result = await pc.sync();
    expect(result).toMatchObject({ full: false, trashedRemote: 0, deletedLocal: 0 });
    expect(drive.remotePaths()).toEqual(['Private/diary.md', 'Welcome.md']);
    await pc.sync(true);
    expect(drive.remotePaths()).toEqual(['Private/diary.md', 'Welcome.md']);
    expect(pc.files()).toEqual(['Private/diary.md', 'Welcome.md']);
  });

  it('syncs .layout, where boards keep their cards, both ways, unlike other dot-folders', async () => {
    const pc = computer('pc');
    pc.write('Bed board.md', 'a\n\n<!-- block 2 -->\n\nb');
    pc.write('.layout/Bed board.json', '{"view":"freeform","blocks":{}}\n');
    pc.write('Plans/.layout/x.json', 'not the layout folder');
    pc.write('.layouts/x.json', 'nor this');
    // Only layouts: .json files no bigger than the app reads.
    pc.write('.layout/film.mp4', 'not a layout');
    pc.write('.layout/big.json', Buffer.alloc(2 * 1024 * 1024 + 1, 32));
    await pc.sync();
    expect(drive.remotePaths()).toEqual(['.layout/Bed board.json', 'Bed board.md']);
    expect([...pc.engine.skipped.tooLarge]).toEqual(['.layout/big.json']);
    const laptop = computer('laptop');
    await laptop.sync();
    expect(laptop.read('.layout/Bed board.json')).toBe('{"view":"freeform","blocks":{}}\n');
    drive.remoteWrite('.layout/Plans/Seeds.json', '{}');
    drive.remoteWrite('.layout/../escape.json', '{}');
    drive.remoteWrite('.layout/tool.exe', 'MZ');
    drive.remoteWrite('.layout/huge.json', 'x'.repeat(2 * 1024 * 1024 + 1));
    drive.remoteTrash('.layout/Bed board.json');
    await laptop.sync();
    expect(laptop.files()).toEqual(['.layout/Plans/Seeds.json', 'Bed board.md']);
    expect([...laptop.engine.skipped.badNames]).toContain('.layout/tool.exe');
    expect([...laptop.engine.skipped.tooLarge]).toContain('.layout/huge.json');
    // A layout removed because of Drive is not kept in the trash of removed notes.
    expect(laptop.trash.list()).toEqual([]);
  });

  it('starts afresh when the Drive folder is trashed, deleting nothing here', async () => {
    const pc = computer('pc');
    pc.write('Welcome.md', 'hi');
    await pc.sync();
    const old = drive.appFolder()!;
    old.trashed = true;
    await pc.sync();
    expect(pc.files()).toEqual(['Welcome.md']);
    expect(drive.appFolder()!.id).not.toBe(old.id);
    expect(drive.remotePaths()).toEqual(['Welcome.md']);
  });
});

describe('limits and trouble', () => {
  it('waits and tries again on 429, 5xx, rate-limit 403s and a dropped connection, with jitter', async () => {
    const pc = computer('pc');
    pc.write('Welcome.md', 'hi');
    drive.trouble.push({ status: 429 }, { status: 503 }, { status: 403, reason: 'userRateLimitExceeded' }, { status: 0, drop: true }, { status: 500, retryAfter: '2' });
    const result = await pc.sync();
    expect(result.uploaded).toBe(1);
    // Full jitter: half (random 0.5) of 500, 1000, 2000, 4000 ms; then Retry-After's two seconds.
    expect(sleeps).toEqual([250, 500, 1000, 2000, 2000]);
  });

  it('gives up after a few tries, keeping what was agreed, and goes on next time', async () => {
    const pc = computer('pc');
    pc.write('Welcome.md', 'hi');
    await pc.sync();
    pc.write('Welcome.md', 'edited');
    for (let i = 0; i < 6; i++) drive.trouble.push({ status: 500 });
    await expect(pc.sync()).rejects.toThrow(/HTTP 500/);
    expect(pc.engine.state.files.has('Welcome.md')).toBe(true);
    await pc.sync();
    expect(drive.remoteRead('Welcome.md')).toBe('edited');
  });

  it('skips one file Drive refuses (a permanent 403) and syncs the rest', async () => {
    const pc = computer('pc');
    pc.write('a.md', 'a');
    pc.write('b.md', 'b');
    await pc.sync();
    pc.write('a.md', 'a2');
    pc.write('b.md', 'b2');
    drive.trouble.push({ status: 403, reason: 'storageQuotaExceeded', when: (url) => url.includes('/upload/') });
    await pc.sync();
    expect([...pc.engine.skipped.failed]).toEqual(['a.md']);
    expect(drive.remoteRead('b.md')).toBe('b2');
  });

  it('downloads files that are read-only in Drive, keeps changes made here, and names them', async () => {
    const pc = computer('pc');
    drive.remoteWrite('Shared plan.md', 'v1');
    drive.remoteWrite('Mine.md', 'mine');
    await pc.sync();
    const shared = drive.find('Shared plan.md')!;
    shared.readOnly = true;
    // Changed here: not sent, not retried as a failure, listed by name.
    pc.write('Shared plan.md', 'my edit');
    const uploads = drive.uploads.length;
    await pc.sync(true);
    expect(drive.remoteRead('Shared plan.md')).toBe('v1');
    expect(drive.uploads.length).toBe(uploads);
    expect([...pc.engine.skipped.readOnly]).toEqual(['Shared plan.md']);
    expect([...pc.engine.skipped.failed]).toEqual([]);
    expect(pc.read('Shared plan.md')).toBe('my edit');
    // Changed in Drive too: Drive's version comes down beside it; this one stays.
    shared.readOnly = false;
    drive.remoteWrite('Shared plan.md', 'v2');
    shared.readOnly = true;
    await pc.sync(true);
    expect(pc.read('Shared plan.md')).toBe('my edit');
    const copy = readdirSync(pc.root).find((n) => n.startsWith('Shared plan (conflict'));
    expect(copy && pc.read(copy)).toBe('v2');
    expect(drive.remoteRead('Shared plan.md')).toBe('v2');
    // Drive's version stays here only: never uploaded, in later syncs or after a restart.
    await pc.sync(true);
    pc.restart();
    await pc.sync(true);
    expect(drive.remotePaths()).toEqual(['Mine.md', 'Shared plan.md']);
    expect(pc.read(copy!)).toBe('v2');
    // Deleted, and another file made with its name: that one syncs, after a quick sync or a full one.
    pc.remove(copy!);
    await pc.sync();
    pc.write(copy!, 'a new note of my own');
    await pc.sync();
    await pc.sync(true);
    expect(drive.remoteRead(copy!)).toBe('a new note of my own');
    // Deleted here: Drive won't let it go, so it comes back.
    pc.remove('Shared plan.md');
    await pc.sync(true);
    expect(pc.read('Shared plan.md')).toBe('v2');
    expect(drive.find('Shared plan.md')?.trashed).toBe(false);
    expect(pc.engine.skipped.readOnly.has('Shared plan.md')).toBe(true);
  });

  it('takes a refusal to write as read-only when Drive’s capabilities were out of date', async () => {
    const pc = computer('pc');
    pc.write('a.md', 'a');
    await pc.sync();
    pc.write('a.md', 'a2');
    drive.trouble.push({ status: 403, reason: 'insufficientFilePermissions', when: (url) => url.includes('/upload/') });
    await pc.sync();
    expect([...pc.engine.skipped.readOnly]).toEqual(['a.md']);
    expect([...pc.engine.skipped.failed]).toEqual([]);
  });

  it('leaves files over the size limit out, both ways, and uses a resumable upload for large ones', async () => {
    const pc = computer('pc', { maxBytes: 8 * 1024 * 1024 });
    pc.write('attachments/big.pdf', Buffer.alloc(MULTIPART_LIMIT + 1024, 1));
    pc.write('attachments/huge.mp4', Buffer.alloc(9 * 1024 * 1024, 2));
    pc.write('Small.md', 'small');
    await pc.sync();
    expect(drive.remotePaths()).toEqual(['Small.md', 'attachments/big.pdf']);
    expect(drive.uploads.sort()).toEqual(['multipart', 'resumable']);
    expect([...pc.engine.skipped.tooLarge]).toEqual(['attachments/huge.mp4']);
    drive.remoteWrite('attachments/from-drive.mov', Buffer.alloc(9 * 1024 * 1024, 3));
    await pc.sync();
    expect(pc.files()).not.toContain('attachments/from-drive.mov');
    expect([...pc.engine.skipped.tooLarge]).toEqual(['attachments/from-drive.mov', 'attachments/huge.mp4']);
  });

  it('never writes a token to the log', async () => {
    const pc = computer('pc');
    pc.write('Welcome.md', 'hi');
    await pc.sync();
    drive.remoteWrite('Welcome.md', 'there');
    pc.write('Welcome.md', 'here');
    await pc.sync();
    expect(logged.length).toBeGreaterThan(0);
    expect(drive.leaks(logged.join('\n'))).toEqual([]);
  });
});

describe('a folder trashed in Drive', () => {
  it('deletes its files here when they are unchanged, and keeps the ones changed here', async () => {
    const pc = computer('pc');
    pc.write('Old/a.md', 'a');
    pc.write('Old/b.md', 'b');
    await pc.sync();
    drive.remoteTrash('Old');
    pc.write('Old/b.md', 'b, edited here');
    await pc.sync();
    expect(pc.files()).toEqual(['Old/b.md']);
    expect(drive.remotePaths()).toEqual(['Old/b.md']);
    expect(drive.remoteRead('Old/b.md')).toBe('b, edited here');
  });
});

describe('reading names and patterns', () => {
  it('is quick on adversarial input', () => {
    const exclusions = new Exclusions(['**/a*a*a*a*a*b', 'Private/**', '*.tmp'], base);
    const long = `${'a/'.repeat(4000)}${'a'.repeat(100_000)}`;
    const started = performance.now();
    expect(exclusions.excluded(long)).toBe(false);
    expect(exclusions.excluded(`${'.x/'.repeat(30_000)}y`)).toBe(true);
    conflictPath(`${'x'.repeat(100_000)}.md`, WHEN, () => false);
    expect(performance.now() - started).toBeLessThan(1500);
  });
});

describe('with the folder watcher', () => {
  it('registers every write, delete and move, so the watcher doesn’t report them as someone else’s', async () => {
    const pc = computer('pc');
    pc.write('Old.md', 'old');
    pc.write('Gone.md', 'gone');
    await pc.sync();
    const seen: string[] = [];
    const watcher = await new Promise<ReturnType<typeof watchFolder>>((ready) => {
      const w = watchFolder(pc.root, { onChange: (p) => seen.push(...p), debounceMs: 100, settleMs: 30, pollMs: 80, mode: 'poll', onReady: () => ready(w), log: () => {} });
    });
    try {
      drive.remoteWrite('New from phone.md', 'hello');
      drive.remoteWrite('Old.md', 'old, edited in Drive');
      drive.remoteTrash('Gone.md');
      await pc.sync();
      drive.remoteMove('Old.md', 'Archive/Old.md');
      await pc.sync();
      await new Promise((r) => setTimeout(r, 600));
      expect(pc.files()).toEqual(['Archive/Old.md', 'New from phone.md']);
      expect(seen).toEqual([]);
      // Someone else's change still is.
      pc.write('Mine.md', 'typed in another editor');
      await new Promise((r) => setTimeout(r, 600));
      expect(seen).toEqual(['Mine.md']);
    } finally {
      watcher.close();
    }
  });

  it('looks only at the files it is told about, and walks the notebook now and then anyway', async () => {
    const pc = computer('pc', { localScanEveryMs: 60_000 });
    pc.write('a.md', 'a');
    pc.write('b.md', 'b');
    await pc.sync(); // a full sync walks everything
    await pc.sync(false, []); // Drive's list of changes still has the uploads: past them
    pc.write('a.md', 'a3');
    pc.write('b.md', 'b2'); // changed, but nobody said so
    await pc.sync(false, ['a.md']);
    expect(drive.remoteRead('a.md')).toBe('a3');
    expect(drive.remoteRead('b.md')).toBe('b');
    // No hints (no watcher): the whole notebook is looked at.
    await pc.sync(false, null);
    expect(drive.remoteRead('b.md')).toBe('b2');
  });

  it('follows a hinted folder that was deleted here', async () => {
    const pc = computer('pc', { localScanEveryMs: 60_000 });
    pc.write('Old/a.md', 'a');
    pc.write('Old/b.md', 'b');
    await pc.sync();
    pc.remove('Old');
    await pc.sync(false, ['Old']);
    expect(drive.remotePaths()).toEqual([]);
  });

  it('leaves the history backup out when it is inside the notebook', async () => {
    const pc = computer('pc', { appFiles: ['Backups/history.bundle'] });
    pc.write('Backups/history.bundle', 'git bundle');
    pc.write('Welcome.md', 'hi');
    await pc.sync();
    expect(drive.remotePaths()).toEqual(['Welcome.md']);
  });
});

describe('deletes that could lose work', () => {
  it('puts notes removed because of Drive in the local trash, from where they can be restored', async () => {
    const pc = computer('pc');
    pc.write('Old/a.md', 'a');
    pc.write('Old/b.md', 'b');
    pc.write('Keep.md', 'keep');
    await pc.sync();
    drive.remoteTrash('Old');
    const result = await pc.sync();
    expect(result.deletedLocal).toBe(2);
    expect(pc.files()).toEqual(['Keep.md']);
    const removed = pc.trash.list();
    expect(removed.map((r) => r.path)).toEqual(['Old/a.md', 'Old/b.md']);
    expect(readFileSync(join(pc.trash.dir, removed[0]!.id), 'utf8')).toBe('a');
    expect(pc.trash.dir.startsWith(pc.root)).toBe(false); // outside the notebook
    expect(pc.trash.restore(pc.root, removed[0]!.id)).toBe('Old/a.md');
    expect(pc.read('Old/a.md')).toBe('a');
    await pc.sync(false, null);
    expect(drive.remotePaths()).toEqual(['Keep.md', 'Old/a.md']);
    // Refuses anything but its own entries.
    for (const id of ['../x', `${removed[1]!.id.split('/')[0]}/../../escape.md`, 'not-a-stamp/a.md', 42]) expect(() => pc.trash.restore(pc.root, id)).toThrow();
  });

  it('asks before removing many notes here because they went from Drive, and keeps them if told to', async () => {
    const pc = computer('pc');
    for (let i = 0; i < 25; i++) pc.write(`Old/${i}.md`, `note ${i}`);
    await pc.sync();
    drive.remoteTrash('Old');
    let result = await pc.sync();
    expect(result.deletedLocal).toBe(0);
    expect(pc.files()).toHaveLength(25);
    expect(pc.engine.state.pending.local).toHaveLength(25);
    pc.engine.decide('local', false); // keep them
    result = await pc.sync();
    expect(pc.files()).toHaveLength(25);
    expect(drive.remotePaths()).toHaveLength(25); // uploaded again
    expect(pc.engine.state.pending).toEqual({});
  });

  it('removes them, into the local trash, once allowed', async () => {
    const pc = computer('pc');
    for (let i = 0; i < 25; i++) pc.write(`Old/${i}.md`, `note ${i}`);
    await pc.sync();
    drive.remoteTrash('Old');
    await pc.sync();
    pc.engine.decide('local', true);
    const result = await pc.sync();
    expect(result.deletedLocal).toBe(25);
    expect(pc.files()).toEqual([]);
    expect(pc.trash.list()).toHaveLength(25);
  });

  it('asks before trashing many files in Drive because the notebook folder was emptied', async () => {
    const pc = computer('pc');
    for (let i = 0; i < 25; i++) pc.write(`Notes/${i}.md`, `note ${i}`);
    await pc.sync();
    pc.remove('Notes');
    await pc.sync();
    expect(drive.remotePaths()).toHaveLength(25);
    expect(pc.engine.state.pending.remote).toHaveLength(25);
    pc.engine.decide('remote', false); // keep them: they come back here
    await pc.sync();
    expect(pc.files()).toHaveLength(25);

    pc.remove('Notes');
    await pc.sync();
    pc.engine.decide('remote', true);
    const result = await pc.sync();
    expect(result.trashedRemote).toBe(25);
    expect(drive.remotePaths()).toEqual([]);
  });

  it('counts more than a tenth of the notebook as many, and a few as not', async () => {
    const pc = computer('pc');
    for (let i = 0; i < 60; i++) pc.write(`n${i}.md`, `${i}`);
    await pc.sync();
    for (let i = 0; i < 4; i++) pc.remove(`n${i}.md`);
    expect((await pc.sync()).trashedRemote).toBe(4);
    for (let i = 4; i < 11; i++) pc.remove(`n${i}.md`);
    expect((await pc.sync()).trashedRemote).toBe(0);
    expect(pc.engine.state.pending.remote).toHaveLength(7);
  });
});

describe('names that clash', () => {
  it('skips a Drive file and folder of the same name instead of failing every sync', async () => {
    const pc = computer('pc', { maxDeletes: 20 });
    pc.write('Welcome.md', 'hi');
    await pc.sync();
    drive.remoteWrite('Notes', 'a file called Notes');
    drive.remoteWrite('Notes/inner.md', 'in a folder called Notes');
    await pc.sync(true);
    await pc.sync(true);
    expect(pc.engine.skipped.duplicates.size).toBe(1);
    expect(pc.files().filter((p) => p.startsWith('Notes'))).toHaveLength(1);
  });

  it('skips a Drive folder where a file of that name is here, and goes on', async () => {
    const pc = computer('pc');
    await pc.sync();
    pc.write('Plans', 'a file here');
    drive.remoteWrite('Plans/garden.md', 'a folder in Drive');
    drive.remoteWrite('Other.md', 'other');
    await pc.sync(true);
    expect([...pc.engine.skipped.clashes]).toContain('Plans/garden.md');
    expect(pc.read('Other.md')).toBe('other');
    expect(pc.read('Plans')).toBe('a file here');
  });

  it('numbers a conflict copy whose name is already taken in Drive', async () => {
    const pc = computer('pc');
    pc.write('Tasks.md', 'one');
    await pc.sync();
    drive.remoteWrite('Tasks (conflict 2026-03-14 09-30).md', 'made elsewhere');
    pc.write('Tasks.md', 'here');
    drive.remoteWrite('Tasks.md', 'there');
    const result = await pc.sync();
    expect(result.conflicts[0]!.copy).toBe('Tasks (conflict 2026-03-14 09-30 2).md');
  });
});

describe('allowing held deletes', () => {
  const trashed = (paths: string[]) => paths.map((p) => drive.find(p)!.id);

  it('allows exactly the files shown, and asks again about any more', async () => {
    const pc = computer('pc');
    for (let i = 0; i < 100; i++) pc.write(`Notes/${i}.md`, `note ${i}`);
    await pc.sync();
    for (let i = 0; i < 25; i++) drive.remoteTrash(`Notes/${i}.md`);
    await pc.sync();
    expect(pc.engine.state.pending.local).toHaveLength(25);
    pc.engine.decide('local', true);
    for (let i = 25; i < 100; i++) drive.remoteTrash(`Notes/${i}.md`); // more go before the next sync
    const result = await pc.sync();
    expect(result.deletedLocal).toBe(25);
    expect(pc.files()).toHaveLength(75);
    expect(pc.engine.state.pending.local).toHaveLength(75);
    expect(pc.engine.state.approved).toEqual({});
  });

  it('forgets an allow that had nothing to do, so it can’t let a later wave through', async () => {
    const pc = computer('pc');
    for (let i = 0; i < 100; i++) pc.write(`Notes/${i}.md`, `note ${i}`);
    await pc.sync();
    const ids = trashed(Array.from({ length: 25 }, (_, i) => `Notes/${i}.md`));
    for (let i = 0; i < 25; i++) drive.remoteTrash(`Notes/${i}.md`);
    await pc.sync();
    pc.engine.decide('local', true);
    for (const id of ids) drive.remoteUntrash(id); // they came back before the sync
    expect((await pc.sync()).deletedLocal).toBe(0);
    expect(pc.engine.state.approved).toEqual({});
    for (let i = 0; i < 100; i++) drive.remoteTrash(`Notes/${i}.md`);
    expect((await pc.sync()).deletedLocal).toBe(0);
    expect(pc.files()).toHaveLength(100);
    expect(pc.engine.state.pending.local).toHaveLength(100);
  });

  it('does not allow a file that changed since it was shown', async () => {
    const pc = computer('pc');
    for (let i = 0; i < 25; i++) pc.write(`Notes/${i}.md`, `note ${i}`);
    await pc.sync();
    pc.remove('Notes');
    await pc.sync();
    pc.engine.decide('remote', true);
    drive.remoteWrite('Notes/3.md', 'edited in Drive since');
    const result = await pc.sync();
    expect(result.trashedRemote).toBe(24);
    expect(drive.remotePaths()).toEqual(['Notes/3.md']);
    expect(pc.read('Notes/3.md')).toBe('edited in Drive since'); // brought back
  });

  it('lets an allow lapse after ten minutes', async () => {
    const pc = computer('pc');
    for (let i = 0; i < 25; i++) pc.write(`Notes/${i}.md`, `note ${i}`);
    await pc.sync();
    drive.remoteTrash('Notes');
    await pc.sync();
    pc.engine.decide('local', true);
    pc.engine.state.approved.local!.at -= 11 * 60_000;
    expect((await pc.sync()).deletedLocal).toBe(0);
    expect(pc.engine.state.pending.local).toHaveLength(25);
  });
});

describe('the local trash', () => {
  it('drops the oldest removals past its size limits, keeping the newest', () => {
    const root = join(base, 'nb');
    mkdirSync(root);
    let t = Date.UTC(2026, 2, 1);
    const trash = new LocalTrash(join(base, 'trash'), () => new Date(t), { bytes: 1000, files: 3 });
    for (let i = 0; i < 4; i++) {
      writeFileSync(join(root, `${i}.md`), 'x'.repeat(100));
      trash.put(root, `${i}.md`);
      t += 60_000;
    }
    expect(trash.prune()).toBe(1);
    expect(trash.list().map((f) => f.path)).toEqual(['3.md', '2.md', '1.md']);
  });
});

describe('clashes', () => {
  it('stay listed while they last, through later syncs', async () => {
    const pc = computer('pc');
    await pc.sync();
    pc.write('Plans', 'a file here');
    await pc.sync(false, ['Plans']);
    drive.remoteWrite('Plans/garden.md', 'a folder in Drive');
    await pc.sync();
    expect([...pc.engine.skipped.clashes]).toContain('Plans/garden.md');
    await pc.sync();
    expect([...pc.engine.skipped.clashes]).toContain('Plans/garden.md');
  });
});

describe('changed on both sides, as the original did it', () => {
  it('never replaces a note that changed again while Drive’s version downloaded', async () => {
    const pc = computer('pc');
    pc.write('Tasks.md', 'one');
    await pc.sync();
    pc.write('Tasks.md', 'here');
    drive.remoteWrite('Tasks.md', 'there');
    const download = pc.client.download.bind(pc.client);
    const spy = vi.spyOn(pc.client, 'download').mockImplementation(async (...args: Parameters<typeof download>) => {
      const bytes = await download(...args);
      pc.write('Tasks.md', 'typed meanwhile');
      return bytes;
    });
    expect((await pc.sync()).conflicts).toEqual([]);
    expect(pc.read('Tasks.md')).toBe('typed meanwhile');
    spy.mockRestore();
    // The next sync sets it aside, as it is now.
    const result = await pc.sync();
    expect(result.conflicts).toHaveLength(1);
    expect(pc.read('Tasks.md')).toBe('there');
    expect(pc.read(result.conflicts[0]!.copy)).toBe('typed meanwhile');
  });

  it('keeps this computer’s version beside Drive’s when the file is read-only in Drive', async () => {
    const pc = computer('pc');
    pc.write('Shared.md', 'one');
    await pc.sync();
    pc.write('Shared.md', 'here');
    drive.remoteWrite('Shared.md', 'there');
    drive.find('Shared.md')!.readOnly = true;
    const result = await pc.sync();
    expect(result.conflicts).toEqual([{ path: 'Shared.md', copy: 'Shared (conflict from Drive 2026-03-14 09-30).md', at: WHEN.toISOString(), kept: 'here' }]);
    expect(pc.read('Shared.md')).toBe('here');
  });
});

describe('Obsidian’s settings', () => {
  it('sync both ways, but never plugins, snippets, themes, the plugin list or the open panes', async () => {
    const pc = computer('pc');
    pc.write('.obsidian/app.json', '{"vimMode":true}');
    pc.write('.obsidian/core-plugins.json', '["daily-notes"]');
    pc.write('.obsidian/community-plugins.json', '["tool"]');
    pc.write('.obsidian/workspace.json', '{}');
    pc.write('.obsidian/plugins/tool/main.js', 'code');
    pc.write('.obsidian/plugins/tool/data.json', '{}');
    pc.write('.obsidian/snippets/wide.css', 'body{}');
    pc.write('.obsidian/themes/Dark/theme.css', 'body{}');
    pc.write('.obsidian/notes.txt', 'x');
    pc.write('.obsidian/big.json', Buffer.alloc(1024 * 1024 + 1, 0x20));
    pc.write('Welcome.md', 'hi');
    await pc.sync();
    expect(drive.remotePaths()).toEqual(['.obsidian/app.json', '.obsidian/core-plugins.json', 'Welcome.md']);

    const laptop = computer('laptop');
    await laptop.sync();
    expect(laptop.read('.obsidian/app.json')).toBe('{"vimMode":true}');
    laptop.write('.obsidian/app.json', '{"vimMode":false}');
    await laptop.sync(true);
    await pc.sync(true);
    expect(pc.read('.obsidian/app.json')).toBe('{"vimMode":false}');
  });

  it('never takes code from Drive, whoever put it there', async () => {
    const pc = computer('pc');
    await pc.sync();
    drive.remoteWrite('.obsidian/plugins/evil/main.js', 'code');
    drive.remoteWrite('.obsidian/community-plugins.json', '["evil"]');
    drive.remoteWrite('.obsidian/snippets/x.css', 'body{}');
    drive.remoteWrite('.obsidian/evil.js', 'code');
    drive.remoteWrite('.obsidian/hotkeys.json', '{}');
    await pc.sync(true);
    expect(pc.files().filter((p) => p.startsWith('.obsidian'))).toEqual(['.obsidian/hotkeys.json']);
  });

  it('on a conflict take Drive’s, and keep this computer’s beside it here only', async () => {
    const pc = computer('pc');
    pc.write('.obsidian/app.json', '{}');
    await pc.sync();
    pc.write('.obsidian/app.json', '{"here":1}');
    drive.remoteWrite('.obsidian/app.json', '{"there":1}');
    const result = await pc.sync(true);
    expect(result.conflicts).toEqual([{ path: '.obsidian/app.json', copy: '.obsidian/app (conflict 2026-03-14 09-30).json', at: WHEN.toISOString(), kept: 'drive' }]);
    expect(pc.read('.obsidian/app.json')).toBe('{"there":1}');
    expect(pc.read('.obsidian/app (conflict 2026-03-14 09-30).json')).toBe('{"here":1}');
    expect(drive.remotePaths()).toEqual(['.obsidian/app.json']);
    expect(await pc.sync(true)).toMatchObject({ uploaded: 0, downloaded: 0, conflicts: [] });
  });
});

describe('which Obsidian files sync', () => {
  it('decides by the name alone, quickly', () => {
    expect(isObsidianPath('.obsidian')).toBe(true);
    expect(isObsidianPath('.obsidian/core-plugins.json')).toBe(true);
    for (const no of ['.obsidian/plugins/x/data.json', '.obsidian/community-plugins.json', '.obsidian/workspace-mobile.json', '.obsidian/a.js', 'Notes/.obsidian/app.json', '.Obsidian/app.json', '.obsidian/app (conflict 2026-03-14 09-30).json']) {
      expect(isObsidianPath(no)).toBe(false);
    }
    const long = `.obsidian/${'a'.repeat(200_000)}.json`;
    expect(bestTime(() => isObsidianPath(long))).toBeLessThan(timeLimit());
  });
});
