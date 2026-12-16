import { Component, inject, OnInit, output, signal } from '@angular/core';
import type { DriveFolder, DriveStatus } from '../api/notebook-api';
import { NotebookService } from '../notebook.service';
import { DialogService } from '../shared/dialog';

/**
 * Choosing the Drive folder this notebook syncs with, when the app has full access to the Drive:
 * browse My Drive and what is shared with you, open a folder to see the ones inside it, or search
 * by name, which is the only way to reach a Computers backup (Google Drive for desktop's). The
 * server checks the folder chosen against Drive itself.
 */
@Component({
  selector: 'app-drive-folder-picker',
  template: `
    <div class="picker" data-testid="drive-folder-picker">
      <p class="detail">Search finds folders anywhere, including a <strong>Computers</strong> backup, which is in no list you can browse.</p>
      <form class="search" (submit)="search($event)">
        <input type="search" name="q" placeholder="Search folders by name" aria-label="Search folders by name" [value]="query()" (input)="query.set(value($event))" data-testid="drive-folder-search" />
        <button type="submit" [disabled]="busy() || !query().trim()">Search</button>
        <button type="button" [disabled]="busy()" (click)="browse()">Browse all</button>
        <button type="button" (click)="cancelled.emit()">Cancel</button>
      </form>
      @if (trail().length) {
        <p class="trail">
          <button type="button" class="link" [disabled]="busy()" (click)="back()">‹ Back</button>
          <span>{{ trail()[trail().length - 1]!.name }}</span>
        </p>
      }
      @if (folders(); as list) {
        @if (list.length) {
          <ul class="folders">
            @for (f of list; track f.id + f.where) {
              <li>
                <button type="button" class="pick" [disabled]="busy()" (click)="choose(f)" [title]="'Sync this notebook with ' + f.name">
                  <span class="fname">{{ f.name }}</span>
                  @if (f.where) {
                    <span class="fwhere">{{ f.where }}</span>
                  }
                </button>
                <button type="button" class="open" [disabled]="busy()" (click)="open(f)" [attr.aria-label]="'Folders in ' + f.name" title="Folders inside">›</button>
              </li>
            }
          </ul>
        } @else {
          <p class="detail">No folders here.</p>
        }
      } @else if (busy()) {
        <p class="detail">Looking…</p>
      }
      @if (error(); as e) {
        <p class="problem" role="alert">{{ e }}</p>
      }
    </div>
  `,
  styles: `
    .picker { border-top: 1px solid var(--border); padding-top: 0.6rem; margin: 0.5rem 0 0.75rem; }
    .detail { font-size: 0.9rem; color: var(--text-secondary); margin: 0 0 0.5rem; }
    .search { display: flex; gap: 0.4rem; margin-bottom: 0.5rem; }
    .search input { flex: 1; min-width: 0; font: inherit; padding: 0.3rem 0.5rem; color: var(--text); background: var(--bg); border: 1px solid var(--border-control); border-radius: 5px; }
    .trail { display: flex; gap: 0.5rem; align-items: baseline; margin: 0 0 0.25rem; font-size: 0.9rem; }
    .link { border: 0; background: none; color: var(--accent); padding: 0; }
    .folders { list-style: none; padding: 0; margin: 0; max-height: 15rem; overflow-y: auto; }
    .folders li { display: flex; align-items: stretch; }
    .pick {
      display: flex; flex-direction: column; align-items: flex-start; flex: 1; min-width: 0;
      text-align: left; padding: 0.4rem 0.5rem; background: none; border: 0; border-radius: 4px; color: inherit;
    }
    .pick:hover, .open:hover { background: var(--hover); }
    .open { border: 0; background: none; color: var(--text-secondary); padding: 0 0.6rem; border-radius: 4px; font-size: 1.1rem; }
    .fname { font-weight: 600; }
    .fwhere { font-size: 0.8rem; color: var(--text-secondary); }
    .problem { color: var(--danger); font-size: 0.9rem; }
  `,
})
export class DriveFolderPickerComponent implements OnInit {
  private readonly notebook = inject(NotebookService);
  private readonly dialogs = inject(DialogService);

  /** The folder was chosen: the new status. */
  readonly chosen = output<DriveStatus>();
  /** Keep the folder it has. */
  readonly cancelled = output<void>();

  readonly query = signal('');
  readonly folders = signal<DriveFolder[] | null>(null);
  /** The folders opened, outermost first. */
  readonly trail = signal<DriveFolder[]>([]);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);

  async ngOnInit(): Promise<void> {
    await this.browse();
  }

  value(ev: Event): string {
    return (ev.target as HTMLInputElement).value;
  }

  async search(ev: Event): Promise<void> {
    ev.preventDefault();
    const q = this.query().trim();
    if (!q) return;
    this.trail.set([]);
    await this.load({ q });
  }

  async browse(): Promise<void> {
    this.query.set('');
    this.trail.set([]);
    await this.load({});
  }

  async open(f: DriveFolder): Promise<void> {
    this.trail.update((t) => [...t, f]);
    await this.load({ parent: f.id });
  }

  async back(): Promise<void> {
    const trail = this.trail().slice(0, -1);
    this.trail.set(trail);
    await this.load(trail.length ? { parent: trail[trail.length - 1]!.id } : {});
  }

  async choose(f: DriveFolder): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: `Sync this notebook with "${f.name}"?`,
      message: `${f.where ? `${f.where}. ` : ''}Its notes come into this notebook, and this notebook's notes go into it. Nothing is deleted on either side; a note in both with different text keeps both versions.`,
      confirm: 'Sync with this folder',
    });
    if (!ok) return;
    await this.run(async () => this.chosen.emit(await this.notebook.api.driveChooseFolder(f.id)));
  }

  private async load(where: { parent?: string; q?: string }): Promise<void> {
    this.folders.set(null);
    await this.run(async () => this.folders.set((await this.notebook.api.driveFolders(where)).folders));
  }

  private async run(fn: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await fn();
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : String(err));
    } finally {
      this.busy.set(false);
    }
  }
}
