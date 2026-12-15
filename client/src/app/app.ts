import { Component, computed, DestroyRef, inject, OnInit, signal, viewChild } from '@angular/core';
import { API, CURRENT_NOTEBOOK, DEFAULT_NOTEBOOK, notebookHome, rememberNotebook } from './api/notebooks';
import { describe, versionLabel, type Health } from './health';
import { HistoryPanelComponent } from './history/history-panel';
import { NotebookService } from './notebook.service';
import { NotebookSwitcherComponent } from './notebooks/notebook-switcher';
import { QuickOpenComponent } from './search/quick-open';
import { DialogComponent } from './shared/dialog';
import { SettingsMenuComponent } from './settings/settings-menu';
import { SidebarEdgeComponent } from './settings/sidebar-edge';
import { UiPrefsService } from './settings/ui-prefs.service';
import { SidebarComponent } from './workspace/sidebar';
import { WorkspaceComponent } from './workspace/workspace';

/**
 * The app shell. With a notes folder ready: the folder tree beside the open notes. Without one:
 * the start page, saying what is wrong and what to do.
 */
@Component({
  selector: 'app-root',
  imports: [NotebookSwitcherComponent, SidebarComponent, WorkspaceComponent, DialogComponent, QuickOpenComponent, HistoryPanelComponent, SettingsMenuComponent, SidebarEdgeComponent],
  template: `
    <header class="top">
      @if (ready()) {
        <button
          type="button"
          class="toggle"
          [attr.aria-label]="prefs.sidebarHidden() ? 'Show the sidebar' : 'Hide the sidebar'"
          [attr.aria-pressed]="!prefs.sidebarHidden()"
          [title]="toggleTitle()"
          data-testid="sidebar-toggle"
          (click)="prefs.setSidebarHidden(!prefs.sidebarHidden())"
        >
          <span aria-hidden="true">☰</span>
        </button>
      }
      <span class="brand">Markdown Notebook</span>
      @if (health()) {
        <app-notebook-switcher class="notebook" [fallbackName]="health()?.notebook ?? null" />
      }
      <span class="spacer"></span>
      @if (ready()) {
        <button type="button" class="find" title="Find a note by name, or make one (Ctrl+O or Ctrl+P)" (click)="notebook.finderOpen.set(true)">
          Find or create a note… <kbd>Ctrl+O</kbd>
        </button>
        <button
          type="button"
          class="history"
          [class.on]="notebook.historyOpen()"
          [attr.aria-pressed]="notebook.historyOpen()"
          title="Versions of this note, and deleted notes"
          (click)="notebook.historyOpen.set(!notebook.historyOpen())"
        >
          History
        </button>
      }
      <app-settings-menu />
      @if (health()) {
        <span class="version">{{ version() }}</span>
      }
    </header>
    @if (notebook.notice(); as n) {
      <div class="notice" [class.error]="n.tone === 'error'" role="alert">
        <span>{{ n.text }}</span>
        <button type="button" class="close" aria-label="Dismiss" (click)="notebook.notice.set(null)">×</button>
      </div>
    }
    @if (ready()) {
      <div class="workspace" [style.grid-template-columns]="columns()">
        <app-sidebar #sidebar class="sidebar" [hidden]="prefs.sidebarHidden()" />
        @if (!prefs.sidebarHidden()) {
          <app-sidebar-edge />
        }
        <app-workspace class="note" />
        @if (notebook.historyOpen()) {
          <app-history-panel class="history-panel" />
        }
      </div>
      <app-quick-open />
    } @else {
      <main class="start">
        @if (loaded()) {
          <section class="status" [class.warn]="status().tone === 'warn'" role="status">
            <h1>{{ status().title }}</h1>
            <p>{{ status().detail }}</p>
          </section>
        } @else {
          <p class="next">Loading…</p>
        }
      </main>
    }
    <app-dialog />
  `,
  styles: `
    :host { display: flex; flex-direction: column; height: 100vh; }
    .top {
      display: flex; align-items: baseline; gap: 0.75rem; flex: none;
      padding: 0.6rem 1.25rem; border-bottom: 1px solid var(--border); background: var(--header-bg);
    }
    .brand { font-weight: 600; font-size: 1.05rem; }
    .notebook::before { content: '·'; margin-right: 0.3rem; color: var(--text-secondary); }
    .spacer { flex: 1; }
    .version { color: var(--text-secondary); font-size: 0.85rem; margin-left: 0.5rem; }
    .toggle { align-self: center; border: 0; background: none; padding: 0.1rem 0.45rem; font-size: 1.05rem; line-height: 1.2; color: var(--text-secondary); }
    .toggle:hover { color: var(--text); background: var(--hover); }
    .history { align-self: center; font-size: 0.85rem; padding: 0.2rem 0.6rem; }
    .history.on { background: var(--selected); }
    .find {
      align-self: center; min-width: 16rem; text-align: left; display: flex; justify-content: space-between; gap: 1rem;
      color: var(--text-secondary); font-size: 0.85rem; padding: 0.2rem 0.6rem; background: var(--bg);
    }
    .find kbd { font: inherit; font-size: 0.75rem; padding: 0 0.3rem; border: 1px solid var(--border-control); border-radius: 3px; }
    .notice { display: flex; align-items: center; gap: 1rem; padding: 0.45rem 1.25rem; background: var(--info-bg); border-bottom: 1px solid var(--border); }
    .notice.error { background: var(--danger-bg); color: var(--danger); }
    .notice .close { margin-left: auto; border: 0; background: none; font-size: 1.2rem; color: inherit; }
    .workspace { flex: 1; min-height: 0; display: grid; position: relative; }
    [hidden] { display: none !important; }
    .history-panel { border-left: 1px solid var(--border); min-width: 0; }
    .sidebar { border-right: 1px solid var(--border); background: var(--bg-sidebar); }
    .note { min-width: 0; }
    .start { max-width: 40rem; margin: 3rem auto; padding: 0 1.5rem; }
    .status {
      border: 1px solid var(--border); border-left: 4px solid var(--accent);
      background: var(--surface); border-radius: 6px; padding: 1rem 1.25rem;
    }
    .status.warn { border-left-color: var(--warn); }
    h1 { font-size: 1.25rem; margin: 0 0 0.25rem; }
    p { margin: 0; }
    .next { color: var(--text-secondary); margin-top: 1.5rem; }
  `,
})
export class App implements OnInit {
  readonly notebook = inject(NotebookService);
  readonly health = signal<Health | null>(null);
  readonly error = signal<string | null>(null);
  readonly loaded = computed(() => this.health() !== null || this.error() !== null);
  readonly ready = computed(() => this.health()?.notes === 'ready');
  readonly status = computed(() => describe(this.health(), this.error()));
  readonly prefs = inject(UiPrefsService);
  readonly toggleTitle = computed(() => `${this.prefs.sidebarHidden() ? 'Show' : 'Hide'} the sidebar (Ctrl+\\)`);
  /** The sidebar (unless hidden), the notes, and the history panel when it is open. */
  readonly columns = computed(() =>
    [this.prefs.sidebarHidden() ? '' : `${this.prefs.sidebarWidth()}px`, 'minmax(0, 1fr)', this.notebook.historyOpen() ? 'minmax(18rem, 26rem)' : ''].filter(Boolean).join(' '),
  );
  readonly version = computed(() => versionLabel(this.health()?.version ?? ''));
  private readonly sidebar = viewChild<SidebarComponent>('sidebar');

