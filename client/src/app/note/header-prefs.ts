import { Injectable, signal, type WritableSignal } from '@angular/core';

const FOLDED_KEY = 'markdown-notebook.header-folded';
const PROPERTIES_KEY = 'markdown-notebook.properties-open';

/**
 * How the note header is shown, the same for every note and every pane, and remembered in this
 * browser: folded to its one line or not (folded at first on a phone, where the whole header would
 * take a third of the screen), and whether the properties editor is open under it.
 */
@Injectable({ providedIn: 'root' })
export class HeaderPrefs {
  readonly folded = signal(read(FOLDED_KEY, isPhone()));
  readonly propertiesOpen = signal(read(PROPERTIES_KEY, false));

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
