/**
 * The open tabs and panes, as plain data, so every change to them can be tested on its own.
 *
 * There are one or two panes; two sit side by side (`row`) or one above the other (`column`), and
 * `ratio` is the first pane's share. Each pane has its own tabs, each tab a path in the notebook (a
 * note, or a file such as a PDF), never twice in one pane. `focus` is the pane the person is
 * working in: the sidebar opens notes there, and the address bar names its open tab.
 *
 * Every function returns a new layout and leaves its argument alone.
 */

export type Direction = 'row' | 'column';

export interface Pane {
  /** Stable while the pane lasts, so its view is kept when the other pane closes. */
  readonly id: number;
  readonly tabs: readonly string[];
  /** The index of the tab shown; -1 only when there are no tabs. */
  readonly active: number;
}

export interface Layout {
  readonly panes: readonly Pane[];
  readonly focus: number;
  readonly split: Direction;
  /** The first pane's share of the room, between MIN_RATIO and 1 - MIN_RATIO. */
  readonly ratio: number;
}

export const MAX_PANES = 2;
/** More tabs than this in one pane and the oldest in the background give way. */
export const MAX_TABS = 30;
export const MIN_RATIO = 0.15;
/** A saved layout bigger than this is not read (it is not one the app wrote). */
export const MAX_SAVED_CHARS = 64_000;
const MAX_PATH = 1024;

let ids = 0;
const nextId = (): number => ++ids;

export function emptyLayout(): Layout {
  return { panes: [{ id: nextId(), tabs: [], active: -1 }], focus: 0, split: 'row', ratio: 0.5 };
}

/** The path shown in a pane, if it has any tabs. */
export function shown(pane: Pane): string | null {
  return pane.tabs[pane.active] ?? null;
}

/** The path shown in the focused pane: the one the address bar names. */
export function activePath(layout: Layout): string | null {
  const pane = layout.panes[layout.focus];
  return pane ? shown(pane) : null;
}

function withPane(layout: Layout, index: number, pane: Pane): Layout {
  return { ...layout, panes: layout.panes.map((p, i) => (i === index ? pane : p)) };
}

/** Keep at most MAX_TABS, dropping the oldest background tabs (from the far end of the strip). */
function capTabs(tabs: string[], active: number): Pane['tabs'] {
  while (tabs.length > MAX_TABS) tabs.splice(tabs.length - 1 === active ? 0 : tabs.length - 1, 1);
  return tabs;
}

/**
 * Show `path` in the focused pane: its tab if it has one, else in place of the tab shown (as a
 * click in the sidebar does), or as the first tab of an empty pane.
 */
export function show(layout: Layout, path: string): Layout {
  const pane = layout.panes[layout.focus]!;
  const at = pane.tabs.indexOf(path);
  if (at >= 0) return withPane(layout, layout.focus, { ...pane, active: at });
  if (pane.active < 0) return withPane(layout, layout.focus, { ...pane, tabs: [path], active: 0 });
  const tabs = pane.tabs.map((t, i) => (i === pane.active ? path : t));
  return withPane(layout, layout.focus, { ...pane, tabs });
}

/** Show `path` in a new tab after the one shown in the focused pane (or its own tab, if open). */
export function openTab(layout: Layout, path: string): Layout {
  const pane = layout.panes[layout.focus]!;
  const at = pane.tabs.indexOf(path);
  if (at >= 0) return withPane(layout, layout.focus, { ...pane, active: at });
  const where = pane.active + 1;
  const tabs = [...pane.tabs.slice(0, where), path, ...pane.tabs.slice(where)];
  const capped = capTabs(tabs, where);
  return withPane(layout, layout.focus, { ...pane, tabs: capped, active: capped.indexOf(path) });
}

export function activate(layout: Layout, paneIndex: number, tabIndex: number): Layout {
  const pane = layout.panes[paneIndex];
  if (!pane || tabIndex < 0 || tabIndex >= pane.tabs.length) return layout;
  return { ...withPane(layout, paneIndex, { ...pane, active: tabIndex }), focus: paneIndex };
}

