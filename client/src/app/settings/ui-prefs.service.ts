import { computed, effect, Injectable, signal } from '@angular/core';
import * as P from './prefs';

function browserStore(): P.Store | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * The appearance settings (see prefs.ts), applied to the page as they change: the theme as
 * `data-theme` and the palette as `data-palette` on <html>, the text size and note width as CSS variables that the note styles use.
 * public/theme.js has already set the theme before the page was first drawn.
 */
@Injectable({ providedIn: 'root' })
export class UiPrefsService {
  private readonly store = browserStore();
  readonly theme = signal<P.Theme>(P.readTheme(this.store));
  readonly palette = signal<P.Palette>(P.readPalette(this.store));
  readonly fontSize = signal(P.readFontSize(this.store));
  readonly lineWidth = signal<P.LineWidth>(P.readLineWidth(this.store));
  readonly sidebarWidth = signal(P.readSidebarWidth(this.store));
  readonly sidebarHidden = signal(P.readSidebarHidden(this.store));
  readonly sidebarSide = signal<P.Side>(P.readSidebarSide(this.store));
  /** The system's own light or dark setting, followed as it changes. */
  private readonly systemDark = signal(false);
  /** Whether the page shows dark now: the theme chosen, or the system's when none is. */
  readonly dark = computed(() => (this.theme() === 'system' ? this.systemDark() : this.theme() === 'dark'));

  constructor() {
    if (typeof document === 'undefined') return;
    if (typeof matchMedia === 'function') {
      const query = matchMedia('(prefers-color-scheme: dark)');
      this.systemDark.set(query.matches);
      query.addEventListener?.('change', (e) => this.systemDark.set(e.matches));
    }
    const root = document.documentElement;
    effect(() => {
      const theme = this.theme();
      if (theme === 'system') root.removeAttribute('data-theme');
      else root.setAttribute('data-theme', theme);
      if (this.palette() === 'classic') root.removeAttribute('data-palette');
      else root.setAttribute('data-palette', this.palette());
      // The phone's status bar (and an installed app's title bar) takes the top bar's colour of
      // the theme chosen here, as in the original, not only the system's light or dark.
      this.dark();
      const colour = getComputedStyle(root).getPropertyValue('--bg-sidebar').trim();
      if (colour) document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => meta.setAttribute('content', colour));
    });
    effect(() => root.style.setProperty('--note-font-size', `${this.fontSize()}px`));
    effect(() => root.style.setProperty('--note-width', P.LINE_WIDTHS.find((w) => w.id === this.lineWidth())!.css));
  }

  setTheme(theme: P.Theme): void {
    this.theme.set(theme);
    P.put(this.store, P.THEME_KEY, theme === 'system' ? null : theme);
  }

  setPalette(palette: P.Palette): void {
    this.palette.set(palette);
    P.put(this.store, P.PALETTE_KEY, palette === 'classic' ? null : palette);
  }

  setFontSize(size: number): void {
    this.fontSize.set(size);
    P.put(this.store, P.FONT_KEY, size === P.DEFAULT_FONT_SIZE ? null : String(size));
  }

  stepFontSize(step: 1 | -1): void {
    this.setFontSize(P.stepFontSize(this.fontSize(), step));
  }

  setLineWidth(width: P.LineWidth): void {
    this.lineWidth.set(width);
    P.put(this.store, P.WIDTH_KEY, width === 'medium' ? null : width);
  }

  /** While dragging: shown at once, remembered with `saveSidebarWidth` when the drag ends. */
  setSidebarWidth(px: number): void {
    this.sidebarWidth.set(P.clampSidebar(px));
  }

  saveSidebarWidth(): void {
    const px = this.sidebarWidth();
    P.put(this.store, P.SIDEBAR_WIDTH_KEY, px === P.SIDEBAR_DEFAULT ? null : String(px));
  }

  setSidebarHidden(hidden: boolean): void {
    this.sidebarHidden.set(hidden);
    P.put(this.store, P.SIDEBAR_HIDDEN_KEY, hidden ? '1' : null);
  }

  setSidebarSide(side: P.Side): void {
    this.sidebarSide.set(side);
    P.put(this.store, P.SIDEBAR_SIDE_KEY, side === 'left' ? null : side);
  }

  /** The sidebar's ☾/☀ button: the other of light and dark, chosen from now on. */
  toggleDark(): void {
    this.setTheme(this.dark() ? 'light' : 'dark');
  }

  /** Back to how the app comes. */
  reset(): void {
    this.setTheme('system');
    this.setPalette('classic');
    this.setFontSize(P.DEFAULT_FONT_SIZE);
    this.setLineWidth('medium');
    this.setSidebarWidth(P.SIDEBAR_DEFAULT);
    this.saveSidebarWidth();
    this.setSidebarHidden(false);
    this.setSidebarSide('left');
  }
}
