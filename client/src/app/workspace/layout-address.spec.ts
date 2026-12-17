import { describe, expect, it } from 'vitest';
import { layoutFromSearch, layoutQuery } from './layout-address';
import { emptyLayout, MAX_TABS, openTab, parseLayout, serializeLayout, show, split } from './layout';

type Saved = { panes: { tabs: (string | null)[]; active: number; grow: number }[]; focus: number };
const saved = (l: ReturnType<typeof emptyLayout> | null): Saved | null => (l ? (JSON.parse(serializeLayout(l)) as Saved) : null);
/** Widths are shares of the whole: compare them as fractions. */
const shares = (s: Saved | null): Saved | null => {
  if (!s) return s;
  const total = s.panes.reduce((sum, p) => sum + p.grow, 0);
  return { ...s, panes: s.panes.map((p) => ({ ...p, grow: Math.round((p.grow / total) * 100) })) };
};

describe('the tabs in the address', () => {
  it('leaves a single tab to the short address', () => {
    expect(layoutQuery(show(emptyLayout(), 'Plan.md'))).toBe('');
  });

  it('names each pane, its tabs, the one in front and the pane in use', () => {
    let l = show(emptyLayout(), 'Garden/Plan.md');
    l = openTab(l, 'Seed list & notes.md');
    l = split(l); // a second pane, in use, showing the same note
    l = openTab(l, null);
    expect(layoutQuery(l)).toBe('&pane=50&tab=Garden/Plan.md&front=Seed+list+%26+notes.md&pane=50&tab=Seed+list+%26+notes.md&front=&focus=1');
  });

  it('reads back what it writes', () => {
    let l = show(emptyLayout(), 'Garden/Plan.md');
    l = openTab(l, 'Ideas #2?.md');
    l = split(l);
    l = show(l, 'Kit Harlow.md');
    const back = layoutFromSearch(`?note=Kit+Harlow.md${layoutQuery(l)}`);
    expect(shares(saved(back))).toEqual(shares(saved(l)));
  });

  it('gives the panes their widths', () => {
    const l = parseLayout(JSON.stringify({ panes: [{ tabs: ['A.md'], active: 0, grow: 3 }, { tabs: ['B.md'], active: 0, grow: 1 }], focus: 0 }))!;
    expect(layoutQuery(l)).toBe('&pane=75&front=A.md&pane=25&front=B.md');
    expect(layoutFromSearch(`?${layoutQuery(l).slice(1)}`)!.panes.map((p) => p.grow)).toEqual([75, 25]);
  });

  it('ignores an address without tabs', () => {
    expect(layoutFromSearch('?note=Plan.md')).toBeNull();
  });

  it('refuses more panes than the app has', () => {
    expect(layoutFromSearch('?' + Array.from({ length: 5 }, (_, i) => `pane=20&front=${i}.md`).join('&'))).toBeNull();
  });

  it('checks paths as a saved layout does', () => {
    expect(layoutFromSearch('?pane=50&front=a%0Ab.md')).toBeNull();
    const l = layoutFromSearch('?pane=abc&tab=A.md&tab=A.md&front=B.md&focus=9')!;
    expect(saved(l)).toEqual({ panes: [{ tabs: ['A.md', 'B.md'], active: 1, grow: 1 }], focus: 0 });
  });

  it('puts in front the tab a link names, even when it names it twice', () => {
    const l = layoutFromSearch('?pane=100&tab=A.md&front=A.md&tab=B.md')!;
    expect(saved(l)).toEqual({ panes: [{ tabs: ['A.md', 'B.md'], active: 0, grow: 100 }], focus: 0 });
  });

  it('keeps no more tabs in a pane than the app does', () => {
    const many = Array.from({ length: 5000 }, (_, i) => `tab=${i}.md`).join('&');
    expect(layoutFromSearch(`?pane=100&${many}`)!.panes[0]!.tabs).toHaveLength(MAX_TABS);
  });
});
