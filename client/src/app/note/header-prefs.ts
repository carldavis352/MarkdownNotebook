import { Injectable, signal, type WritableSignal } from '@angular/core';

const FOLDED_KEY = 'markdown-notebook.header-folded';
const PROPERTIES_KEY = 'markdown-notebook.properties-open';
const AUTOSAVE_KEY = 'markdown-notebook.auto-save';

/**
 * How the note header is shown, the same for every note and every pane, and remembered in this
 * browser: folded to its one line or not (folded at first on a phone, where the whole header would
 * take a third of the screen), whether the properties editor is open under it, and Auto-save (off
 * at first, as in the original app: a note is saved with Save or Ctrl+S).
 */
@Injectable({ providedIn: 'root' })
export class HeaderPrefs {
  readonly folded = signal(read(FOLDED_KEY, isPhone()));
  readonly propertiesOpen = signal(read(PROPERTIES_KEY, false));
  readonly autoSave = signal(read(AUTOSAVE_KEY, false));

  setAutoSave(on: boolean): void {
    write(this.autoSave, AUTOSAVE_KEY, on);
  }

  setFolded(on: boolean): void {
    write(this.folded, FOLDED_KEY, on);
  }

  setPropertiesOpen(on: boolean): void {
    write(this.propertiesOpen, PROPERTIES_KEY, on);
  }
}

/** The width at which the app takes its phone layout. */
export function isPhone(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(max-width: 720px)').matches;
}

function read(key: string, fallback: boolean): boolean {
  try {
    const saved = localStorage.getItem(key);
    return saved === null ? fallback : saved === '1';
  } catch {
    return fallback;
  }
}

function write(pref: WritableSignal<boolean>, key: string, on: boolean): void {
  pref.set(on);
  try {
    localStorage.setItem(key, on ? '1' : '0');
  } catch {
    // No storage (a private window, say): remembered until the page is closed.
  }
}
