/**
 * The open tabs and panes, as plain data, so every change to them can be tested on its own.
 *
 * As in the original app: up to four panes side by side, each with its own tabs, and `grow` each
 * pane's share of the width. A tab shows a path in the notebook (a note, or a file such as a PDF),
 * or nothing yet (a new tab). Every tab has an id that lasts as long as it does, so its view (the
 * editor, where it was scrolled to) is kept while it is in the background or moves to another
 * pane. A pane always has at least one tab; one left with none closes, unless it is the last.
 * `focus` is the pane the person is working in: the sidebar opens notes there, and the address
 * bar names its tab in front.
 *
 * Every function returns a new layout and leaves its argument alone.
 */

export interface Tab {
  readonly id: number;
  /** What it shows; null for a new tab that shows nothing yet. */
  readonly path: string | null;
}

export interface Pane {
  /** Stable while the pane lasts. */
  readonly id: number;
  readonly tabs: readonly Tab[];
  /** The index of the tab in front. */
  readonly active: number;
  /** Its share of the width, against the other panes'. */
  readonly grow: number;
}

export interface Layout {
  readonly panes: readonly Pane[];
  readonly focus: number;
}

/** Something being dragged onto a pane: a tab (from a strip), or a path (a row of the tree). */
export type Drag = { tab: { pane: number; tab: number } } | { path: string };

export const MAX_PANES = 4;
/** More tabs than this in one pane and the oldest in the background give way. */
export const MAX_TABS = 30;
/** A saved layout bigger than this is not read (it is not one the app wrote). */
export const MAX_SAVED_CHARS = 64_000;
const MAX_PATH = 1024;

let ids = 0;
const nextId = (): number => ++ids;
const newTab = (path: string | null = null): Tab => ({ id: nextId(), path });
const newPane = (tabs: Tab[], grow = 1, active = tabs.length - 1): Pane => ({ id: nextId(), tabs, active, grow });

export function emptyLayout(): Layout {
  return { panes: [newPane([newTab()])], focus: 0 };
}

/** The tab in front in a pane. */
export function front(pane: Pane): Tab {
  return pane.tabs[pane.active] ?? pane.tabs[0]!;
}

