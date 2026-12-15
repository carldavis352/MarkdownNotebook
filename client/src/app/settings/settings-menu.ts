import { Component, DestroyRef, ElementRef, inject, input, signal } from '@angular/core';
import { DEFAULT_FONT_SIZE, FONT_SIZES, LINE_WIDTHS, PALETTES, THEMES, type LineWidth, type Palette, type Theme } from './prefs';
import { UiPrefsService } from './ui-prefs.service';

/**
 * The Appearance button in the header and its panel: the theme and colours, the notes' text size and width,
 * and whether the sidebar shows. Changes apply at once and are remembered in this browser.
 */
@Component({
  selector: 'app-settings-menu',
  template: `
    <button
      type="button"
      class="open"
      aria-haspopup="true"
      aria-controls="appearance-panel"
      [attr.aria-expanded]="open()"
      [class.on]="open()"
      title="Theme, text size and layout"
      data-testid="appearance"
      (click)="open.set(!open())"
    >
      Appearance
    </button>
    @if (open()) {
      <div id="appearance-panel" class="panel" role="group" aria-label="Appearance" (keydown.escape)="close(true)">
        <fieldset>
          <legend>Theme</legend>
          <div class="segmented">
            @for (t of themes; track t.id) {
              <label [class.on]="prefs.theme() === t.id">
                <input type="radio" name="theme" [value]="t.id" [checked]="prefs.theme() === t.id" (change)="setTheme(t.id)" />
                {{ t.label }}
              </label>
            }
          </div>
          <p class="hint">System follows your computer's light or dark setting.</p>
        </fieldset>
        <fieldset>
          <legend>Colours</legend>
          <div class="segmented">
            @for (p of palettes; track p.id) {
              <label [class.on]="prefs.palette() === p.id">
                <input type="radio" name="palette" [value]="p.id" [checked]="prefs.palette() === p.id" (change)="setPalette(p.id)" />
                {{ p.label }}
              </label>
            }
          </div>
        </fieldset>
        <fieldset>
          <legend id="text-size">Text size</legend>
          <div class="row">
            <button type="button" aria-label="Smaller text" [disabled]="prefs.fontSize() === min" (click)="prefs.stepFontSize(-1)">A−</button>
            <output aria-labelledby="text-size" aria-live="polite">{{ prefs.fontSize() }} px</output>
            <button type="button" aria-label="Larger text" [disabled]="prefs.fontSize() === max" (click)="prefs.stepFontSize(1)">A+</button>
            @if (prefs.fontSize() !== base) {
              <button type="button" class="link" (click)="prefs.setFontSize(base)">Reset</button>
            }
          </div>
        </fieldset>
        <fieldset>
          <legend>Note width</legend>
          <div class="segmented">
            @for (w of widths; track w.id) {
              <label [class.on]="prefs.lineWidth() === w.id">
                <input type="radio" name="line-width" [value]="w.id" [checked]="prefs.lineWidth() === w.id" (change)="setWidth(w.id)" />
                {{ w.label }}
              </label>
            }
          </div>
        </fieldset>
        <fieldset>
          <legend>Sidebar</legend>
          <label class="check">
            <input type="checkbox" [checked]="!prefs.sidebarHidden()" (change)="prefs.setSidebarHidden(!prefs.sidebarHidden())" />
            Show the sidebar <kbd>Ctrl+\\</kbd>
          </label>
          <p class="hint">Drag its edge to make it wider or narrower.</p>
        </fieldset>
        @if (version()) {
          <p class="version">{{ version() }}</p>
        }
        <div class="foot">
          <button type="button" class="link" (click)="prefs.reset()">Reset all</button>
          <button type="button" (click)="close(true)">Done</button>
        </div>
      </div>
    }
  `,
  styles: `
    :host { position: relative; align-self: center; }
    .open.on { border-color: var(--accent); color: var(--accent); }
    .panel {
      position: absolute; right: 0; top: calc(100% + 6px); z-index: 20; width: 19rem;
      padding: 12px 14px; background: var(--bg-sidebar); border: 1px solid var(--border-strong);
      border-radius: 8px; box-shadow: 0 6px 20px var(--shadow); font-size: 13px;
    }
    .version { margin: 0 0 10px; color: var(--text-muted); font-size: 12px; }
    fieldset { border: 0; margin: 0 0 0.8rem; padding: 0; }
    legend { font-weight: 600; margin-bottom: 0.35rem; padding: 0; }
    .segmented { display: flex; border: 1px solid var(--border-strong); border-radius: 6px; overflow: hidden; background: var(--surface); }
    .segmented label { flex: 1; text-align: center; padding: 4px 6px; cursor: pointer; font-size: 13px; color: var(--text-secondary); }
    .segmented label + label { border-left: 1px solid var(--border-strong); }
    .segmented label.on { background: var(--selected); color: var(--text); }
    .segmented label:focus-within { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
    .segmented input { position: absolute; opacity: 0; width: 1px; height: 1px; margin: 0; }
    .row { display: flex; align-items: center; gap: 0.5rem; }
    .row button { padding: 0.15rem 0.6rem; }
    .row button:disabled { opacity: 0.45; cursor: default; }
    output { min-width: 3.5rem; text-align: center; }
    .check { display: flex; align-items: center; gap: 0.45rem; cursor: pointer; }
    kbd { font: inherit; font-size: 0.75rem; padding: 0 0.3rem; border: 1px solid var(--border-control); border-radius: 3px; color: var(--text-secondary); }
    .hint { margin: 0.3rem 0 0; color: var(--text-secondary); font-size: 0.8rem; }
    .foot { display: flex; justify-content: space-between; align-items: center; }
    .link { border: 0; background: none; color: var(--accent); padding: 0.15rem 0.2rem; text-decoration: underline; }
  `,
})
export class SettingsMenuComponent {
  readonly prefs = inject(UiPrefsService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly open = signal(false);
  /** The app's version, shown in the panel. */
  readonly version = input('');
  readonly themes = THEMES;
  readonly palettes = PALETTES;
  readonly widths = LINE_WIDTHS;
  readonly min = FONT_SIZES[0];
  readonly max = FONT_SIZES[FONT_SIZES.length - 1];
  readonly base = DEFAULT_FONT_SIZE;

  constructor() {
    // A click anywhere else closes the panel.
    const onDown = (ev: PointerEvent) => {
      if (this.open() && !this.host.nativeElement.contains(ev.target as Node)) this.close(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    inject(DestroyRef).onDestroy(() => document.removeEventListener('pointerdown', onDown, true));
  }

  setTheme(theme: Theme): void {
    this.prefs.setTheme(theme);
  }

  setPalette(palette: Palette): void {
    this.prefs.setPalette(palette);
  }

  setWidth(width: LineWidth): void {
    this.prefs.setLineWidth(width);
  }

  close(refocus: boolean): void {
    this.open.set(false);
    if (refocus) this.host.nativeElement.querySelector<HTMLElement>('.open')?.focus();
  }
}
