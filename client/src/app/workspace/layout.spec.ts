import { describe, expect, it } from 'vitest';
import {
  activate,
  activePath,
  closePane,
  closeTab,
  cycle,
  emptyLayout,
  keepOnly,
  MAX_SAVED_CHARS,
  MAX_TABS,
  moveTab,
  openTab,
  parseLayout,
  removePath,
  rename,
  serializeLayout,
  setRatio,
  show,
  split,
  type Layout,
} from './layout';

const tabs = (l: Layout, pane = 0) => l.panes[pane]!.tabs;
const A = 'Garden Journal/Beans.md';
const B = 'Garden Journal/Peas.md';
const C = 'Acme Co/Plan.md';

function three(): Layout {
  return openTab(openTab(show(emptyLayout(), A), B), C);
}

describe('opening notes in tabs', () => {
  it('shows a note in place of the one shown, as a click in the sidebar does', () => {
    const l = show(show(emptyLayout(), A), B);
    expect(tabs(l)).toEqual([B]);
    expect(activePath(l)).toBe(B);
  });

  it('opens a new tab after the one shown, or goes to the tab a note already has', () => {
    const l = three();
    expect(tabs(l)).toEqual([A, B, C]);
    expect(activePath(l)).toBe(C);
    const back = show(l, A);
    expect(tabs(back)).toEqual([A, B, C]);
    expect(activePath(back)).toBe(A);
    expect(tabs(openTab(back, A))).toEqual([A, B, C]);
  });

  it('keeps at most MAX_TABS, letting the far background tab go', () => {
    let l = show(emptyLayout(), 'n0.md');
    for (let i = 1; i <= MAX_TABS + 5; i++) l = openTab(l, `n${i}.md`);
    expect(tabs(l).length).toBe(MAX_TABS);
    expect(activePath(l)).toBe(`n${MAX_TABS + 5}.md`);
  });
});

describe('closing, cycling and reordering', () => {
  it('closes a tab and shows its neighbour', () => {
    const l = closeTab(three(), 0, 2);
    expect(tabs(l)).toEqual([A, B]);
    expect(activePath(l)).toBe(B);
    const first = closeTab(activate(three(), 0, 0), 0, 0);
    expect(activePath(first)).toBe(B);
    const empty = closeTab(show(emptyLayout(), A), 0, 0);
    expect(tabs(empty)).toEqual([]);
    expect(activePath(empty)).toBeNull();
  });

  it('keeps the shown tab when one before it closes', () => {
    const l = closeTab(three(), 0, 0);
    expect(activePath(l)).toBe(C);
  });

  it('cycles round the tabs both ways', () => {
    const l = three();
    expect(activePath(cycle(l, 1))).toBe(A);
    expect(activePath(cycle(l, -1))).toBe(B);
  });

  it('reorders tabs by dragging within a pane', () => {
    const l = moveTab(three(), { pane: 0, tab: 2 }, { pane: 0, index: 0 });
    expect(tabs(l)).toEqual([C, A, B]);
    expect(activePath(l)).toBe(C);
    const right = moveTab(three(), { pane: 0, tab: 0 }, { pane: 0, index: 3 });
    expect(tabs(right)).toEqual([B, C, A]);
  });
});

describe('split panes', () => {
  it('splits into a second pane showing the same note, and focuses it', () => {
    const l = split(three(), 'row');
    expect(l.panes.length).toBe(2);
    expect(tabs(l, 1)).toEqual([C]);
    expect(l.focus).toBe(1);
    expect(split(l, 'column').split).toBe('column');
    expect(split(l, 'column').panes.length).toBe(2);
  });

  it('opens notes in the focused pane only', () => {
    const l = show(split(three(), 'row'), A);
    expect(tabs(l, 0)).toEqual([A, B, C]);
    expect(tabs(l, 1)).toEqual([A]);
  });

  it('moves a tab to the other pane, closing a pane left empty', () => {
    const l = split(three(), 'row'); // pane 1: [C]
    const moved = moveTab(l, { pane: 0, tab: 0 }, { pane: 1, index: 0 });
    expect(tabs(moved, 0)).toEqual([B, C]);
    expect(tabs(moved, 1)).toEqual([A, C]);
    expect(moved.focus).toBe(1);
    const back = moveTab(moved, { pane: 1, tab: 0 }, { pane: 0, index: 0 });
    const last = moveTab(back, { pane: 1, tab: 0 }, { pane: 0, index: 9 });
    expect(last.panes.length).toBe(1);
    expect(tabs(last)).toEqual([A, B, C]);
  });

  it('closes a pane, keeping its tabs in the other one', () => {
    const l = openTab(split(three(), 'row'), 'Other.md');
    const closed = closePane(l, 1);
    expect(closed.panes.length).toBe(1);
    expect(tabs(closed)).toEqual([A, B, C, 'Other.md']);
    expect(activePath(closed)).toBe('Other.md');
    expect(closeTab(closeTab(l, 1, 1), 1, 0).panes.length).toBe(1);
  });

  it('keeps the divider within bounds', () => {
    expect(setRatio(emptyLayout(), 0).ratio).toBe(0.15);
    expect(setRatio(emptyLayout(), 2).ratio).toBe(0.85);
    expect(setRatio(emptyLayout(), Number.NaN).ratio).toBe(0.5);
  });
});

describe('when notes move or go', () => {
  it('follows a renamed note or folder in every pane', () => {
    const l = split(three(), 'row');
    const { layout, moved } = rename(l, 'Garden Journal', 'Garden');
    expect(tabs(layout)).toEqual(['Garden/Beans.md', 'Garden/Peas.md', C]);
    expect(moved).toEqual([
      [A, 'Garden/Beans.md'],
      [B, 'Garden/Peas.md'],
    ]);
    expect(rename(l, 'Garden', 'X').layout).toBe(l);
  });

  it('closes tabs of a deleted note or folder', () => {
    const l = removePath(three(), 'Garden Journal');
    expect(tabs(l)).toEqual([C]);
    expect(tabs(keepOnly(three(), (p) => p === B))).toEqual([B]);
  });
});

describe('saving and reading the layout', () => {
  it('reads back what it wrote', () => {
    const l = setRatio(split(three(), 'column'), 0.3);
    const back = parseLayout(serializeLayout(l))!;
    expect(back.panes.map((p) => p.tabs)).toEqual(l.panes.map((p) => p.tabs));
    expect(back.focus).toBe(1);
    expect(back.split).toBe('column');
    expect(back.ratio).toBe(0.3);
  });

  it('starts afresh from anything it did not write', () => {
    for (const raw of [null, '', 'not json', '42', '[]', '{}', '{"panes":[]}', '{"panes":[{"tabs":[1]}]}', '{"panes":[{"tabs":["a\\u0000"]}]}', '{"panes":[{},{},{}]}', 'x'.repeat(MAX_SAVED_CHARS + 1)]) {
      expect(parseLayout(raw)).toBeNull();
    }
  });

  it('repairs what is merely out of range', () => {
    const l = parseLayout('{"panes":[{"tabs":["a.md","a.md","b.md"],"active":7}],"focus":5,"ratio":-3,"split":"diagonal"}')!;
    expect(l.panes[0]!.tabs).toEqual(['a.md', 'b.md']);
    expect(l.panes[0]!.active).toBe(1);
    expect(l.focus).toBe(0);
    expect(l.ratio).toBe(0.15);
    expect(l.split).toBe('row');
  });
});
