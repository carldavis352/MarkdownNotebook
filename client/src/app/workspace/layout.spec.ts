import { describe, expect, it } from 'vitest';
import {
  activate,
  activePath,
  closeTab,
  cycle,
  dropBeside,
  dropInto,
  emptyLayout,
  keepOnly,
  MAX_PANES,
  MAX_SAVED_CHARS,
  MAX_TABS,
  moveTab,
  openTab,
  parseLayout,
  removePath,
  rename,
  resize,
  serializeLayout,
  show,
  split,
  type Layout,
} from './layout';

const tabs = (l: Layout, pane = 0) => l.panes[pane]!.tabs.map((t) => t.path);
const ids = (l: Layout, pane = 0) => l.panes[pane]!.tabs.map((t) => t.id);
const A = 'Garden Journal/Beans.md';
const B = 'Garden Journal/Peas.md';
const C = 'Acme Co/Plan.md';

function three(): Layout {
  return openTab(openTab(show(emptyLayout(), A), B), C);
}

describe('opening notes in tabs', () => {
  it('starts with one empty tab, and shows a note in the tab in front, as a click in the sidebar does', () => {
    expect(tabs(emptyLayout())).toEqual([null]);
    const l = show(show(emptyLayout(), A), B);
    expect(tabs(l)).toEqual([B]);
    expect(activePath(l)).toBe(B);
  });

  it('opens a new tab after the one in front, or goes to the tab a note already has', () => {
    const l = three();
    expect(tabs(l)).toEqual([A, B, C]);
    expect(activePath(l)).toBe(C);
    const back = show(l, A);
    expect(tabs(back)).toEqual([A, B, C]);
    expect(activePath(back)).toBe(A);
    expect(tabs(openTab(back, A))).toEqual([A, B, C]);
  });

  it('opens an empty tab with ＋, and fills it with the next note opened', () => {
    const l = openTab(show(emptyLayout(), A));
    expect(tabs(l)).toEqual([A, null]);
    expect(activePath(l)).toBeNull();
    expect(tabs(show(l, B))).toEqual([A, B]);
    expect(tabs(openTab(l, B))).toEqual([A, B]);
  });

  it('keeps each tab’s id while it shows other notes, so its view is kept', () => {
    const l = three();
    const before = ids(l);
    expect(ids(show(activate(l, 0, 1), C))).toEqual(before);
    expect(new Set(before).size).toBe(3);
  });

  it('keeps at most MAX_TABS, letting the far background tab go', () => {
    let l = show(emptyLayout(), 'n0.md');
    for (let i = 1; i <= MAX_TABS + 5; i++) l = openTab(l, `n${i}.md`);
    expect(tabs(l).length).toBe(MAX_TABS);
    expect(activePath(l)).toBe(`n${MAX_TABS + 5}.md`);
  });
});

describe('closing, cycling and reordering', () => {
  it('closes a tab and shows its neighbour; the last tab leaves an empty one', () => {
    const l = closeTab(three(), 0, 2);
    expect(tabs(l)).toEqual([A, B]);
    expect(activePath(l)).toBe(B);
    const last = closeTab(show(emptyLayout(), A), 0, 0);
    expect(tabs(last)).toEqual([null]);
  });

  it('goes round the tabs', () => {
    expect(activePath(cycle(three(), 1))).toBe(A);
    expect(activePath(cycle(three(), -1))).toBe(B);
  });

  it('reorders a tab within its pane', () => {
    const l = moveTab(three(), { pane: 0, tab: 2 }, { pane: 0, index: 0 });
    expect(tabs(l)).toEqual([C, A, B]);
    expect(activePath(l)).toBe(C);
  });
});

