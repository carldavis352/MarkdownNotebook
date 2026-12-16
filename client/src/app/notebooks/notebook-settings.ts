import { Component, ElementRef, inject, signal, viewChild } from '@angular/core';
import { NotebooksApi, RECOMMENDED_AI, type AiRules, type NotebookSettings } from '../api/notebooks';
import { NotebookService } from '../notebook.service';

/** Each line a path or pattern; blank lines dropped. */
export function excludeLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

/**
 * The notebook settings dialog, from the notebook menu: version history on or off, the folders for
 * daily notes, templates and attachments, what is never synced, and what AI apps may reach. The server checks every value
 * as it checks config.json's, and saves them for this notebook (notebooks.json, in the app's own
 * folder); they apply at once.
 */
@Component({
  selector: 'app-notebook-settings',
  template: `
    <dialog #box aria-labelledby="nb-settings-title" (cancel)="close($event)" data-testid="notebook-settings">
      <form method="dialog" (submit)="save($event)">
        <h2 id="nb-settings-title">Settings for “{{ name() }}”</h2>
        @if (form(); as f) {
          <fieldset>
            <legend>Version history</legend>
            <label class="check">
              <input type="checkbox" name="history" [checked]="f.history" (change)="set('history', checked($event))" data-testid="settings-history" />
              Keep version history of this notebook on this computer
            </label>
            @if (!f.history && wasOn()) {
              <p class="hint warn">The history saved so far is kept, not deleted. Turn this on again to carry on from it.</p>
            }
          </fieldset>
          <fieldset>
            <legend>Folders</legend>
            <label>Today’s notes go in
              <input name="dailyFolder" [value]="f.dailyFolder" (input)="set('dailyFolder', value($event))" autocomplete="off" spellcheck="false" data-testid="settings-daily" />
            </label>
            <label>Templates
              <input name="templatesFolder" [value]="f.templatesFolder" (input)="set('templatesFolder', value($event))" autocomplete="off" spellcheck="false" />
            </label>
            <label>Attachments
              <input name="attachmentsDir" [value]="f.attachmentsDir" (input)="set('attachmentsDir', value($event))" autocomplete="off" spellcheck="false" />
            </label>
            <p class="hint">Folders inside the notebook, with / between folders, such as Journal/Daily. Notes already made stay where they are; only new ones go to a new folder.</p>
          </fieldset>
          <fieldset>
            <legend>Not synced</legend>
            <label>Paths or patterns, one a line
              <textarea name="syncExclude" rows="3" spellcheck="false" [value]="excludes()" (input)="excludes.set(value($event))" placeholder="Private/**" data-testid="settings-exclude"></textarea>
            </label>
            <p class="hint">Never sent to Google Drive or your other computers. * is any part of a name, ** any folders.</p>
          </fieldset>
          <fieldset data-testid="settings-ai">
            <legend>AI access</legend>
            <label class="check">
              <input type="checkbox" name="aiLimited" [checked]="aiOn()" (change)="aiOn.set(checked($event))" data-testid="settings-ai-on" />
              Limit what AI apps can reach in this notebook
            </label>
            @if (aiOn()) {
              <label>AI apps may read
                <textarea name="aiRead" rows="4" spellcheck="false" [value]="aiRead()" (input)="aiRead.set(value($event))" placeholder="Atlas" data-testid="settings-ai-read"></textarea>
              </label>
              <label>AI apps may read and change
                <textarea name="aiWrite" rows="1" spellcheck="false" [value]="aiWrite()" (input)="aiWrite.set(value($event))" placeholder="AIOS" data-testid="settings-ai-write"></textarea>
              </label>
              <p class="hint">
                One folder a line. Notes at the top of the notebook can be read, not changed; nothing else is listed, read or searched.
                <button type="button" class="link" (click)="recommended()">Use the recommended rules</button>
              </p>
            } @else {
              <p class="hint">AI apps (the MCP server) may read and change every note, as its own settings allow.</p>
            }
            <p class="hint">The private folder is never reachable by AI apps, whatever is set here.</p>
          </fieldset>
          @if (!editable()) {
            <p class="problem">These settings can only be changed when the app has its own state folder.</p>
          }
        } @else if (!problem()) {
          <p class="hint">Reading the settings…</p>
        }
        @if (problem()) {
          <p class="problem" role="alert">{{ problem() }}</p>
        }
        <div class="buttons">
          <button type="button" (click)="close()">Cancel</button>
          <button type="submit" class="primary" [disabled]="busy() || !form() || !editable()">Save</button>
        </div>
      </form>
    </dialog>
  `,
  styles: `
    /* Shown from the notebook's name in the sidebar, whose single bold line it must not inherit. */
    dialog {
      white-space: normal; font-weight: normal; text-align: left; box-sizing: border-box;
      border: 1px solid var(--border); border-radius: 8px; padding: 1.25rem 1.5rem; width: 30rem; max-width: calc(100vw - 2rem);
      background: var(--surface-overlay); color: var(--text); box-shadow: 0 10px 30px var(--shadow);
    }
    dialog::backdrop { background: var(--backdrop); }
    h2 { margin: 0 0 0.75rem; font-size: 1.1rem; }
    fieldset { border: 0; margin: 0 0 0.9rem; padding: 0; display: flex; flex-direction: column; gap: 0.5rem; }
    legend { font-weight: 600; margin-bottom: 0.35rem; padding: 0; }
    label { display: flex; flex-direction: column; gap: 0.3rem; font-size: 0.9rem; }
    label.check { flex-direction: row; align-items: center; gap: 0.5rem; cursor: pointer; }
    input:not([type='checkbox']), textarea { box-sizing: border-box; width: 100%; min-width: 0; font: inherit; padding: 0.4rem 0.5rem; border: 1px solid var(--border-control); border-radius: 4px; background: var(--bg); color: var(--text); }
    textarea { resize: vertical; font-family: var(--mono, monospace); font-size: 0.85rem; }
    .hint { margin: 0; color: var(--text-secondary); font-size: 0.85rem; }
    .warn { color: var(--text); }
    .link { border: 0; background: none; padding: 0; font: inherit; color: var(--accent); cursor: pointer; text-decoration: underline; }
    .problem { color: var(--danger); margin: 0.6rem 0 0; font-size: 0.9rem; }
    .buttons { display: flex; justify-content: flex-end; gap: 0.5rem; margin-top: 1rem; }
  `,
})
export class NotebookSettingsComponent {
  private readonly api = new NotebooksApi();
  private readonly notebook = inject(NotebookService);
  private readonly box = viewChild.required<ElementRef<HTMLDialogElement>>('box');
  readonly name = signal('');
  readonly form = signal<NotebookSettings | null>(null);
  readonly excludes = signal('');
  readonly aiOn = signal(false);
  readonly aiRead = signal('');
  readonly aiWrite = signal('');
  readonly editable = signal(true);
  readonly wasOn = signal(false);
  readonly problem = signal<string | null>(null);
  readonly busy = signal(false);
  private id = '';

