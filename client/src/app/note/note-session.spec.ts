import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type Note } from '../api/notebook-api';
import { memoryDrafts, type DraftStore } from './drafts';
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

describe('carrying on with held typing', () => {
  it('shows it unsaved again, over the file it was typed over, and keeps it as a draft', async () => {
    const drafts = memoryDrafts();
    const t = open('# Soup\n', drafts, () => false);
    expect(t.session.baseHash).toBe(hash('# Soup\n'));
    t.session.resume('# Soup\nServes 4');
    expect(t.session.state).toBe('unsaved');
    expect(t.replaced.at(-1)).toBe('# Soup\nServes 4');
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.saves).toHaveLength(0);
    expect(drafts.get('Recipes/Soup.md')?.text).toBe('# Soup\nServes 4');
    await t.session.saveNow();
    expect(t.disk.content).toBe('# Soup\nServes 4');
  });
});
