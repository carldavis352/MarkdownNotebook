/**
 * What a browser kept from the older app Markdown Notebook replaces: its note links and its
 * settings. No Angular here, and nothing imported: it runs first, before the rest of the app reads
 * the address or the settings (see start.ts).
 *
 * **Links.** That app's address for a note was `/n/<Folder>/<Note>` (the note's path without
 * `.md`). Such an address is turned into this app's, `/?note=<Folder>/<Note>.md`, keeping the rest
 * of the address (`?notebook=…`). Each part is decoded and checked: an empty part, `.` or `..`, or
 * one holding a slash, a backslash or a control character makes it no link at all (the page then
 * opens as `/`). The server checks the path again, as it does every path.
 *
 * **Settings.** It kept the theme, the sidebar and other choices in this browser under other names.
 * The first time this app opens in a browser, each that this app has no value for yet is copied
 * over, checked, once (remembered under {@link DONE_KEY}). The old values are left as they are.
 * The open tabs are brought over by the workspace (see olderTabs), as their key depends on the
 * notebook.
 */

export const OLD_LINK = '/n/';
/** Set once the older settings have been looked at in this browser. */
export const DONE_KEY = 'markdown-notebook.older-settings';

// eslint-disable-next-line no-control-regex
const BAD_PART = /[/\\\u0000-\u001f\u007f]/;

