import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type Note } from '../api/notebook-api';
import { memoryDrafts, type DraftStore } from './drafts';
import { parseNote, replaceBlock } from '../blocks/blocks';
import { NoteSession, type SaveState } from './note-session';

const hash = (text: string): string => `h${text.length}:${text}`;

/** A pretend server holding one note. */
function server(initial: string) {
  const disk = { content: initial };
  const saves: { content: string; baseHash: string }[] = [];
  const api = {
    save: vi.fn(async (path: string, content: string, baseHash: string): Promise<Note> => {
      saves.push({ content, baseHash });
      if (baseHash !== hash(disk.content) && content !== disk.content) throw new ApiError('changed', 409, 'CONFLICT', { hash: hash(disk.content) });
      disk.content = content;
      return { path, content, hash: hash(content), modifiedMs: 1 };
    }),
    read: vi.fn(async (path: string): Promise<Note> => ({ path, content: disk.content, hash: hash(disk.content), modifiedMs: 2 })),
  };
  return { disk, saves, api };
}

function open(initial = '# Soup\n', drafts?: DraftStore, autoSave = () => true) {
  const s = server(initial);
  const states: SaveState[] = [];
  const replaced: string[] = [];
  const note: Note = { path: 'Recipes/Soup.md', content: initial, hash: hash(initial), modifiedMs: 0 };
  const session = new NoteSession(note, s.api, { state: (st) => states.push(st), replaced: (t) => replaced.push(t) }, 500, drafts, autoSave);
  return { ...s, session, states, replaced };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('saving a note', () => {
  it('saves once typing stops, with the hash of what it replaces', async () => {
    const t = open();
    t.session.edit('# Soup\nServes');
    t.session.edit('# Soup\nServes 4');
    expect(t.session.state).toBe('unsaved');
    await vi.advanceTimersByTimeAsync(499);
    expect(t.saves).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.saves).toEqual([{ content: '# Soup\nServes 4', baseHash: hash('# Soup\n') }]);
    expect(t.session.state).toBe('saved');
    expect(t.disk.content).toBe('# Soup\nServes 4');
  });

  it('saves at once on request, and chains the next save to the new hash', async () => {
    const t = open();
    t.session.edit('a');
    await t.session.saveNow();
    t.session.edit('ab');
    await t.session.saveNow();
    expect(t.saves.map((s) => s.baseHash)).toEqual([hash('# Soup\n'), hash('a')]);
    expect(t.session.dirty).toBe(false);
  });

  it('does not save when nothing changed', async () => {
    const t = open();
    t.session.edit('# Soup\n');
    await t.session.flush();
    expect(t.saves).toHaveLength(0);
  });

  it('stops on a conflict until told what to do', async () => {
    const t = open();
    t.disk.content = '# Soup\nEdited elsewhere\n';
    t.session.edit('# Soup\nMine\n');
    await t.session.saveNow();
    expect(t.session.state).toBe('conflict');
    t.session.edit('# Soup\nMine, more\n');
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.saves).toHaveLength(1);
    expect(t.disk.content).toBe('# Soup\nEdited elsewhere\n');

    await t.session.keepMine();
    expect(t.disk.content).toBe('# Soup\nMine, more\n');
    expect(t.session.state).toBe('saved');
  });

  it('can drop its edits and show the file instead', async () => {
    const t = open();
    t.disk.content = 'theirs';
    t.session.edit('mine');
    await t.session.saveNow();
    await t.session.reload();
    expect(t.replaced).toEqual(['theirs']);
    expect(t.session.text).toBe('theirs');
    expect(t.session.state).toBe('saved');
  });

  it('retries after a failed save', async () => {
    const t = open();
    t.api.save.mockRejectedValueOnce(new ApiError('The Markdown Notebook server does not answer. Is it running?', 0, 'OFFLINE'));
    t.session.edit('# Soup\nServes 4');
    await vi.advanceTimersByTimeAsync(500);
    expect(t.session.state).toBe('error');
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.session.state).toBe('saved');
    expect(t.disk.content).toBe('# Soup\nServes 4');
  });

  it('follows a rename', async () => {
    const t = open();
    t.session.moved('Recipes/Tomato soup.md');
    t.session.edit('x');
    await t.session.saveNow();
    expect(t.api.save.mock.calls[0]![0]).toBe('Recipes/Tomato soup.md');
  });

  /** A save held back by the server until `answer` is called, while another tab renames the note. */
  function slowSave(t: ReturnType<typeof open>) {
    let answer = (): void => undefined;
    let renamed = false;
    const real = t.api.save.getMockImplementation()!;
    t.api.save.mockImplementationOnce(
      (path, content, baseHash) =>
        new Promise<Note>((done, fail) => {
          answer = () => (renamed && path === 'Recipes/Soup.md' ? fail(new ApiError('Not found', 404, 'NOT_FOUND')) : real(path, content, baseHash).then(done, fail));
        }),
    );
    return {
      answer: () => answer(),
      rename: () => {
        renamed = true;
        t.session.moved('Recipes/Tomato soup.md');
      },
    };
  }

  it('follows a rename made in another tab while a save is on its way, saved before the rename', async () => {
    const t = open();
    const slow = slowSave(t);
    t.session.edit('# Soup\nServes 4');
    const saving = t.session.saveNow();
    slow.answer(); // saved at the old name first …
    slow.rename(); // … then the other tab's rename is heard here before the answer
    await saving;
    expect(t.session.path).toBe('Recipes/Tomato soup.md');
    t.session.edit('# Soup\nServes 6');
    await t.session.saveNow();
    expect(t.api.save.mock.calls[1]![0]).toBe('Recipes/Tomato soup.md');
    expect(t.session.state).toBe('saved');
  });

  it('follows a rename made in another tab while a save is on its way, renamed before the save', async () => {
    const t = open();
    const slow = slowSave(t);
    t.session.edit('# Soup\nServes 4');
    const saving = t.session.saveNow();
    slow.rename();
    slow.answer(); // the old name is gone by the time the save arrives
    await saving;
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.session.state).toBe('saved');
    expect(t.api.save.mock.calls.at(-1)![0]).toBe('Recipes/Tomato soup.md');
    expect(t.disk.content).toBe('# Soup\nServes 4');
  });

  it('follows a rename made in another tab while it looks for changes on disk', async () => {
    const t = open();
    t.api.read.mockImplementationOnce(async () => {
      t.session.moved('Recipes/Tomato soup.md'); // renamed while the old path was read
      throw new ApiError('Not found', 404, 'NOT_FOUND');
    });
    await t.session.check();
    expect(t.session.state).toBe('saved');
    expect(t.api.read.mock.calls.at(-1)![0]).toBe('Recipes/Tomato soup.md');
  });
});

