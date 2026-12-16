import { Component, ElementRef, inject, signal, viewChild } from '@angular/core';
import { NotebooksApi } from '../api/notebooks';
import { NotebookService } from '../notebook.service';

/** The recommended layout's folders, as the dialogs describe them. */
export const LAYOUT_LINES: readonly { folder: string; what: string }[] = [
  { folder: 'Atlas', what: 'knowledge: what you know and keep' },
  { folder: 'Calendar', what: 'time: daily notes, and what was done when' },
  { folder: 'Efforts', what: 'things to do: projects and tasks' },
  { folder: 'AIOS', what: 'for AI: instructions, skills, and templates' },
  { folder: 'private', what: 'yours alone: AI apps never see it' },
];

/** Where a "not now" for one notebook is remembered in this browser. */
const DISMISSED = 'markdown-notebook:layout-offer:';

/** Don't offer the layout for this notebook again in this browser (it was turned down when adding it). */
export function dismissLayoutOffer(id: string): void {
  try {
    localStorage.setItem(DISMISSED + id, '1');
  } catch {
    // storage switched off: the offer may come once more
  }
}

/**
 * The recommended layout, offered: once when a notebook has nothing in it yet (the first run, or
 * a notebook made empty), and on request from the notebook menu, which adds whatever folders are
 * missing. The server makes them; it never changes a file that is there (see server
 * notebooks/layout.ts).
 */
@Component({
  selector: 'app-notebook-layout',
  template: `
    <dialog #box class="layout" aria-labelledby="layout-title" (cancel)="close($event)" data-testid="layout-dialog">
      <form method="dialog" (submit)="submit($event)">
        <h2 id="layout-title">{{ mode() === 'first' ? 'Set up “' + name() + '”' : 'Add the recommended folders?' }}</h2>
        @if (mode() === 'first') {
          <p class="intro">This notebook is empty. Start it with folders for each kind of note?</p>
          <label class="check">
            <input type="checkbox" name="useLayout" [checked]="use()" (change)="use.set(checked($event))" data-testid="layout-use" />
            Use the recommended layout
          </label>
        } @else {
          <p class="intro">These will be made in “{{ name() }}”. Nothing already there is moved or changed:</p>
        }
        <ul class="folders" [class.off]="mode() === 'first' && !use()">
          @for (line of lines(); track line.folder) {
            <li><strong>{{ line.folder }}/</strong> {{ line.what }}</li>
          }
        </ul>
        @if (mode() === 'first') {
          <p class="hint">Daily notes go in Calendar and templates in AIOS/templates. AI apps may read Atlas, Calendar, Efforts and AIOS, and change only AIOS; you can change that in the notebook’s settings.</p>
        } @else {
          <p class="hint">Daily notes and AI access stay as they are set; the notebook’s settings change them.</p>
        }
        @if (problem()) {
          <p class="problem" role="alert">{{ problem() }}</p>
        }
        <div class="buttons">
          <button type="button" (click)="close()">{{ mode() === 'first' ? 'Not now' : 'Cancel' }}</button>
          <button type="submit" class="primary" [disabled]="busy()" data-testid="layout-confirm">{{ mode() === 'first' ? 'Continue' : 'Add folders' }}</button>
        </div>
      </form>
    </dialog>
  `,
  styles: `
    dialog {
      white-space: normal; font-weight: normal; text-align: left; box-sizing: border-box;
      border: 1px solid var(--border); border-radius: 8px; padding: 1.25rem 1.5rem; width: 30rem; max-width: calc(100vw - 2rem);
      background: var(--surface-overlay); color: var(--text); box-shadow: 0 10px 30px var(--shadow);
    }
    dialog::backdrop { background: var(--backdrop); }
    h2 { margin: 0 0 0.75rem; font-size: 1.1rem; }
    .intro { margin: 0 0 0.6rem; color: var(--text-secondary); }
    label.check { display: flex; align-items: center; gap: 0.5rem; font-size: 0.9rem; cursor: pointer; margin: 0 0 0.5rem; }
    .folders { margin: 0 0 0.6rem; padding: 0.5rem 0.6rem 0.5rem 1.6rem; font-size: 0.9rem; background: var(--bg); border: 1px solid var(--border); border-radius: 4px; }
    .folders li { margin: 0.15rem 0; color: var(--text-secondary); }
    .folders strong { color: var(--text); font-weight: 600; }
    .folders.off { opacity: 0.5; }
    .hint { margin: 0; color: var(--text-secondary); font-size: 0.85rem; }
    .problem { color: var(--danger); margin: 0.6rem 0 0; font-size: 0.9rem; }
    .buttons { display: flex; justify-content: flex-end; gap: 0.5rem; margin-top: 1.25rem; }
  `,
})
export class NotebookLayoutComponent {
  private readonly api = new NotebooksApi();
  private readonly notebook = inject(NotebookService);
  private readonly box = viewChild.required<ElementRef<HTMLDialogElement>>('box');
  readonly mode = signal<'first' | 'add'>('first');
  readonly name = signal('');
  readonly use = signal(true);
  readonly lines = signal<{ folder: string; what: string }[]>([]);
  readonly problem = signal<string | null>(null);
  readonly busy = signal(false);
  private id = '';

