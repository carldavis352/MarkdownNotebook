import { describe, expect, it } from 'vitest';
import type { NoteLayout } from '../api/notebook-api';
import { BLOCK_GAP, DEFAULT_BLOCK_HEIGHT, pinAll, placeBlocks, removeBlockAt, SURFACE_MARGIN, SURFACE_ORIGIN, surfaceExtent, withBox } from './layout';
import { LayoutSession } from './layout-session';

const box = (x: number, y: number, w = 400, h = 200) => ({ x, y, w, h, fontSize: 16 });

describe('placing blocks on the board', () => {
  it('stacks blocks without a box as a column', () => {
    const placed = placeBlocks(2, null);
    expect(placed.map((b) => [b.x, b.y, b.placed])).toEqual([
      [SURFACE_ORIGIN, SURFACE_ORIGIN, false],
      [SURFACE_ORIGIN, SURFACE_ORIGIN + DEFAULT_BLOCK_HEIGHT + BLOCK_GAP, false],
    ]);
  });

  it('puts a block without a box below every arranged one, and ignores boxes for blocks not there', () => {
    const layout: NoteLayout = { view: 'freeform', blocks: { '0': box(500, 40, 300, 600), '1': box(40, 40), '5': box(0, 5000) } };
    const placed = placeBlocks(3, layout);
    expect(placed[0]).toMatchObject({ x: 500, y: 40, placed: true });
    expect(placed[2]).toMatchObject({ x: SURFACE_ORIGIN, y: 640 + BLOCK_GAP, placed: false });
    expect(surfaceExtent(placed)).toEqual({ width: 800 + SURFACE_MARGIN, height: 640 + BLOCK_GAP + DEFAULT_BLOCK_HEIGHT + SURFACE_MARGIN });
  });

  it('pins what is drawn before a change, so moving one block moves only that one', () => {
    const empty: NoteLayout = { view: 'freeform', blocks: {} };
    const drawn = placeBlocks(2, empty);
    const moved = withBox(pinAll(empty, drawn), 1, { x: 600, y: 24 });
    const after = placeBlocks(2, moved);
    expect(after[0]).toMatchObject({ x: drawn[0]!.x, y: drawn[0]!.y });
    expect(after[1]).toMatchObject({ x: 600, y: 24 });
  });

  it('moves the boxes below a deleted block up a place, with their blocks', () => {
    const layout: NoteLayout = { view: 'freeform', blocks: { '0': box(1, 1), '1': box(2, 2), '2': box(3, 3) } };
    expect(removeBlockAt(layout, 1).blocks).toEqual({ '0': box(1, 1), '1': box(3, 3) });
  });
});

describe('the layout of an open note', () => {
  it('loads, saves once after a burst of changes, and takes what the server kept', async () => {
    const saved: NoteLayout[] = [];
    const api = {
      layout: async () => ({ view: 'freeform' as const, blocks: {} }),
      saveLayout: async (_p: string, l: NoteLayout) => {
        saved.push(l);
        return { ...l, blocks: {} };
      },
    };
    const session = new LayoutSession('Bed board.md', api, 5);
    await session.load();
    expect(session.layout().view).toBe('freeform');
    session.change(withBox(session.layout(), 0, { x: 10 }));
    session.change(withBox(session.layout(), 0, { x: 20 }));
    await new Promise((r) => setTimeout(r, 30));
    expect(saved).toHaveLength(1);
    expect(saved[0]!.blocks['0']!.x).toBe(20);
    expect(session.layout().blocks).toEqual({});
  });

  it('is a column when the layout can’t be read or saved', async () => {
    const session = new LayoutSession('x.md', {
      layout: async () => Promise.reject(new Error('offline')),
      saveLayout: async () => Promise.reject(new Error('offline')),
    });
    await session.load();
    expect(session.layout()).toEqual({ view: 'column', blocks: {} });
    session.change({ view: 'freeform', blocks: {} }, true);
    await session.flush();
    expect(session.layout().view).toBe('freeform');
  });
});