describe('panes side by side', () => {
  it('splits to the right, showing the same note, up to MAX_PANES', () => {
    let l = split(three());
    expect(l.panes.length).toBe(2);
    expect(tabs(l, 1)).toEqual([C]);
    expect(l.focus).toBe(1);
    expect(l.panes.map((p) => p.grow)).toEqual([0.5, 0.5]);
    for (let i = 0; i < 5; i++) l = split(l);
    expect(l.panes.length).toBe(MAX_PANES);
  });

  it('closes a pane when its last tab closes, giving its width to the pane on its left', () => {
    const l = closeTab(split(three()), 1, 0);
    expect(l.panes.length).toBe(1);
    expect(l.panes[0]!.grow).toBe(1);
    expect(l.focus).toBe(0);
  });

  it('moves a tab to another pane’s strip, closing a pane left empty', () => {
    const two = split(three());
    const moved = moveTab(two, { pane: 0, tab: 0 }, { pane: 1, index: 0 });
    expect(tabs(moved, 0)).toEqual([B, C]);
    expect(tabs(moved, 1)).toEqual([A, C]);
    expect(moved.focus).toBe(1);
    const back = moveTab(moved, { pane: 1, tab: 0 }, { pane: 0, index: 2 });
    expect(tabs(back, 0)).toEqual([B, C, A]);
    // The other pane already shows C: its own tab comes to the front.
    const same = moveTab(two, { pane: 0, tab: 2 }, { pane: 1, index: 0 });
    expect(tabs(same, 0)).toEqual([A, B]);
    expect(tabs(same, 1)).toEqual([C]);
    const emptied = moveTab(split(show(emptyLayout(), A)), { pane: 1, tab: 0 }, { pane: 0, index: 1 });
    expect(emptied.panes.length).toBe(1);
    expect(emptied.focus).toBe(0);
  });

  it('opens a note dragged to a pane’s edge in a new pane on that side', () => {
    const l = dropBeside(three(), { path: B }, 0, 'left');
    expect(l.panes.map((p) => p.tabs.map((t) => t.path))).toEqual([[B], [A, B, C]]);
    expect(l.focus).toBe(0);
    expect(l.panes.map((p) => p.grow)).toEqual([0.5, 0.5]);
  });

  it('moves a tab dragged to a pane’s edge into a new pane, keeping its id', () => {
    const l = three();
    const id = l.panes[0]!.tabs[0]!.id;
    const moved = dropBeside(l, { tab: { pane: 0, tab: 0 } }, 0, 'right');
    expect(tabs(moved, 0)).toEqual([B, C]);
    expect(moved.panes[1]!.tabs.map((t) => [t.id, t.path])).toEqual([[id, A]]);
    // A pane's only tab dropped on its own edge stays put.
    const solo = show(emptyLayout(), A);
    expect(dropBeside(solo, { tab: { pane: 0, tab: 0 } }, 0, 'right')).toBe(solo);
  });

  it('drops into the pane instead once there are MAX_PANES', () => {
    let l = show(emptyLayout(), A);
    for (let i = 1; i < MAX_PANES; i++) l = split(l);
    const dropped = dropBeside(l, { path: C }, 0, 'left');
    expect(dropped.panes.length).toBe(MAX_PANES);
    expect(tabs(dropped, 0)).toEqual([C]);
  });

  it('opens a note dropped on a strip in a new tab there, or in the tab in front of a pane', () => {
    const l = split(three());
    expect(tabs(dropInto(l, { path: A }, 1, 0), 1)).toEqual([A, C]);
    expect(tabs(dropInto(l, { path: A }, 1), 1)).toEqual([A]);
    expect(dropInto(l, { path: A }, 1).focus).toBe(1);
  });

  it('resizes two neighbouring panes, keeping their total', () => {
    const l = resize(split(split(three())), 1, 0.25);
    expect(l.panes.map((p) => p.grow)).toEqual([0.1875, 0.5625, 0.25]);
    expect(resize(l, 0, 0.5)).toBe(l);
  });
});

describe('when notes move or go', () => {
  it('follows a renamed note or folder, without two tabs for one note', () => {
    const { layout, moved } = rename(three(), 'Garden Journal', 'Garden');
    expect(tabs(layout)).toEqual(['Garden/Beans.md', 'Garden/Peas.md', C]);
    expect(moved).toEqual([
      [A, 'Garden/Beans.md'],
      [B, 'Garden/Peas.md'],
    ]);
    expect(tabs(rename(three(), A, B).layout)).toEqual([B, C]);
  });

  it('closes tabs of deleted notes and folders', () => {
    expect(tabs(removePath(three(), 'Garden Journal'))).toEqual([C]);
    expect(tabs(keepOnly(three(), (p) => p === A))).toEqual([A]);
    expect(tabs(keepOnly(openTab(show(emptyLayout(), A)), () => false))).toEqual([null]);
  });
});

describe('remembering the layout', () => {
  it('reads back what it saved', () => {
    const l = openTab(split(three()));
    const back = parseLayout(serializeLayout(l))!;
    expect(back.panes.map((p) => p.tabs.map((t) => t.path))).toEqual([
      [A, B, C],
      [C, null],
    ]);
    expect(back.focus).toBe(1);
    expect(back.panes.map((p) => p.grow)).toEqual([0.5, 0.5]);
  });

  it('reads the earlier two-pane layout', () => {
    const old = JSON.stringify({ panes: [{ tabs: [A], active: 0 }, { tabs: [B, C], active: 1 }], focus: 1, split: 'row', ratio: 0.3 });
    const back = parseLayout(old)!;
    expect(back.panes.map((p) => p.grow)).toEqual([0.3, 0.7]);
    expect(activePath(back)).toBe(C);
  });

  it('refuses anything else', () => {
    for (const bad of [null, '', 'x', '[]', '{}', JSON.stringify({ panes: [] }), JSON.stringify({ panes: [{ tabs: [1] }] }), JSON.stringify({ panes: Array(MAX_PANES + 1).fill({ tabs: [] }) }), 'x'.repeat(MAX_SAVED_CHARS + 1)]) {
      expect(parseLayout(bad)).toBeNull();
    }
    expect(parseLayout(JSON.stringify({ panes: [{ tabs: ['a\u0000.md'] }] }))).toBeNull();
  });
});