describe('a change on disk', () => {
  it('shows the new text when nothing is unsaved', async () => {
    const t = open();
    t.disk.content = '# Soup\nFrom the other computer\n';
    await t.session.check();
    expect(t.replaced).toEqual(['# Soup\nFrom the other computer\n']);
    expect(t.session.state).toBe('saved');
    expect(t.session.dirty).toBe(false);
  });

  it('does nothing when the file is what this page last saved', async () => {
    const t = open();
    t.session.edit('mine');
    await t.session.saveNow();
    await t.session.check();
    expect(t.replaced).toEqual([]);
    expect(t.session.state).toBe('saved');
  });

  it('stops with a conflict at once when there are unsaved edits, and saves nothing', async () => {
    const t = open();
    t.session.edit('# Soup\nMine\n');
    t.disk.content = 'theirs';
    await t.session.check();
    expect(t.session.state).toBe('conflict');
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.saves).toHaveLength(0);
    await t.session.keepMine();
    expect(t.disk.content).toBe('# Soup\nMine\n');
  });

  it('says so when the note is deleted', async () => {
    const t = open();
    t.api.read.mockRejectedValueOnce(new ApiError('gone', 404, 'NOT_FOUND'));
    await t.session.check();
    expect(t.session.state).toBe('gone');
  });
});

