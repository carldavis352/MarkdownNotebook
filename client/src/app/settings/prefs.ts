/**
 * How the app looks in this browser: the theme and colour palette, the size of the notes' text, how wide a note is
 * drawn, and the sidebar. Kept in localStorage, each under its own key; a value the app did not
 * write is ignored and the default used.
 *
 * The theme and palette keys are also read by public/theme.js, before the page is drawn: keep the two in step.
 */

export type Theme = 'system' | 'light' | 'dark';
export type Palette = 'classic' | 'sage';
export type LineWidth = 'narrow' | 'medium' | 'wide' | 'full';

export const THEME_KEY = 'markdown-notebook.theme';
export const PALETTE_KEY = 'markdown-notebook.palette';
export const FONT_KEY = 'markdown-notebook.font-size';
export const WIDTH_KEY = 'markdown-notebook.line-width';
export const SIDEBAR_WIDTH_KEY = 'markdown-notebook.sidebar-width';
export const SIDEBAR_HIDDEN_KEY = 'markdown-notebook.sidebar-hidden';
export const SIDEBAR_SIDE_KEY = 'markdown-notebook.sidebar-side';
export type Side = 'left' | 'right';

export const THEMES: { id: Theme; label: string }[] = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

/** Classic has the original app's colours; Sage is green. */
export const PALETTES: { id: Palette; label: string }[] = [
  { id: 'classic', label: 'Classic' },
  { id: 'sage', label: 'Sage' },
];

/** The note's text size in pixels. */
export const FONT_SIZES = [13, 14, 15, 16, 17, 18, 20, 22] as const;
export const DEFAULT_FONT_SIZE = 16;

export const LINE_WIDTHS: { id: LineWidth; label: string; css: string }[] = [
  { id: 'narrow', label: 'Narrow', css: '38rem' },
  { id: 'medium', label: 'Medium', css: '46rem' },
  { id: 'wide', label: 'Wide', css: '60rem' },
  { id: 'full', label: 'Full width', css: 'none' },
];

/** The sidebar's width in pixels. */
export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 600;
export const SIDEBAR_DEFAULT = 300;

export interface Store {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function readTheme(store: Store | null): Theme {
  const v = get(store, THEME_KEY);
  return v === 'light' || v === 'dark' ? v : 'system';
}

export function readPalette(store: Store | null): Palette {
  return get(store, PALETTE_KEY) === 'sage' ? 'sage' : 'classic';
}

export function readFontSize(store: Store | null): number {
  const v = Number(get(store, FONT_KEY));
  return (FONT_SIZES as readonly number[]).includes(v) ? v : DEFAULT_FONT_SIZE;
}

export function readLineWidth(store: Store | null): LineWidth {
  const v = get(store, WIDTH_KEY);
  return LINE_WIDTHS.find((w) => w.id === v)?.id ?? 'medium';
}

export function readSidebarWidth(store: Store | null): number {
  const raw = get(store, SIDEBAR_WIDTH_KEY);
  return raw === null ? SIDEBAR_DEFAULT : clampSidebar(Number(raw));
}

export function readSidebarSide(store: Store | null): Side {
  return get(store, SIDEBAR_SIDE_KEY) === 'right' ? 'right' : 'left';
}

export function readSidebarHidden(store: Store | null): boolean {
  return get(store, SIDEBAR_HIDDEN_KEY) === '1';
}

export function clampSidebar(px: number): number {
  return Number.isFinite(px) ? Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, px))) : SIDEBAR_DEFAULT;
}

/** The next text size up (`step` 1) or down (-1), staying in the list. */
export function stepFontSize(size: number, step: 1 | -1): number {
  const at = FONT_SIZES.indexOf(size as (typeof FONT_SIZES)[number]);
  const from = at < 0 ? FONT_SIZES.indexOf(DEFAULT_FONT_SIZE) : at;
  return FONT_SIZES[Math.min(FONT_SIZES.length - 1, Math.max(0, from + step))]!;
}

function get(store: Store | null, key: string): string | null {
  try {
    const v = store?.getItem(key) ?? null;
    return v !== null && v.length <= 16 ? v : null;
  } catch {
    return null;
  }
}

/** Remember a value; the default is not stored. Storage that is full or off is no matter. */
export function put(store: Store | null, key: string, value: string | null): void {
  try {
    if (value === null) store?.removeItem(key);
    else store?.setItem(key, value);
  } catch {
    // The setting lasts as long as the page.
  }
}