  async open(id: string, name: string): Promise<void> {
    this.id = id;
    this.name.set(name);
    this.form.set(null);
    this.problem.set(null);
    this.box().nativeElement.showModal();
    try {
      const config = await this.api.config(id);
      this.form.set({ ...config.settings });
      this.excludes.set(config.settings.syncExclude.join('\n'));
      this.showAi(config.settings.ai);
      this.editable.set(config.editable);
      this.wasOn.set(config.settings.history);
    } catch (err) {
      this.problem.set(err instanceof Error ? err.message : String(err));
    }
  }

  private showAi(ai: AiRules | null): void {
    this.aiOn.set(ai !== null);
    this.aiRead.set(ai?.read.join('\n') ?? '');
    this.aiWrite.set(ai?.write.join('\n') ?? '');
  }

  /** The layout's rules: read Atlas, Calendar, Efforts and AIOS; change AIOS. */
  recommended(): void {
    this.showAi(RECOMMENDED_AI);
  }

  close(ev?: Event): void {
    ev?.preventDefault();
    this.box().nativeElement.close();
  }

  set<K extends keyof NotebookSettings>(key: K, value: NotebookSettings[K]): void {
    this.form.update((f) => (f ? { ...f, [key]: value } : f));
  }

  value(ev: Event): string {
    return (ev.target as HTMLInputElement | HTMLTextAreaElement).value;
  }

  checked(ev: Event): boolean {
    return (ev.target as HTMLInputElement).checked;
  }

  async save(ev: Event): Promise<void> {
    ev.preventDefault();
    const f = this.form();
    if (!f || this.busy()) return;
    this.busy.set(true);
    this.problem.set(null);
    try {
      await this.notebook.flushOpen();
      const ai = this.aiOn() ? { read: excludeLines(this.aiRead()), write: excludeLines(this.aiWrite()) } : null;
      await this.api.saveConfig(this.id, { ...f, syncExclude: excludeLines(this.excludes()), ai });
      // This page's own copy of the folders (Today, templates, attachments) follows at once.
      this.notebook.settings.set(await this.notebook.api.settings());
      await this.notebook.refresh();
      this.notebook.notice.set({ text: 'Settings saved.', tone: 'info' });
      this.box().nativeElement.close();
    } catch (err) {
      this.problem.set(err instanceof Error ? err.message : String(err));
    } finally {
      this.busy.set(false);
    }
  }
}