  /** Offer the layout for a notebook with nothing in it, unless it was put off in this browser. */
  async offerIfEmpty(id: string, name: string): Promise<void> {
    try {
      if (localStorage.getItem(DISMISSED + id)) return;
      const state = await this.api.layout(id);
      if (!state.empty) return;
    } catch {
      return; // no folder yet, or not reachable: nothing to offer
    }
    this.show('first', id, name, LAYOUT_LINES);
  }

  /** The notebook menu's command: say what is missing, and add it when asked. */
  async addMissing(id: string, name: string): Promise<void> {
    try {
      const state = await this.api.layout(id);
      const folders = state.missing.filter((m) => m.endsWith('/')).map((m) => m.slice(0, -1));
      const templates = state.missing.filter((m) => !m.endsWith('/'));
      if (!state.missing.length) {
        this.notebook.notice.set({ text: `“${name}” already has the recommended folders.`, tone: 'info' });
        return;
      }
      const lines = LAYOUT_LINES.filter((l) => folders.includes(l.folder));
      if (templates.length) lines.push({ folder: 'AIOS/templates', what: `starter templates (${templates.map((t) => t.slice(t.lastIndexOf('/') + 1, -3)).join(', ')})` });
      this.show('add', id, name, lines);
    } catch (err) {
      this.notebook.fail(err);
    }
  }

  private show(mode: 'first' | 'add', id: string, name: string, lines: readonly { folder: string; what: string }[]): void {
    this.mode.set(mode);
    this.id = id;
    this.name.set(name);
    this.use.set(true);
    this.lines.set([...lines]);
    this.problem.set(null);
    this.box().nativeElement.showModal();
  }

  close(ev?: Event): void {
    ev?.preventDefault();
    if (this.mode() === 'first') dismissLayoutOffer(this.id);
    this.box().nativeElement.close();
  }

  checked(ev: Event): boolean {
    return (ev.target as HTMLInputElement).checked;
  }

  async submit(ev: Event): Promise<void> {
    ev.preventDefault();
    if (this.busy()) return;
    if (this.mode() === 'first' && !this.use()) {
      this.close();
      return;
    }
    this.busy.set(true);
    this.problem.set(null);
    try {
      const done = await this.api.applyLayout(this.id, this.mode() === 'first');
      this.box().nativeElement.close();
      // Today, templates and the tree follow at once.
      this.notebook.settings.set(await this.notebook.api.settings());
      await this.notebook.refresh();
      this.notebook.notice.set({ text: done.made.length ? `Added ${done.made.length === 1 ? 'one folder or template' : `${done.made.length} folders and templates`}.` : 'Nothing was missing.', tone: 'info' });
    } catch (err) {
      this.problem.set(err instanceof Error ? err.message : String(err));
    } finally {
      this.busy.set(false);
    }
  }
}
