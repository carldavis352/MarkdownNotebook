import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type Note, type Version } from '../api/notebook-api';
import { VersionSteps } from './version-steps';

const PATH = 'Recipes/Soup.md';

/** A pretend server with a note and its history (newest version first). */
function server(texts: string[], disk = texts[0]!) {
  const state = { disk, texts: [...texts], saves: 0 };
  const list = (): Version[] => state.texts.map((_, i) => ({ id: `v${state.texts.length - i}`, date: '2026-03-14T09:00:00Z', path: PATH, status: 'M' }));
  const textOf = (id: string): string => state.texts[state.texts.length - Number(id.slice(1))]!;
  const api = {
    versions: vi.fn(async () => ({ versions: list() })),
    version: vi.fn(async (id: string) => ({ content: textOf(id) })),
    read: vi.fn(async (): Promise<Note> => ({ path: PATH, content: state.disk, hash: 'h', modifiedMs: 0 })),
    saveVersion: vi.fn(async () => {
      state.saves++;
      if (state.disk === state.texts[0]) return { saved: false };
      state.texts.unshift(state.disk);
      return { saved: true };
    }),
  };
  /** Writes as the note session would: the text becomes the file. */
  const write = vi.fn(async (text: string) => {
    state.disk = text;
    return true;
  });
  return { state, api, write };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('stepping through saved versions', () => {
  it('steps back and forward through the versions, writing each', async () => {
    const t = server(['three', 'two', 'one']);
    const steps = new VersionSteps(t.api);
    await steps.load(PATH);
    expect(steps.canUndo()).toBe(true);
    expect(steps.canRedo()).toBe(false);
    expect(await steps.step(1, t.write)).toBe(true);
    expect(t.state.disk).toBe('two');
    expect(await steps.step(1, t.write)).toBe(true);
    expect(t.state.disk).toBe('one');
    expect(steps.canUndo()).toBe(false);
    expect(await steps.step(1, t.write)).toBe(false);
    expect(await steps.step(-1, t.write)).toBe(true);
    expect(await steps.step(-1, t.write)).toBe(true);
    expect(t.state.disk).toBe('three');
    expect(steps.canRedo()).toBe(false);
    // The list was read once: each step's own save does not move the places in it.
    expect(t.api.versions).toHaveBeenCalledTimes(1);
  });

  it('keeps the note as it is as a version first, when it changed since the newest', async () => {
    const t = server(['two', 'one'], 'three, not saved as a version yet');
    const steps = new VersionSteps(t.api);
    await steps.load(PATH);
    expect(steps.canUndo()).toBe(true);
    expect(await steps.step(1, t.write)).toBe(true);
    expect(t.api.saveVersion).toHaveBeenCalledTimes(1);
    expect(t.state.disk).toBe('two');
    expect(await steps.step(-1, t.write)).toBe(true);
    expect(t.state.disk).toBe('three, not saved as a version yet');
  });

  it('does not move when the write is refused (the file changed elsewhere)', async () => {
    const t = server(['two', 'one']);
    const steps = new VersionSteps(t.api);
    await steps.load(PATH);
    expect(await steps.step(1, async () => false)).toBe(false);
    expect(steps.canRedo()).toBe(false);
    expect(steps.canUndo()).toBe(true);
  });

  it('starts again from the note as it is after another change', async () => {
    const t = server(['two', 'one']);
    const steps = new VersionSteps(t.api, 1000);
    await steps.load(PATH);
    await steps.step(1, t.write);
    steps.reset();
    expect(steps.canUndo()).toBe(false);
    expect(steps.canRedo()).toBe(false);
    t.state.disk = 'typed';
    await vi.advanceTimersByTimeAsync(1000);
    expect(steps.canUndo()).toBe(true);
    expect(steps.canRedo()).toBe(false);
    expect(t.api.versions).toHaveBeenCalledTimes(2);
  });

  it('has nothing to step through without a history', async () => {
    const t = server(['one']);
    t.api.versions.mockRejectedValue(new ApiError('Version history is off.', 409, 'NO_HISTORY'));
    const steps = new VersionSteps(t.api);
    await steps.load(PATH);
    expect(steps.canUndo()).toBe(false);
    expect(await steps.step(1, t.write)).toBe(false);
    expect(t.write).not.toHaveBeenCalled();
  });

  it('only one version, which is the note: nothing to go back to', async () => {
    const t = server(['one']);
    const steps = new VersionSteps(t.api);
    await steps.load(PATH);
    expect(steps.canUndo()).toBe(false);
  });
});
