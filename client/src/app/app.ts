import { Component, computed, inject, OnInit, signal } from '@angular/core';
import { describe, versionLabel, type Health } from './health';
import { NoteViewComponent } from './note/note-view';
import { NotebookService } from './notebook.service';
import { DialogComponent } from './shared/dialog';
import { TreeSidebarComponent } from './tree/tree-sidebar';

/**
 * The app shell. With a notes folder ready: the folder tree beside the open note. Without one:
 * the start page, saying what is wrong and what to do.
 */
@Component({
  selector: 'app-root',
  imports: [TreeSidebarComponent, NoteViewComponent, DialogComponent],
  template: `
    <header class="top">
      <span class="brand">Markdown Notebook</span>
      @if (ready()) {
        <span class="notebook" title="Notebook">{{ health()?.notebook }}</span>
      }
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
      <div class="workspace">
        <app-tree-sidebar class="sidebar" />
        <app-note-view class="note" />
      </div>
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
      padding: 0.6rem 1.25rem; border-bottom: 1px solid var(--line); background: var(--panel);
    }
    .brand { font-weight: 600; font-size: 1.05rem; }
    .notebook { color: var(--text); font-size: 0.95rem; }
    .notebook::before { content: '·'; margin-right: 0.75rem; color: var(--muted); }
    .version { color: var(--muted); font-size: 0.85rem; margin-left: auto; }
    .notice { display: flex; align-items: center; gap: 1rem; padding: 0.45rem 1.25rem; background: var(--info-bg); border-bottom: 1px solid var(--line); }
    .notice.error { background: var(--danger-bg); color: var(--danger); }
    .notice .close { margin-left: auto; border: 0; background: none; font-size: 1.2rem; color: inherit; }
    .workspace { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(14rem, 18rem) 1fr; }
    .sidebar { border-right: 1px solid var(--line); background: var(--sidebar); }
    .note { min-width: 0; }
    .start { max-width: 40rem; margin: 3rem auto; padding: 0 1.5rem; }
    .status {
      border: 1px solid var(--line); border-left: 4px solid var(--accent);
      background: var(--panel); border-radius: 6px; padding: 1rem 1.25rem;
    }
    .status.warn { border-left-color: var(--warn); }
    h1 { font-size: 1.25rem; margin: 0 0 0.25rem; }
    p { margin: 0; }
    .next { color: var(--muted); margin-top: 1.5rem; }
  `,
})
export class App implements OnInit {
  readonly notebook = inject(NotebookService);
  readonly health = signal<Health | null>(null);
  readonly error = signal<string | null>(null);
  readonly loaded = computed(() => this.health() !== null || this.error() !== null);
  readonly ready = computed(() => this.health()?.notes === 'ready');
  readonly status = computed(() => describe(this.health(), this.error()));
  readonly version = computed(() => versionLabel(this.health()?.version ?? ''));

  async ngOnInit(): Promise<void> {
    try {
      const res = await fetch('/api/health', { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`The server answered ${res.status}.`);
      this.health.set((await res.json()) as Health);
      if (this.ready()) await this.notebook.refresh();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    }
  }
}
