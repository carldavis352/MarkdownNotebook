import * as L from './layout';

/**
 * The open tabs and panes in the address, so a reload, a bookmark or a copied link opens the same
 * tabs in the same panes, in any browser. Only written when there is more than one tab; one tab
 * keeps the short address (`?note=…`). In order, after `note=` (the tab in front of the pane in use):
 *
 *   &pane=60&tab=Plan.md&front=Seeds.md&pane=40&front=Ideas.md&focus=1
 *
 * `pane=` starts a pane and gives its share of the width (a percentage); `tab=` is a tab in it and
 * `front=` the one in front; an empty value is a new, empty tab. `focus=` is the pane in use,
 * left out for the first. Paths are encoded as in note-link.ts.
 */

function encodePath(path: string | null): string {
  return path === null ? '' : encodeURIComponent(path).replace(/%2F/g, '/').replace(/%20/g, '+');
}

/** The address's tab part, starting with `&`; empty for a layout of one pane with one tab. */
export function layoutQuery(layout: L.Layout): string {
  if (layout.panes.length === 1 && layout.panes[0]!.tabs.length === 1) return '';
  const total = layout.panes.reduce((sum, p) => sum + p.grow, 0) || 1;
  let out = '';
  for (const pane of layout.panes) {
    out += `&pane=${Math.max(1, Math.round((pane.grow / total) * 100))}`;
    pane.tabs.forEach((tab, i) => (out += `&${i === pane.active ? 'front' : 'tab'}=${encodePath(tab.path)}`));
  }
  if (layout.focus > 0) out += `&focus=${layout.focus}`;
  return out;
}

/**
 * The tabs an address names, checked as a saved layout is (layout.ts's parseLayout: at most four
 * panes, no control characters, no repeats); null when it names none or they don't read.
 */
export function layoutFromSearch(search: string): L.Layout | null {
  const params = new URLSearchParams(search);
  if (!params.has('pane')) return null;
  const panes: { tabs: (string | null)[]; active: number; grow: number }[] = [];
  let focus = 0;
  for (const [key, value] of params) {
    if (key === 'pane') {
      const grow = Number(value);
      panes.push({ tabs: [], active: 0, grow: Number.isFinite(grow) && grow > 0 ? grow : 1 });
    } else if ((key === 'tab' || key === 'front') && panes.length) {
      const pane = panes[panes.length - 1]!;
      const path = value === '' ? null : value;
      // A tab named twice is one tab (as parseLayout keeps it), and `front=` finds it.
      let at = path === null ? -1 : pane.tabs.indexOf(path);
      if (at < 0 && pane.tabs.length < L.MAX_TABS) at = pane.tabs.push(path) - 1;
      if (key === 'front' && at >= 0) pane.active = at;
    } else if (key === 'focus') {
      focus = Number(value);
    }
    if (panes.length > L.MAX_PANES) return null;
  }
  const text = JSON.stringify({ panes, focus });
  return text.length > L.MAX_SAVED_CHARS ? null : L.parseLayout(text);
}
