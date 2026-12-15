import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isIgnored, watchFolder, type FolderWatcher } from '../src/live/watcher.js';
import { clearWriteRegistry, isOwnChange, registerGone, registerTree, registerWrite } from '../src/live/writeRegistry.js';
import { writeFileAtomic } from '../src/notes/atomicWrite.js';
import { createFolder, deleteFolder, moveFolder } from '../src/notes/folders.js';
import { createNote, moveNote, saveNote } from '../src/notes/notes.js';

let root: string;
let watcher: FolderWatcher | null = null;
let bursts: string[][] = [];

beforeEach(() => {
  clearWriteRegistry();
  root = join(mkdtempSync(join(tmpdir(), 'notebook-watch-')), 'Garden Journal');
  mkdirSync(join(root, 'Plans'), { recursive: true });
  mkdirSync(join(root, '.obsidian'));
  writeFileSync(join(root, 'Plans', 'Spring planting.md'), '# Spring\n');
  writeFileSync(join(root, 'Welcome.md'), '# Welcome\n');
  bursts = [];
});

afterEach(() => {
  watcher?.close();
  watcher = null;
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function start(mode: 'auto' | 'poll'): Promise<void> {
  return new Promise((ready) => {
    watcher = watchFolder(root, { onChange: (p) => bursts.push(p), debounceMs: 150, settleMs: 50, pollMs: 100, mode, onReady: ready, log: () => {} });
  });
}

/** Long enough for the watcher to settle, scan and report a change twice over (see `start`). */
const QUIET_MS = 600;
/** How long a change may take to be reported on a slow, busy machine before the test gives up. */
const PATIENCE_MS = 20_000;
const so = { timeout: 4 * PATIENCE_MS };

/**
 * Everything reported, once every path in `expected` has been and the watcher has then been quiet
 * for a while (so anything reported that should not have been is there too). It waits for the
 * watcher's own reports, not for a fixed time: a busy machine may take seconds to deliver them.
 */
async function reported(expected: string[]): Promise<string[]> {
  const all = () => new Set(bursts.flat());
  const deadline = Date.now() + PATIENCE_MS;
  while (!expected.every((p) => all().has(p)) && Date.now() < deadline) await wait(20);
  for (let last = -1; last !== bursts.length; ) {
    last = bursts.length;
    await wait(QUIET_MS);
  }
  return [...all()].sort();
}

/**
 * What was reported of the changes made so far, apart from a change made now from outside the app
 * (`Marker.md`). Once that has been reported, the watcher has looked at everything changed before
 * it, so "nothing" is an answer and not just a watcher that has not looked yet.
 */
async function reportedBeforeMarker(): Promise<string[]> {
  writeFileSync(join(root, 'Marker.md'), String(Date.now()));
  return (await reported(['Marker.md'])).filter((p) => p !== 'Marker.md');
}

describe('ignored paths', () => {
  it('skips dot-folders, dot-files and other programs’ temporary files', () => {
    for (const p of ['.git/index', '.obsidian/app.json', 'Plans/.Note.md.mn-tmp-1-2', '~$Report.docx', 'Plans/note.md~', 'x/download.TMP']) expect(isIgnored(p)).toBe(true);
    for (const p of ['Plans/Spring planting.md', 'attachments/photo.png', 'Notes~ish/a.md']) expect(isIgnored(p)).toBe(false);
  });
});

describe('the write registry', () => {
  it('knows a write by its bytes, and a move or delete by the exact paths of the files in it', () => {
    const file = join(root, 'Welcome.md');
    registerWrite(file, 'mine');
    const seen = (text: string, mtimeMs = 0) => ({ mtimeMs, read: () => Buffer.from(text) });
    expect(isOwnChange(file, seen('mine'))).toBe(true);
    expect(isOwnChange(file, seen('theirs'))).toBe(false);
    expect(isOwnChange(join(root, 'Other.md'), seen('mine'))).toBe(false);
    registerTree(join(root, 'Plans'), join(root, 'Plots'));
    expect(isOwnChange(join(root, 'Plans', 'Spring planting.md'), null)).toBe(true);
    expect(isOwnChange(join(root, 'Plots', 'Spring planting.md'), seen('moved here', Date.now() - 60_000))).toBe(true);
    // A file that wasn't there when the folder moved (a sync program's) is someone else's.
    expect(isOwnChange(join(root, 'Plans', 'Arrived meanwhile.md'), null)).toBe(false);
    expect(isOwnChange(join(root, 'Plots', 'Arrived meanwhile.md'), seen('new', 0))).toBe(false);
    // A file back where the app moved one away from: someone else's.
    expect(isOwnChange(join(root, 'Plans', 'Spring planting.md'), seen('back', Date.now() - 60_000))).toBe(false);
    // Written after the app moved it there: someone else's change.
    expect(isOwnChange(join(root, 'Plots', 'Spring planting.md'), seen('edited', Date.now() + 1000))).toBe(false);
    expect(isOwnChange(join(root, 'Plansx', 'a.md'), null)).toBe(false);
  });

  it('reports a file that reappears where the app just deleted one', () => {
    const file = join(root, 'A.md');
    registerGone(file);
    expect(isOwnChange(file, null)).toBe(true);
    // A sync program brings it back a moment later: someone else's change, whatever its time.
    expect(isOwnChange(file, { mtimeMs: 0, read: () => Buffer.from('back') })).toBe(false);
  });

  it('forgets a write after its time is up', async () => {
    const file = join(root, 'Welcome.md');
    registerWrite(file, 'mine', 20);
    await wait(40);
    expect(isOwnChange(file, { mtimeMs: 0, read: () => Buffer.from('mine') })).toBe(false);
  });
});

for (const mode of ['auto', 'poll'] as const) {
  describe(`watching (${mode === 'auto' ? 'the platform’s watch' : 'scanning'})`, () => {
    it('reports edits, new files, deletes and renames made outside the app, as notebook paths', so, async () => {
      await start(mode);
      if (mode === 'auto') expect(watcher!.mode).toBe('native');
      writeFileSync(join(root, 'Welcome.md'), '# Welcome back\n');
      writeFileSync(join(root, 'Plans', 'Seeds.md'), 'peas');
      rmSync(join(root, 'Plans', 'Spring planting.md'));
      expect(await reported(['Plans/Seeds.md', 'Plans/Spring planting.md', 'Welcome.md'])).toEqual(['Plans/Seeds.md', 'Plans/Spring planting.md', 'Welcome.md']);

      bursts = [];
      renameSync(join(root, 'Plans'), join(root, 'Plots'));
      expect(await reported(['Plans/Seeds.md', 'Plots/Seeds.md'])).toEqual(['Plans/Seeds.md', 'Plots/Seeds.md']);
    });

    it('reports a burst of rewrites, new folders and deletes once each, and nothing in dot-folders', so, async () => {
      await start(mode);
      for (let i = 0; i < 20; i++) writeFileSync(join(root, 'Welcome.md'), `# Welcome ${i}\n`);
      mkdirSync(join(root, 'New', 'Deep'), { recursive: true });
      writeFileSync(join(root, 'New', 'Deep', 'Idea.md'), 'idea');
      writeFileSync(join(root, '.obsidian', 'workspace.json'), '{}');
      writeFileSync(join(root, 'Plans', '.Hidden.md'), 'x');
      expect(await reported(['New/Deep/Idea.md', 'Welcome.md'])).toEqual(['New/Deep/Idea.md', 'Welcome.md']);
      expect(bursts.length).toBeLessThanOrEqual(2);

      bursts = [];
      rmSync(join(root, 'New'), { recursive: true });
      expect(await reported(['New/Deep/Idea.md'])).toEqual(['New/Deep/Idea.md']);
    });

    it('does not report the app’s own saves, moves, new folders and deletes', so, async () => {
      await start(mode);
      const note = createNote(root, 'Plans/Beans.md', 'beans');
      saveNote(root, 'Plans/Beans.md', 'more beans', note.hash);
      writeFileAtomic(join(root, 'Welcome.md'), '# Welcome, again\n');
      moveNote(root, 'Plans/Beans.md', 'Plans/Runner beans.md');
      createFolder(root, 'Herbs');
      createNote(root, 'Herbs/Basil.md', 'basil');
      moveFolder(root, 'Herbs', 'Kitchen herbs');
      deleteFolder(root, 'Kitchen herbs');
      expect(await reportedBeforeMarker()).toEqual([]);

      bursts = [];

      // An outside change right after one of the app's own is still reported, moved notes included.
      writeFileSync(join(root, 'Welcome.md'), 'changed in another editor');
      writeFileSync(join(root, 'Plans', 'Runner beans.md'), 'changed in another editor');
      expect(await reported(['Plans/Runner beans.md', 'Welcome.md'])).toEqual(['Plans/Runner beans.md', 'Welcome.md']);
    });
  });
}

describe('a notebook folder that comes and goes', () => {
  it('reports nothing while the folder is missing, and watches it again when it is back', so, async () => {
    await start('poll');
    const moved = `${root}-away`;
    renameSync(root, moved);
    await wait(500);
    expect(bursts).toEqual([]);
    renameSync(moved, root);
    await wait(2500);
    writeFileSync(join(root, 'Back.md'), 'back');
    expect(await reported(['Back.md'])).toContain('Back.md');
  });
});
