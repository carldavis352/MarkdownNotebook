import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  clampSidebar,
  DEFAULT_FONT_SIZE,
  put,
  readFontSize,
  readLineWidth,
  readSidebarHidden,
  readSidebarWidth,
  readPalette,
  readSidebarSide,
  readTheme,
  PALETTE_KEY,
  SIDEBAR_DEFAULT,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  stepFontSize,
  THEME_KEY,
  type Store,
} from './prefs';

function memory(values: Record<string, string> = {}): Store {
  const map = new Map(Object.entries(values));
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
}

const broken: Store = {
  getItem: () => {
    throw new Error('storage is off');
  },
  setItem: () => {
    throw new Error('storage is full');
  },
  removeItem: () => undefined,
};

describe('appearance settings', () => {
  it('reads what it wrote', () => {
    const store = memory();
    put(store, THEME_KEY, 'dark');
    expect(readTheme(store)).toBe('dark');
    put(store, THEME_KEY, null);
    expect(readTheme(store)).toBe('system');
  });

  it('falls back to the defaults for values it did not write', () => {
    const store = memory({
      [THEME_KEY]: '<script>',
      'markdown-notebook.font-size': '9999',
      'markdown-notebook.line-width': 'enormous',
      'markdown-notebook.sidebar-width': 'abc',
      'markdown-notebook.sidebar-hidden': 'yes',
    });
    expect(readTheme(store)).toBe('system');
    expect(readFontSize(store)).toBe(DEFAULT_FONT_SIZE);
    expect(readLineWidth(store)).toBe('medium');
    expect(readSidebarWidth(store)).toBe(SIDEBAR_DEFAULT);
    expect(readSidebarHidden(store)).toBe(false);
    expect(readTheme(memory({ [THEME_KEY]: 'x'.repeat(10_000) }))).toBe('system');
    expect(readPalette(memory({ [PALETTE_KEY]: 'indigo' }))).toBe('classic');
    expect(readPalette(memory({ [PALETTE_KEY]: 'sage' }))).toBe('sage');
    expect(readSidebarSide(memory({ 'markdown-notebook.sidebar-side': 'right' }))).toBe('right');
    expect(readSidebarSide(memory({ 'markdown-notebook.sidebar-side': 'up' }))).toBe('left');
  });

  it('works with storage turned off or full', () => {
    expect(readTheme(broken)).toBe('system');
    expect(readTheme(null)).toBe('system');
    expect(() => put(broken, THEME_KEY, 'dark')).not.toThrow();
  });

  it('keeps the sidebar width and text size within bounds', () => {
    expect(clampSidebar(10)).toBe(SIDEBAR_MIN);
    expect(clampSidebar(10_000)).toBe(SIDEBAR_MAX);
    expect(clampSidebar(Number.NaN)).toBe(SIDEBAR_DEFAULT);
    expect(stepFontSize(16, 1)).toBe(17);
    expect(stepFontSize(22, 1)).toBe(22);
    expect(stepFontSize(13, -1)).toBe(13);
    expect(stepFontSize(99, -1)).toBe(15);
  });

  it('shares its theme key and values with the script that runs before the page is drawn', () => {
    const script = readFileSync(join(__dirname, '../../../public/theme.js'), 'utf8');
    expect(script).toContain(`'${THEME_KEY}'`);
    expect(script).toContain("theme === 'light' || theme === 'dark'");
    expect(script).toContain(`'${PALETTE_KEY}'`);
    expect(script).toContain("palette === 'sage'");
  });
});