/** The path shown in a pane: its tab in front's. */
export function shown(pane: Pane): string | null {
  return front(pane).path;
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
function capTabs(tabs: Tab[], active: number): { tabs: Tab[]; active: number } {
  const keep = tabs[active]!;
  while (tabs.length > MAX_TABS) tabs.splice(tabs.length - 1 === tabs.indexOf(keep) ? 0 : tabs.length - 1, 1);
  return { tabs, active: tabs.indexOf(keep) };
}

/** Put `tab` into a pane at `index` (the end by default) and bring it to the front. */
function insert(pane: Pane, tab: Tab, index = pane.tabs.length): Pane {
  const at = Math.max(0, Math.min(pane.tabs.length, index));
  return { ...pane, ...capTabs([...pane.tabs.slice(0, at), tab, ...pane.tabs.slice(at)], at) };
}

/**
 * Show `path` in the focused pane: its tab if it has one, else in the tab in front (as a click in
 * the sidebar does).
 */
export function show(layout: Layout, path: string): Layout {
  const pane = layout.panes[layout.focus]!;
  const at = pane.tabs.findIndex((t) => t.path === path);
  if (at >= 0) return withPane(layout, layout.focus, { ...pane, active: at });
  const tabs = pane.tabs.map((t, i) => (i === pane.active ? { ...t, path } : t));
  return withPane(layout, layout.focus, { ...pane, tabs });
}

/**
 * Show `path` in a new tab after the one in front of the focused pane (or in its own tab, if it
 * has one; or in the tab in front, if that shows nothing). Without a path: a new, empty tab.
 */
export function openTab(layout: Layout, path: string | null = null): Layout {
  const pane = layout.panes[layout.focus]!;
  if (path !== null) {
    const at = pane.tabs.findIndex((t) => t.path === path);
    if (at >= 0) return withPane(layout, layout.focus, { ...pane, active: at });
    if (shown(pane) === null) return show(layout, path);
  }
  return withPane(layout, layout.focus, insert(pane, newTab(path), pane.active + 1));
}

export function activate(layout: Layout, paneIndex: number, tabIndex: number): Layout {
  const pane = layout.panes[paneIndex];
  if (!pane || tabIndex < 0 || tabIndex >= pane.tabs.length) return layout;
  return { ...withPane(layout, paneIndex, { ...pane, active: tabIndex }), focus: paneIndex };
}

export function focusPane(layout: Layout, paneIndex: number): Layout {
  return paneIndex >= 0 && paneIndex < layout.panes.length && paneIndex !== layout.focus ? { ...layout, focus: paneIndex } : layout;
}

/**
 * Take a tab out of its pane. A pane left with none closes (its width going to the pane on its
 * left), unless it is the only one, which gets a new, empty tab.
 */
export function closeTab(layout: Layout, paneIndex: number, tabIndex: number): Layout {
  const pane = layout.panes[paneIndex];
  if (!pane || tabIndex < 0 || tabIndex >= pane.tabs.length) return layout;
  const tabs = pane.tabs.filter((_, i) => i !== tabIndex);
  if (!tabs.length && layout.panes.length > 1) {
    const heir = Math.max(0, paneIndex - 1);
    const panes = layout.panes.filter((_, i) => i !== paneIndex).map((p, i) => (i === heir ? { ...p, grow: p.grow + pane.grow } : p));
    const focus = layout.focus === paneIndex ? heir : layout.focus > paneIndex ? layout.focus - 1 : layout.focus;
    return { panes, focus };
  }
  if (!tabs.length) tabs.push(newTab());
  const active = pane.active > tabIndex || pane.active === tabs.length ? pane.active - 1 : pane.active;
  return withPane(layout, paneIndex, { ...pane, tabs, active: Math.max(0, Math.min(tabs.length - 1, active)) });
}

/** Show the next (`step` 1) or previous (-1) tab of the focused pane, going round. */
export function cycle(layout: Layout, step: 1 | -1): Layout {
  const pane = layout.panes[layout.focus]!;
  if (pane.tabs.length < 2) return layout;
  const active = (pane.active + step + pane.tabs.length) % pane.tabs.length;
  return withPane(layout, layout.focus, { ...pane, active });
}

/**
 * Move a tab to `index` in a pane (the same pane, to reorder it). A pane that already has its note
 * shows its own tab for it instead. A pane left with no tabs closes.
 */
export function moveTab(layout: Layout, from: { pane: number; tab: number }, to: { pane: number; index: number }): Layout {
  const source = layout.panes[from.pane];
  const target = layout.panes[to.pane];
  const tab = source?.tabs[from.tab];
  if (!source || !target || !tab) return layout;
  if (from.pane === to.pane) {
    const rest = source.tabs.filter((_, i) => i !== from.tab);
    const at = Math.max(0, Math.min(rest.length, to.index > from.tab ? to.index - 1 : to.index));
    return { ...withPane(layout, to.pane, { ...source, tabs: [...rest.slice(0, at), tab, ...rest.slice(at)], active: at }), focus: to.pane };
  }
  const targetId = target.id;
  // Never two tabs for one note in a pane: one already there comes to the front instead.
  const there = tab.path === null ? -1 : target.tabs.findIndex((t) => t.path === tab.path);
  const placed = withPane(layout, to.pane, there >= 0 ? { ...target, active: there } : insert(target, tab, to.index));
  const after = closeTab(placed, from.pane, from.tab);
  return { ...after, focus: after.panes.findIndex((p) => p.id === targetId) };
}

/** A new pane with `tab`, beside pane `at` (on its `side`), sharing that pane's width; it gets the focus. */
function addPane(layout: Layout, at: number, side: 'left' | 'right', tab: Tab): Layout {
  const beside = layout.panes[at]!;
  const pane = newPane([tab], beside.grow / 2, 0);
  const panes = layout.panes.map((p, i) => (i === at ? { ...p, grow: p.grow / 2 } : p));
  const where = at + (side === 'right' ? 1 : 0);
  return { panes: [...panes.slice(0, where), pane, ...panes.slice(where)], focus: where };
}

/** A new pane to the right of the focused one, showing what it shows. */
export function split(layout: Layout): Layout {
  if (layout.panes.length >= MAX_PANES) return layout;
  return addPane(layout, layout.focus, 'right', newTab(activePath(layout)));
}

/**
 * Something dropped on the edge of a pane: it goes in a new pane on that side. A tab moves there;
 * a path opens there. With MAX_PANES already, it goes into the pane instead.
 */
export function dropBeside(layout: Layout, drag: Drag, paneIndex: number, side: 'left' | 'right'): Layout {
  if (!layout.panes[paneIndex]) return layout;
  if (layout.panes.length >= MAX_PANES) return dropInto(layout, drag, paneIndex);
  if ('path' in drag) return addPane(layout, paneIndex, side, newTab(drag.path));
  const source = layout.panes[drag.tab.pane];
  const tab = source?.tabs[drag.tab.tab];
  if (!source || !tab || (drag.tab.pane === paneIndex && source.tabs.length === 1)) return layout;
  const targetId = layout.panes[paneIndex]!.id;
  const taken = closeTab(layout, drag.tab.pane, drag.tab.tab);
  const at = taken.panes.findIndex((p) => p.id === targetId);
  return at < 0 ? layout : addPane(taken, at, side, tab);
}

/**
 * Something dropped on a pane (or its tab strip, at `index`): a tab moves into it; a path opens in
 * it, in the tab in front, or in a new tab at `index`.
 */
export function dropInto(layout: Layout, drag: Drag, paneIndex: number, index?: number): Layout {
  const pane = layout.panes[paneIndex];
  if (!pane) return layout;
  if ('tab' in drag) {
    if (index === undefined && drag.tab.pane === paneIndex) return activate(layout, paneIndex, drag.tab.tab);
    return moveTab(layout, drag.tab, { pane: paneIndex, index: index ?? pane.tabs.length });
  }
  const focused = { ...layout, focus: paneIndex };
  if (index === undefined) return show(focused, drag.path);
  const at = pane.tabs.findIndex((t) => t.path === drag.path);
  if (at >= 0) return activate(focused, paneIndex, at);
  return withPane(focused, paneIndex, insert(pane, newTab(drag.path), index));
}

/** Drag the divider before pane `index`: that pane and the one on its left share their width as `share` says. */
export function resize(layout: Layout, index: number, share: number): Layout {
  const left = layout.panes[index - 1];
  const right = layout.panes[index];
  if (!left || !right || !Number.isFinite(share)) return layout;
  const total = left.grow + right.grow;
  const s = Math.min(0.95, Math.max(0.05, share));
  return { ...layout, panes: layout.panes.map((p, i) => (i === index - 1 ? { ...p, grow: total * s } : i === index ? { ...p, grow: total * (1 - s) } : p)) };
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
      const next = t.path === null ? null : movedPath(t.path, from, to);
      if (!next) return t;
      moved.set(t.path!, next);
      return { ...t, path: next };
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
      const path = next.panes[p]?.tabs[t]?.path;
      if (path != null && !keep(path)) next = closeTab(next, p, t);
    }
  }
  return next;
}