export function focusPane(layout: Layout, paneIndex: number): Layout {
  return paneIndex >= 0 && paneIndex < layout.panes.length && paneIndex !== layout.focus ? { ...layout, focus: paneIndex } : layout;
}

/** Close a tab. A second pane left with none closes too. */
export function closeTab(layout: Layout, paneIndex: number, tabIndex: number): Layout {
  const pane = layout.panes[paneIndex];
  if (!pane || tabIndex < 0 || tabIndex >= pane.tabs.length) return layout;
  const tabs = pane.tabs.filter((_, i) => i !== tabIndex);
  if (!tabs.length && layout.panes.length > 1) return closePane(layout, paneIndex, false);
  const active = pane.active > tabIndex || pane.active === tabs.length ? pane.active - 1 : pane.active;
  return withPane(layout, paneIndex, { ...pane, tabs, active: tabs.length ? Math.max(0, active) : -1 });
}

/** Show the next (`step` 1) or previous (-1) tab of the focused pane, going round. */
export function cycle(layout: Layout, step: 1 | -1): Layout {
  const pane = layout.panes[layout.focus]!;
  if (pane.tabs.length < 2) return layout;
  const active = (pane.active + step + pane.tabs.length) % pane.tabs.length;
  return withPane(layout, layout.focus, { ...pane, active });
}

/**
 * Move a tab to `toIndex` in a pane (the same pane, to reorder it). A tab dropped on a pane that
 * already has that path just shows it there. A second pane left with no tabs closes.
 */
export function moveTab(layout: Layout, from: { pane: number; tab: number }, to: { pane: number; index: number }): Layout {
  const source = layout.panes[from.pane];
  const target = layout.panes[to.pane];
  const path = source?.tabs[from.tab];
  if (!source || !target || path === undefined) return layout;
  if (from.pane === to.pane) {
    const rest = source.tabs.filter((_, i) => i !== from.tab);
    const at = Math.max(0, Math.min(rest.length, to.index > from.tab ? to.index - 1 : to.index));
    const tabs = [...rest.slice(0, at), path, ...rest.slice(at)];
    return { ...withPane(layout, to.pane, { ...source, tabs, active: at }), focus: to.pane };
  }
  const there = target.tabs.indexOf(path);
  let tabs = target.tabs;
  let active = there;
  if (there < 0) {
    const at = Math.max(0, Math.min(target.tabs.length, to.index));
    tabs = capTabs([...target.tabs.slice(0, at), path, ...target.tabs.slice(at)], at);
    active = tabs.indexOf(path);
  }
  const moved = { ...withPane(layout, to.pane, { ...target, tabs, active }), focus: to.pane };
  return closeTab(moved, from.pane, from.tab);
}

/** Split the editor area: a second pane showing what the focused one shows. With two, change the direction. */
export function split(layout: Layout, direction: Direction): Layout {
  if (layout.panes.length >= MAX_PANES) return { ...layout, split: direction };
  const path = activePath(layout);
  const pane: Pane = { id: nextId(), tabs: path ? [path] : [], active: path ? 0 : -1 };
  const panes = [...layout.panes];
  panes.splice(layout.focus + 1, 0, pane);
  return { panes, focus: layout.focus + 1, split: direction, ratio: 0.5 };
}

/** Close a pane. With `keepTabs`, its tabs join the other pane's (after them, without repeats). */
export function closePane(layout: Layout, paneIndex: number, keepTabs = true): Layout {
  if (layout.panes.length < 2 || !layout.panes[paneIndex]) return layout;
  const gone = layout.panes[paneIndex]!;
  const heir = layout.panes[paneIndex === 0 ? 1 : 0]!;
  const extra = keepTabs ? gone.tabs.filter((t) => !heir.tabs.includes(t)) : [];
  const tabs = capTabs([...heir.tabs, ...extra], heir.active);
  const wasFocused = layout.focus === paneIndex;
  const active = keepTabs && wasFocused && shown(gone) ? tabs.indexOf(shown(gone)!) : heir.active;
  return { ...layout, panes: [{ ...heir, tabs, active: tabs.length ? Math.max(0, active) : -1 }], focus: 0, ratio: 0.5 };
}