  constructor() {
    // Before the editor sees the keys: Ctrl+O would otherwise be the browser's "open file".
    const onKey = (ev: KeyboardEvent) => this.shortcut(ev);
    window.addEventListener('keydown', onKey, true);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('keydown', onKey, true));
  }

  /** Ctrl+O or Ctrl+P: find or create a note. Ctrl+Shift+F: the search box. Ctrl+\: show or hide the sidebar. (Cmd on a Mac.) */
  shortcut(ev: KeyboardEvent): void {
    if (!this.ready() || !(ev.ctrlKey || ev.metaKey) || ev.altKey) return;
    const key = ev.key.toLowerCase();
    if (!ev.shiftKey && (key === 'o' || key === 'p')) {
      ev.preventDefault();
      ev.stopPropagation();
      this.notebook.finderOpen.set(true);
    } else if (ev.shiftKey && key === 'f') {
      ev.preventDefault();
      ev.stopPropagation();
      this.prefs.setSidebarHidden(false);
      setTimeout(() => this.sidebar()?.focusSearch());
    } else if (!ev.shiftKey && key === '\\') {
      ev.preventDefault();
      ev.stopPropagation();
      this.prefs.setSidebarHidden(!this.prefs.sidebarHidden());
    }
  }

  async ngOnInit(): Promise<void> {
    try {
      const res = await fetch(`${API}/health`, { headers: { Accept: 'application/json' } });
      // A notebook that was removed (in another tab, say): back to config.json's.
      if (res.status === 404 && CURRENT_NOTEBOOK !== DEFAULT_NOTEBOOK) {
        rememberNotebook(DEFAULT_NOTEBOOK);
        window.location.replace(notebookHome(DEFAULT_NOTEBOOK));
        return;
      }
      if (!res.ok) throw new Error(`The server answered ${res.status}.`);
      rememberNotebook(CURRENT_NOTEBOOK);
      this.health.set((await res.json()) as Health);
      if (this.ready()) await this.notebook.load();
      // What version history leaves out (a folder that is a git repository, a huge file).
      const warning = this.health()?.history?.warning;
      if (warning && !this.notebook.notice()) this.notebook.notice.set({ text: warning, tone: 'info' });
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    }
  }
}