/** One tab per path in a pane (a rename can make two the same). */
function dedupe(pane: Pane): Pane {
  const keep = front(pane);
  const seen = new Set<string>(keep.path === null ? [] : [keep.path]);
  const tabs = pane.tabs.filter((t) => t === keep || t.path === null || (!seen.has(t.path) && !!seen.add(t.path)));
  return { ...pane, tabs, active: tabs.indexOf(keep) };
}

/** A sensible path: text, not too long, no control characters. The server checks it again. */
function goodPath(p: unknown): p is string {
  // eslint-disable-next-line no-control-regex
  return typeof p === 'string' && p.length > 0 && p.length <= MAX_PATH && !/[\u0000-\u001f]/.test(p);
}

/**
 * A saved layout, as JSON, checked from the top down: anything not as the app writes it (another
 * program's value, a damaged string) gives null, and the app starts afresh. The layout of an
 * earlier version (two panes and a `ratio`) is read too.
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
  const { panes, focus, ratio } = data as Record<string, unknown>;
  if (!Array.isArray(panes) || panes.length < 1 || panes.length > MAX_PANES) return null;
  const read: Pane[] = [];
  for (const [i, p] of (panes as unknown[]).entries()) {
    if (!p || typeof p !== 'object') return null;
    const { tabs, active, grow } = p as Record<string, unknown>;
    if (!Array.isArray(tabs) || !tabs.every((t) => t === null || goodPath(t))) return null;
    const seen = new Set<string>();
    const kept = (tabs as (string | null)[]).filter((t) => t === null || (!seen.has(t) && !!seen.add(t))).slice(0, MAX_TABS);
    if (!kept.length) kept.push(null);
    const at = Number.isInteger(active) ? Math.min(Math.max(0, active as number), kept.length - 1) : 0;
    const old = typeof ratio === 'number' && Number.isFinite(ratio) && panes.length === 2 ? Math.min(0.95, Math.max(0.05, ratio)) : null;
    const share = typeof grow === 'number' && Number.isFinite(grow) && grow > 0 && grow < 1000 ? grow : old !== null ? (i === 0 ? old : 1 - old) : 1;
    read.push(newPane(kept.map((t) => newTab(t)), share, at));
  }
  const f = Number.isInteger(focus) && (focus as number) >= 0 && (focus as number) < read.length ? (focus as number) : 0;
  return { panes: read, focus: f };
}

/** The layout as it is saved (without the ids, which are only for this page). */
export function serializeLayout(layout: Layout): string {
  return JSON.stringify({
    panes: layout.panes.map((p) => ({ tabs: p.tabs.map((t) => t.path), active: p.active, grow: Math.round(p.grow * 1000) / 1000 })),
    focus: layout.focus,
  });
}