describe('drafts', () => {
  it('keeps unsaved text in the browser until it is saved', async () => {
    const drafts = memoryDrafts();
    const t = open('# Soup\n', drafts);
    t.session.edit('# Soup\nServes 4');
    await vi.advanceTimersByTimeAsync(300);
    expect(drafts.get('Recipes/Soup.md')).toMatchObject({ text: '# Soup\nServes 4', baseHash: hash('# Soup\n') });
    await vi.advanceTimersByTimeAsync(300);
    expect(t.session.state).toBe('saved');
    expect(drafts.all.size).toBe(0);
  });

  it('puts a draft back after a reload, and saves it only when the person says so', async () => {
    const drafts = memoryDrafts();
    drafts.set('Recipes/Soup.md', { text: '# Soup\nTyped before the reload', baseHash: hash('# Soup\n'), savedAt: 1 });
    const t = open('# Soup\n', drafts);
    expect(t.session.restoreDraft()).toBe(true);
    expect(t.replaced).toEqual(['# Soup\nTyped before the reload']);
    // Even over the very file it was typed on: that file may since be another note of the same name.
    expect(t.session.state).toBe('conflict');
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.saves).toHaveLength(0);
    await t.session.keepMine();
    expect(t.disk.content).toBe('# Soup\nTyped before the reload');
    expect(drafts.all.size).toBe(0);
  });

  it('puts a draft back as a conflict when the file changed since', async () => {
    const drafts = memoryDrafts();
    drafts.set('Recipes/Soup.md', { text: 'draft', baseHash: hash('older text'), savedAt: 1 });
    const t = open('# Soup\n', drafts);
    t.session.restoreDraft();
    expect(t.session.state).toBe('conflict');
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.saves).toHaveLength(0);
    await t.session.reload();
    expect(t.session.text).toBe('# Soup\n');
    expect(drafts.all.size).toBe(0);
  });

  it('drops a draft that matches the file', () => {
    const drafts = memoryDrafts();
    drafts.set('Recipes/Soup.md', { text: '# Soup\n', baseHash: 'x', savedAt: 1 });
    const t = open('# Soup\n', drafts);
    expect(t.session.restoreDraft()).toBe(false);
    expect(drafts.all.size).toBe(0);
  });

  it('moves a draft with its note', async () => {
    const drafts = memoryDrafts();
    const t = open('# Soup\n', drafts);
    t.session.edit('typed');
    t.session.writeDraft();
    t.session.moved('Recipes/Tomato soup.md');
    expect([...drafts.all.keys()]).toEqual(['Recipes/Tomato soup.md']);
  });
});

describe('with Auto-save off', () => {
  it('waits for Save, keeping the typing as a draft meanwhile', async () => {
    const drafts = memoryDrafts();
    const t = open('# Soup\n', drafts, () => false);
    t.session.edit('# Soup\nServes 4');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.saves).toHaveLength(0);
    expect(t.session.state).toBe('unsaved');
    expect(drafts.get('Recipes/Soup.md')?.text).toBe('# Soup\nServes 4');
    await t.session.saveNow();
    expect(t.disk.content).toBe('# Soup\nServes 4');
    expect(drafts.get('Recipes/Soup.md')).toBeNull();
  });

  it('saves while typing again as soon as it is turned on', async () => {
    let auto = false;
    const t = open('# Soup\n', undefined, () => auto);
    t.session.edit('a');
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.saves).toHaveLength(0);
    auto = true;
    t.session.edit('ab');
    await vi.advanceTimersByTimeAsync(500);
    expect(t.disk.content).toBe('ab');
  });

  it('does not try a failed save again by itself', async () => {
    const t = open('# Soup\n', undefined, () => false);
    t.api.save.mockRejectedValueOnce(new Error('offline'));
    t.session.edit('a');
    await t.session.saveNow();
    expect(t.session.state).toBe('error');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.api.save).toHaveBeenCalledTimes(1);
  });

  it('discards the typing: the note is as last saved', async () => {
    const drafts = memoryDrafts();
    const t = open('# Soup\n', drafts, () => false);
    t.session.edit('# Soup\nOops');
    await vi.advanceTimersByTimeAsync(300);
    t.session.discard();
    expect(t.session.text).toBe('# Soup\n');
    expect(t.session.dirty).toBe(false);
    expect(t.replaced.at(-1)).toBe('# Soup\n');
    expect(drafts.get('Recipes/Soup.md')).toBeNull();
    expect(t.saves).toHaveLength(0);
  });
});