export function setRatio(layout: Layout, ratio: number): Layout {
  if (!Number.isFinite(ratio)) return layout;
  return { ...layout, ratio: Math.min(1 - MIN_RATIO, Math.max(MIN_RATIO, ratio)) };
}

/** Where `path` is after `from` (a note, or a folder) moved to `to`; null if it did not move. */
export function movedPath(path: string, from: string, to: string): string | null {
  if (path === from) return to;
  return path.startsWith(`${from}/`) ? to + path.slice(from.length) : null;
}

/** Every tab follows a note or folder that moved. Also says which open paths moved where. */
export function rename(layout: Layout, from: string, to: string): { layout: Layout; moved: [string, string][] } {
  const moved = new Map<string, string>();
  const panes = layout.panes.map((pane) => {
    const tabs = pane.tabs.map((t) => {
      const next = movedPath(t, from, to);
      if (next) moved.set(t, next);
      return next ?? t;
    });
    return dedupe({ ...pane, tabs });
  });
  return { layout: moved.size ? { ...layout, panes } : layout, moved: [...moved] };
}

/** Close every tab showing `path`, or anything inside it when it is a folder. */
export function removePath(layout: Layout, path: string): Layout {
  return keepOnly(layout, (t) => movedPath(t, path, path) === null);
}

/** Close the tabs whose paths fail `keep` (notes deleted since the layout was saved). */
export function keepOnly(layout: Layout, keep: (path: string) => boolean): Layout {
  let next = layout;
  for (let p = next.panes.length - 1; p >= 0; p--) {
    for (let t = next.panes[p]!.tabs.length - 1; t >= 0; t--) {
      if (!keep(next.panes[p]!.tabs[t]!)) next = closeTab(next, p, t);
    }
  }
  return next;
}

function dedupe(pane: Pane): Pane {
  const want = shown(pane);
  const tabs = [...new Set(pane.tabs)];
  return { ...pane, tabs, active: want === null ? -1 : tabs.indexOf(want) };
}

/** A sensible path: text, not too long, no control characters. The server checks it again. */
function goodPath(p: unknown): p is string {
  return typeof p === 'string' && p.length > 0 && p.length <= MAX_PATH && !/[\u0000-\u001f]/.test(p);
}

/**
 * A saved layout, as JSON, checked from the top down: anything not as the app writes it (an old
 * format, another program's value, a damaged string) gives null, and the app starts afresh.
 */
export function parseLayout(raw: string | null): Layout | null {
  if (!raw || raw.length > MAX_SAVED_CHARS) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const { panes, focus, split, ratio } = data as Record<string, unknown>;
  if (!Array.isArray(panes) || panes.length < 1 || panes.length > MAX_PANES) return null;
  const read: Pane[] = [];
  for (const p of panes as unknown[]) {
    if (!p || typeof p !== 'object') return null;
    const { tabs, active } = p as Record<string, unknown>;
    if (!Array.isArray(tabs) || !tabs.every(goodPath)) return null;
    const unique = [...new Set(tabs)].slice(0, MAX_TABS);
    const at = Number.isInteger(active) ? (active as number) : 0;
    read.push({ id: nextId(), tabs: unique, active: unique.length ? Math.min(Math.max(0, at), unique.length - 1) : -1 });
  }
  const layout: Layout = {
    panes: read,
    focus: Number.isInteger(focus) && (focus as number) >= 0 && (focus as number) < read.length ? (focus as number) : 0,
    split: split === 'column' ? 'column' : 'row',
    ratio: 0.5,
  };
  return setRatio(layout, typeof ratio === 'number' ? ratio : 0.5);
}

/** The layout as it is saved (without the pane ids, which are only for this page). */
export function serializeLayout(layout: Layout): string {
  return JSON.stringify({
    panes: layout.panes.map((p) => ({ tabs: p.tabs, active: p.active })),
    focus: layout.focus,
    split: layout.split,
    ratio: Math.round(layout.ratio * 1000) / 1000,
  });
}
