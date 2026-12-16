import { Component, computed, DestroyRef, inject, OnInit, signal, viewChild } from '@angular/core';
import { API, CURRENT_NOTEBOOK, DEFAULT_NOTEBOOK, notebookHome, rememberNotebook } from './api/notebooks';
import { describe, versionLabel, type Health } from './health';
import { HistoryPanelComponent } from './history/history-panel';
import { NotebookService } from './notebook.service';
import { takeFind } from './note-link';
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
  imports: [SidebarComponent, WorkspaceComponent, DialogComponent, QuickOpenComponent, HistoryPanelComponent, SettingsMenuComponent, SidebarEdgeComponent],
  template: `
    @if (ready()) {
      <div class="shell" [class.side-right]="prefs.sidebarSide() === 'right'" [style.grid-template-columns]="columns()">
        @if (prefs.sidebarHidden()) {
          <!-- What is left of the sidebar while it is hidden: the way back. -->
          <button type="button" class="rail" title="Show the menu (Ctrl+\\)" aria-label="Show the menu" data-testid="sidebar-show" (click)="prefs.setSidebarHidden(false)">
            {{ prefs.sidebarSide() === 'left' ? '»' : '«' }}
          </button>
        }
        <app-sidebar #sidebar class="sidebar" [notebookName]="health()?.notebook ?? ''" [hidden]="prefs.sidebarHidden()" />
        @if (!prefs.sidebarHidden()) {
          <app-sidebar-edge class="edge" />
        }
        <div class="main">
          <header class="top">
            <button type="button" class="find" title="Find a note by name, or make one (Ctrl+O or Ctrl+P)" (click)="notebook.finderOpen.set(true)">
              <span>Find or create a note</span> <kbd>Ctrl O</kbd>
            </button>
            <button
              type="button"
              class="tool"
              [class.on]="notebook.historyOpen()"
              [attr.aria-pressed]="notebook.historyOpen()"
              title="Versions of this note, and deleted notes"
              (click)="notebook.historyOpen.set(!notebook.historyOpen())"
            >
              History
            </button>
            <app-settings-menu [version]="version()" />
          </header>
          @if (notebook.notice(); as n) {
            <div class="notice" [class.error]="n.tone === 'error'" role="alert">
              <span>{{ n.text }}</span>
              <button type="button" class="close" aria-label="Dismiss" (click)="notebook.notice.set(null)">×</button>
            </div>
          }
          <app-workspace class="note" />
        </div>
        @if (notebook.historyOpen()) {
          <app-history-panel class="history-panel" />
        }
      </div>
      <app-quick-open />
    } @else {
      <main class="start">
        <div class="start-tools"><app-settings-menu [version]="version()" /></div>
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
    :host { display: block; height: 100vh; height: 100dvh; }
    .shell { display: grid; height: 100%; position: relative; }
    .main { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
    /* The bar over the notes: the finder, History and Appearance, in the original's quiet chrome. */
    .top {
      display: flex; align-items: center; gap: 8px; flex: none; min-height: 41px; box-sizing: border-box;
      padding: 4px 10px; border-bottom: 1px solid var(--border); background: var(--bg-sidebar);
    }
    /* Sidebar on the right: the same parts in the other order. */
    .side-right .sidebar, .side-right .rail { order: 4; }
    .side-right .edge { order: 3; }
    .side-right .main { order: 1; }
    .side-right .history-panel { order: 2; }
    .rail {
      border: 0; border-radius: 0; border-inline: 1px solid var(--border); padding: 0;
      background: var(--bg-sidebar); color: var(--text-secondary); font-size: 16px;
    }
    .rail:hover { background: var(--hover); color: var(--accent); }
    .find {
      margin: 0 auto; display: flex; align-items: center; gap: 10px; min-width: min(18rem, 50%);
      justify-content: space-between; color: var(--text-secondary); background: var(--surface);
    }
    .find kbd { font: inherit; font-size: 12px; color: var(--text-muted); }
    .tool.on { border-color: var(--accent); color: var(--accent); }
    .notice { display: flex; align-items: center; gap: 1rem; padding: 8px 16px; font-size: 13px; background: var(--info-bg); border-bottom: 1px solid var(--border); }
    .notice.error { background: var(--danger-bg); color: var(--danger); }
    .notice .close { margin-left: auto; border: 0; background: none; font-size: 1.2rem; color: inherit; }
    .note { flex: 1; min-height: 0; }
    [hidden] { display: none !important; }
    .history-panel { border-left: 1px solid var(--border); min-width: 0; min-height: 0; }
    .sidebar { background: var(--bg-sidebar); min-height: 0; }
    .start { max-width: 40rem; margin: 3rem auto; padding: 0 1.5rem; }
    .start-tools { display: flex; justify-content: flex-end; margin-bottom: 1rem; }
    .status {
      border: 1px solid var(--border); border-left: 4px solid var(--accent);
      background: var(--surface); border-radius: 8px; padding: 1rem 1.25rem;
    }
    .status.warn { border-left-color: var(--warn); }
    h1 { font-size: 18px; margin: 0 0 0.25rem; }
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
  /** The sidebar (unless hidden), the notes, and the history panel when it is open. */
  readonly columns = computed(() => {
    const side = this.prefs.sidebarHidden() ? '26px' : `${this.prefs.sidebarWidth()}px 6px`;
    const history = this.notebook.historyOpen() ? 'minmax(18rem, 26rem)' : '';
    const parts = this.prefs.sidebarSide() === 'left' ? [side, 'minmax(0, 1fr)', history] : ['minmax(0, 1fr)', history, side.split(' ').reverse().join(' ')];
    return parts.filter(Boolean).join(' ');
  });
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
    // The installed app's "Find" shortcut (a long press on its icon) opens at /?find=1.
    const find = takeFind(window.location.href);
    if (find !== null) window.history.replaceState(window.history.state, '', find);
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
      if (this.ready() && find !== null) this.notebook.finderOpen.set(true);
      // What version history leaves out (a folder that is a git repository, a huge file).
      const warning = this.health()?.history?.warning;
      if (warning && !this.notebook.notice()) this.notebook.notice.set({ text: warning, tone: 'info' });
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    }
  }
}