describe('replacing the text with a saved version', () => {
  it('shows it and saves it at once, even with Auto-save off', async () => {
    const t = open('# Soup\nv2\n', undefined, () => false);
    expect(await t.session.replaceAndSave('# Soup\nv1\n')).toBe(true);
    expect(t.replaced.at(-1)).toBe('# Soup\nv1\n');
    expect(t.disk.content).toBe('# Soup\nv1\n');
  });

  it('is stopped, like typing, when the file changed elsewhere', async () => {
    const t = open('# Soup\nv2\n');
    t.disk.content = '# Soup\nchanged in another program\n';
    expect(await t.session.replaceAndSave('# Soup\nv1\n')).toBe(false);
    expect(t.session.state).toBe('conflict');
    expect(t.disk.content).toBe('# Soup\nchanged in another program\n');
  });
});


describe('saving block by block (the Blocks view)', () => {
  const NOTE = 'North\n\n<!-- block 2 -->\n\nSouth\n';

  /** A pretend server that also saves one block, checked against that block alone. */
  function blocks(initial = NOTE) {
    const s = server(initial);
    const blockSaves: { index: number; content: string; base: string }[] = [];
    const api = {
      ...s.api,
      saveBlock: vi.fn(async (path: string, index: number, content: string, base: string): Promise<Note> => {
        blockSaves.push({ index, content, base });
        const parts = parseNote(s.disk.content).blocks;
        const block = parts[index];
        if (block?.content !== content && block?.content !== base) throw new ApiError('changed', 409, 'CONFLICT', { hash: hash(s.disk.content) });
        s.disk.content = replaceBlock(s.disk.content, index, content);
        return { path, content: s.disk.content, hash: hash(s.disk.content), modifiedMs: 3 };
      }),
    };
    const states: SaveState[] = [];
    const replaced: string[] = [];
    const merged: string[] = [];
    const note: Note = { path: 'Plans/Beds.md', content: initial, hash: hash(initial), modifiedMs: 0 };
    const session = new NoteSession(note, api, { state: (st) => states.push(st), replaced: (t) => replaced.push(t), merged: (t) => merged.push(t) }, 500, undefined, () => true, () => true);
    return { ...s, api, blockSaves, session, states, replaced, merged };
  }
  const outside = (t: { disk: { content: string } }, text: string) => (t.disk.content = text);

  it('saves an edit to one block as that block, against its own text', async () => {
    const t = blocks();
    t.session.edit(NOTE.replace('North', 'North bed'));
    await t.session.saveNow();
    expect(t.blockSaves).toEqual([{ index: 0, content: 'North bed', base: 'North' }]);
    expect(t.saves).toHaveLength(0);
    expect(t.disk.content).toBe(NOTE.replace('North', 'North bed'));
    expect(t.session.state).toBe('saved');
  });

  it('keeps a change made elsewhere to another block, and merges it in without a conflict', async () => {
    const t = blocks();
    outside(t, NOTE.replace('South', 'South (sown)'));
    t.session.edit(NOTE.replace('North', 'North bed'));
    await t.session.saveNow();
    expect(t.session.state).toBe('saved');
    expect(t.disk.content).toBe('North bed\n\n<!-- block 2 -->\n\nSouth (sown)\n');
    expect(t.session.text).toBe(t.disk.content);
    expect(t.merged).toEqual([t.disk.content]);
    expect(t.replaced).toEqual([]);
  });

  it('keeps typing done while the save was on its way', async () => {
    const t = blocks();
    outside(t, NOTE.replace('South', 'South (sown)'));
    t.session.edit(NOTE.replace('North', 'North b'));
    const saving = t.session.saveNow();
    t.session.edit(NOTE.replace('North', 'North bed'));
    await saving;
    expect(t.session.text).toBe('North bed\n\n<!-- block 2 -->\n\nSouth (sown)\n');
    expect(t.session.state).toBe('unsaved');
    await vi.advanceTimersByTimeAsync(500);
    expect(t.disk.content).toBe('North bed\n\n<!-- block 2 -->\n\nSouth (sown)\n');
    expect(t.session.state).toBe('saved');
  });

  it('is a conflict when the same block changed elsewhere, and keep mine writes the whole text', async () => {
    const t = blocks();
    outside(t, NOTE.replace('North', 'North (theirs)'));
    t.session.edit(NOTE.replace('North', 'North (mine)'));
    await t.session.saveNow();
    expect(t.session.state).toBe('conflict');
    expect(t.disk.content).toContain('North (theirs)');
    await t.session.keepMine();
    expect(t.saves).toHaveLength(1);
    expect(t.disk.content).toBe(NOTE.replace('North', 'North (mine)'));
    expect(t.session.state).toBe('saved');
  });

  it('keeps the open edit when another block changes on disk, and saves it on top', async () => {
    const t = blocks();
    t.session.edit(NOTE.replace('South', 'South bed'));
    outside(t, NOTE.replace('North', 'North (from an AI assistant)'));
    await t.session.check();
    expect(t.session.state).toBe('unsaved');
    expect(t.session.text).toBe('North (from an AI assistant)\n\n<!-- block 2 -->\n\nSouth bed\n');
    expect(t.merged).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(t.disk.content).toBe('North (from an AI assistant)\n\n<!-- block 2 -->\n\nSouth bed\n');
  });

  it('shows a change on disk without closing editors when nothing is unsaved', async () => {
    const t = blocks();
    outside(t, `${NOTE}\n\n<!-- block 3 -->\n\nAdded elsewhere\n`);
    await t.session.check();
    expect(t.session.state).toBe('saved');
    expect(t.merged).toEqual([t.disk.content]);
    expect(t.replaced).toEqual([]);
  });

  it('stops with a conflict when the block being edited changed on disk', async () => {
    const t = blocks();
    t.session.edit(NOTE.replace('South', 'South bed'));
    outside(t, NOTE.replace('South', 'South (theirs)'));
    await t.session.check();
    expect(t.session.state).toBe('conflict');
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.disk.content).toContain('South (theirs)');
  });

  it('saves the whole note, against the whole file, when more than one block changed', async () => {
    const t = blocks();
    t.session.edit('North bed\n\n<!-- block 2 -->\n\nSouth bed\n');
    await t.session.saveNow();
    expect(t.blockSaves).toHaveLength(0);
    expect(t.saves).toHaveLength(1);
  });

  it('saves the whole note outside the Blocks view', async () => {
    const s = server(NOTE);
    const saveBlock = vi.fn();
    const note: Note = { path: 'Plans/Beds.md', content: NOTE, hash: hash(NOTE), modifiedMs: 0 };
    const session = new NoteSession(note, { ...s.api, saveBlock }, { state: () => undefined, replaced: () => undefined }, 500, undefined, () => true, () => false);
    session.edit(NOTE.replace('North', 'North bed'));
    await session.saveNow();
    expect(saveBlock).not.toHaveBeenCalled();
    expect(s.saves).toHaveLength(1);
  });
});