/** The note an older link names (with `.md`), or null when it isn't one. */
export function noteFromOldLink(pathname: string): string | null {
  if (!pathname.startsWith(OLD_LINK)) return null;
  let rest = pathname.slice(OLD_LINK.length);
  while (rest.endsWith('/')) rest = rest.slice(0, -1);
  if (!rest || rest.length > 4096) return null;
  const parts: string[] = [];
  for (const raw of rest.split('/')) {
    let part: string;
    try {
      part = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (part === '' || part === '.' || part === '..' || BAD_PART.test(part)) return null;
    parts.push(part);
  }
  const path = parts.join('/');
  return /\.md$/i.test(path) ? path : `${path}.md`;
}

/** This app's address for an older link (`/?note=…`, keeping the rest), or null when it isn't one. */
export function rewriteOldLink(location: { pathname: string; search: string; hash: string }): string | null {
  if (!location.pathname.startsWith(OLD_LINK)) return null;
  const note = noteFromOldLink(location.pathname);
  const params = new URLSearchParams(location.search);
  params.delete('note');
  params.delete('file');
  if (note) params.set('note', note);
  const query = params.toString();
  return `/${query ? `?${query}` : ''}${location.hash}`;
}

export interface Store {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const NOTEBOOK_ID = /^[a-z0-9-]{1,40}$/;
const SORTS = new Set(['default', 'name-asc', 'name-desc', 'modified-new', 'modified-old', 'created-new', 'created-old']);
const bool = (v: string) => (v === '1' || v === '0' ? v : null);

/** Old key → this app's key, and how an old value becomes a new one (null: not used). */
const SIMPLE: [string, string, (v: string) => string | null][] = [
  ['theme', 'markdown-notebook.theme', (v) => (v === 'light' || v === 'dark' ? v : null)],
  ['ui.sidebarWidth', 'markdown-notebook.sidebar-width', (v) => (/^\d{2,4}$/.test(v) ? String(Math.min(600, Math.max(200, Number(v)))) : null)],
  ['ui.sidebarSide', 'markdown-notebook.sidebar-side', (v) => (v === 'left' || v === 'right' ? v : null)],
  ['ui.sidebarHidden', 'markdown-notebook.sidebar-hidden', bool],
  ['ui.treeSort', 'markdown-notebook.tree-sort', (v) => (SORTS.has(v) ? v : null)],
  ['ui.autoSave', 'markdown-notebook.auto-save', bool],
  ['ui.headerCollapsed', 'markdown-notebook.header-folded', bool],
  // That app opened notes in its live editor when this was on; else as blocks (this app's default).
  ['ui.liveView', 'markdown-notebook.view-mode', (v) => (v === '1' ? 'live' : null)],
  // The notebook used last; the default one is the one with no value.
  ['notebook', 'markdown-notebook.notebook', (v) => (NOTEBOOK_ID.test(v) && v !== 'default' ? v : null)],
];

/** A list of folder paths, as that app kept the open folders: checked, or null. */
function folderList(raw: string): string | null {
  if (raw.length > 64_000) return null;
  try {
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return null;
    // eslint-disable-next-line no-control-regex
    const kept = list.filter((p): p is string => typeof p === 'string' && p.length > 0 && p.length <= 4096 && !/[\u0000-\u001f]/.test(p));
    return JSON.stringify(kept);
  } catch {
    return null;
  }
}

/** Copy the older settings this browser has into this app's names, once. Says which new keys were set. */
export function bringInOlderSettings(store: Store): string[] {
  if (store.getItem(DONE_KEY) !== null) return [];
  const set: string[] = [];
  const copy = (to: string, value: string | null) => {
    if (value === null || store.getItem(to) !== null) return;
    store.setItem(to, value);
    set.push(to);
  };
  for (const [from, to, convert] of SIMPLE) {
    const v = store.getItem(from);
    if (v !== null && v.length <= 64) copy(to, convert(v));
  }
  // Open folders, per notebook: `ui.treeExpanded` (config.json's) or `ui.treeExpanded@<id>`.
  const keys: string[] = [];
  for (let i = 0; i < store.length; i++) keys.push(store.key(i) ?? '');
  for (const key of keys) {
    const m = /^ui\.treeExpanded(?:@([a-z0-9-]{1,40}))?$/.exec(key);
    if (!m) continue;
    const raw = store.getItem(key);
    const to = m[1] && m[1] !== 'default' ? `markdown-notebook.open-folders:${m[1]}` : 'markdown-notebook.open-folders';
    copy(to, raw === null ? null : folderList(raw));
  }
  store.setItem(DONE_KEY, '1');
  return set;
}

/** A path inside the notebook: relative, `/` between names, none empty, `.`, `..` or with a backslash or control character. */
function goodTabPath(path: unknown): path is string {
  if (typeof path !== 'string' || path.length === 0 || path.length > 4096 || /^[A-Za-z]:/.test(path)) return false;
  return path.split('/').every((part) => part !== '' && part !== '.' && part !== '..' && !BAD_PART.test(part));
}

const asNote = (path: string): string => (/\.md$/i.test(path) ? path : `${path}.md`);

/**
 * What that app kept for a notebook under `key`: `key` for the default one, `key@<id>` for another.
 * The default one was also kept as `key@default` while it was chosen by name (`notebook` was
 * `default`): that one first then, as the newer.
 */
function perNotebook(store: Pick<Store, 'getItem'>, key: string, notebook: string, browser: Pick<Store, 'getItem'>): string | null {
  if (notebook !== 'default') return store.getItem(`${key}@${notebook}`);
  const named = browser.getItem('notebook') === 'default';
  const [first, second] = named ? [`${key}@default`, key] : [key, `${key}@default`];
  return store.getItem(first) ?? store.getItem(second);
}

interface OldPane {
  tabs: string[];
  active: number;
  grow: unknown;
  /** A file (not a note) is the tab in front. */
  file: boolean;
}

/**
 * That app's open tabs for a notebook, as this app saves them (see workspace/layout.ts), or null.
 * Its notes were named without `.md`; its other files (`file: true`) with their own names. The note
 * it had open last (`ui.lastPage`) is shown on top, as that app did: in the pane that has it, else
 * in a new tab in the focused pane (not when a file is shown there, which that app kept in front).
 * It kept the tabs in the window's storage (`store`) or else the browser's (`browser`), and the last
 * note in the browser's.
 */
export function olderTabs(store: Pick<Store, 'getItem'> | null, notebook: string, browser: Pick<Store, 'getItem'> | null = store): string | null {
  const none: Pick<Store, 'getItem'> = { getItem: () => null };
  const b = browser ?? none;
  const raw = perNotebook(store ?? none, 'ui.tabs', notebook, b) ?? perNotebook(b, 'ui.tabs', notebook, b);
  const lastRaw = perNotebook(b, 'ui.lastPage', notebook, b);
  const last = lastRaw !== null && goodTabPath(lastRaw) ? asNote(lastRaw) : null;
  let panes: OldPane[] = [];
  let focus = 0;
  if (raw && raw.length <= 64_000) {
    try {
      const old = JSON.parse(raw) as { focused?: unknown; panes?: unknown };
      if (Array.isArray(old.panes)) {
        panes = old.panes.slice(0, 4).map((p: { active?: unknown; grow?: unknown; tabs?: unknown }) => {
          const tabs = (Array.isArray(p?.tabs) ? (p.tabs as { path?: unknown; file?: unknown }[]) : []).filter((t) => goodTabPath(t?.path));
          const active = Number.isInteger(p?.active) ? Math.min(Math.max(0, p.active as number), Math.max(0, tabs.length - 1)) : 0;
          return {
            tabs: tabs.map((t) => (t.file === true ? (t.path as string) : asNote(t.path as string))),
            active,
            grow: p?.grow,
            file: tabs[active]?.file === true,
          };
        });
        focus = Number.isInteger(old.focused) ? Math.min(Math.max(0, old.focused as number), Math.max(0, panes.length - 1)) : 0;
      }
    } catch {
      panes = [];
    }
  }
  if (last) {
    const front = panes[focus];
    const holder = panes.findIndex((p) => p.tabs.includes(last));
    if (!front) panes = [{ tabs: [last], active: 0, grow: 1, file: false }];
    else if (front.file) {
      // That app kept a file in front.
    } else if (holder >= 0) {
      panes[holder]!.active = panes[holder]!.tabs.indexOf(last);
      focus = holder;
    } else {
      front.tabs.push(last);
      front.active = front.tabs.length - 1;
    }
  }
  if (panes.length === 0) return null;
  return JSON.stringify({ panes: panes.map(({ tabs, active, grow }) => ({ tabs, active, grow })), focus });
}
