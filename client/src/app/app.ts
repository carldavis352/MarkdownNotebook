import { Component, computed, OnInit, signal } from '@angular/core';
import { describe, versionLabel, type Health } from './health';

/** The app shell. For now: the app's name, its version, and whether a notes folder is ready. */
@Component({
  selector: 'app-root',
  template: `
    <header>
      <span class="brand">Markdown Notebook</span>
      @if (health()) {
        <span class="version">{{ version() }}</span>
      }
    </header>
    <main>
      @if (loaded()) {
        <section class="status" [class.warn]="status().tone === 'warn'" role="status">
          <h1>{{ status().title }}</h1>
          <p>{{ status().detail }}</p>
        </section>
        <p class="next">Notes, folders and the editor come next: see the roadmap.</p>
      } @else {
        <p class="next">Loading…</p>
      }
    </main>
  `,
  styles: `
    :host { display: block; }
    header {
      display: flex; align-items: baseline; gap: 0.75rem;
      padding: 0.75rem 1.5rem; border-bottom: 1px solid var(--line); background: var(--panel);
    }
    .brand { font-weight: 600; font-size: 1.1rem; }
    .version { color: var(--muted); font-size: 0.9rem; }
    main { max-width: 40rem; margin: 3rem auto; padding: 0 1.5rem; }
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
  readonly health = signal<Health | null>(null);
  readonly error = signal<string | null>(null);
  readonly loaded = computed(() => this.health() !== null || this.error() !== null);
  readonly status = computed(() => describe(this.health(), this.error()));
  readonly version = computed(() => versionLabel(this.health()?.version ?? ''));

  async ngOnInit(): Promise<void> {
    try {
      const res = await fetch('/api/health', { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`The server answered ${res.status}.`);
      this.health.set((await res.json()) as Health);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    }
  }
}
