import { Component, DestroyRef, ElementRef, inject, OnInit, signal, viewChild } from '@angular/core';
import type { DriveStatus } from '../api/notebook-api';
import { NotebookService } from '../notebook.service';
import { DialogService } from '../shared/dialog';

/**
 * Google Drive: connect, see the state of it, disconnect. Shown only when Drive sync is turned on
 * in the settings. The server keeps the token; this page only ever sees whether it is connected,
 * and the account's address.
 *
 * Connecting opens Google's consent page in a new tab. When the browser is on the same computer
 * as the app, Google sends it back to the app and the panel sees it connect. When the app is on a
 * server, the browser ends on a page that can't be reached, and the person pastes its address here.
 */
@Component({
  selector: 'app-drive-panel',
  template: `
    @if (status(); as s) {
      @if (s.state !== 'off') {
        <button type="button" class="open" (click)="show()" title="Sync this notebook with your Google Drive">
          Google Drive <span class="state" [class.ok]="s.state === 'connected'" [class.warn]="s.state === 'error' || s.state === 'no-client'">{{ label(s) }}</span>
        </button>
      }
    }
    <dialog #box (close)="open.set(false)" aria-labelledby="drive-title" data-testid="drive-panel">
      @if (open() && status(); as s) {
        <h2 id="drive-title">Google Drive</h2>
        @switch (s.state) {
          @case ('connected') {
            <p>Connected{{ s.account ? ' as ' : '' }}<strong>{{ s.account }}</strong>. This notebook syncs with the folder <strong>{{ s.folderName }}</strong> in your Drive.</p>
            @for (w of s.sync?.waiting ?? []; track w.direction) {
              <div class="waiting" role="alert" data-testid="drive-waiting">
                @if (w.direction === 'local') {
                  <p><strong>Google Drive wants to remove {{ w.count }} files here</strong>, because they were deleted or trashed in Drive. Nothing has been removed yet.</p>
                } @else {
                  <p><strong>{{ w.count }} files were deleted here</strong>, and would be moved to the Google Drive trash too. Nothing has been trashed yet.</p>
                }
                <details><summary>Which files</summary><ul>@for (p of w.paths; track p) {<li>{{ p }}</li>}</ul></details>
                <div class="choice">
                  <button type="button" [disabled]="busy()" (click)="decide(w.direction, false)">{{ w.direction === 'local' ? 'Keep them (upload again)' : 'Keep them (bring them back here)' }}</button>
                  <button type="button" class="primary danger" [disabled]="busy()" (click)="decide(w.direction, true)">{{ w.direction === 'local' ? 'Allow: remove them here' : 'Allow: trash them in Drive' }}</button>
                </div>
              </div>
            }
            @if (s.sync?.removed?.length) {
              <details class="removed" data-testid="drive-removed">
                <summary>Recently removed by Drive sync ({{ s.sync!.removed.length }})</summary>
                <p class="small">Kept for 30 days outside the notebook, in the app's state folder.</p>
                <ul>
                  @for (r of s.sync!.removed; track r.id) {
                    <li><span>{{ r.path }}</span><button type="button" [disabled]="busy()" (click)="restore(r.id)">Restore</button></li>
                  }
                </ul>
              </details>
            }
          }
          @case ('connecting') {
            <p>Google's sign-in page is open in another tab. Choose your account there, and allow access.</p>
            @if (authUrl(); as url) {
              <p class="small">No new tab? <a [href]="url" target="_blank" rel="noopener noreferrer">Open Google's sign-in page</a>.</p>
            }
            <form class="paste" (submit)="finish($event)">
              <label for="drive-paste">If the app runs on a server, your browser then shows <em>This site can't be reached</em>. Copy the whole address from its address bar and paste it here:</label>
              <input id="drive-paste" name="url" type="url" autocomplete="off" spellcheck="false" placeholder="http://127.0.0.1:…/?state=…&code=…" [value]="pasted()" (input)="pasted.set(value($event))" />
              <button type="submit" class="primary" [disabled]="busy() || !pasted().trim()">Finish connecting</button>
            </form>
          }
          @case ('not-connected') {
            <p>Keep a copy of this notebook in your Google Drive, and sync changes both ways. The app makes a folder named <strong>{{ s.folderName }}</strong> there, and can see only what it makes.</p>
          }
          @default {
            <p class="problem">{{ s.detail }}</p>
          }
        }
        @if (error(); as e) {
          <p class="problem" role="alert">{{ e }}</p>
        }
        <div class="buttons">
          @if (s.state === 'connecting') {
            <button type="button" (click)="cancel()">Cancel</button>
          }
          @if (s.state === 'connected' || s.state === 'error') {
            <button type="button" [disabled]="busy()" (click)="disconnect()">Disconnect…</button>
          }
          <button type="button" (click)="box.close()">Close</button>
          @if (s.state === 'not-connected') {
            <button type="button" class="primary" [disabled]="busy()" (click)="connect()">Connect…</button>
          }
        </div>
      }
    </dialog>
  `,
  styles: `
    .open { width: 100%; text-align: left; border: 0; background: none; color: var(--text-secondary); font-size: 0.85rem; padding: 0.4rem 0.6rem; display: flex; justify-content: space-between; gap: 0.5rem; }
    .open:hover { color: var(--text); }
    .state { font-size: 0.8rem; }
    .state.ok { color: var(--accent); }
    .state.warn { color: var(--warn); }
    dialog {
      border: 1px solid var(--border); border-radius: 8px; padding: 1.25rem 1.5rem; width: min(36rem, 90vw);
      background: var(--surface-overlay); color: var(--text); box-shadow: 0 10px 30px var(--shadow);
    }
    dialog::backdrop { background: var(--backdrop); }
    h2 { margin: 0 0 0.75rem; font-size: 1.1rem; }
    p { margin: 0 0 0.75rem; line-height: 1.45; }
    .small { font-size: 0.9rem; color: var(--text-secondary); }
    a { color: var(--accent); }
    .problem { color: var(--danger); }
    .waiting { border: 1px solid var(--warn); background: var(--warn-bg); border-radius: 6px; padding: 0.6rem 0.75rem; margin: 0 0 0.75rem; }
    .waiting p { margin-bottom: 0.4rem; }
    .waiting ul, .removed ul { margin: 0.25rem 0; padding-left: 1.25rem; max-height: 20vh; overflow: auto; font-size: 0.9rem; }
    .choice { display: flex; gap: 0.5rem; justify-content: flex-end; margin-top: 0.5rem; }
    .removed { margin: 0 0 0.75rem; }
    .removed ul { list-style: none; padding: 0; }
    .removed li { display: flex; justify-content: space-between; gap: 0.5rem; align-items: center; padding: 0.15rem 0; }
    .removed li button { font-size: 0.85rem; padding: 0.1rem 0.5rem; }
    .paste { display: grid; gap: 0.5rem; margin-top: 0.5rem; }
    .paste label { color: var(--text-secondary); font-size: 0.9rem; line-height: 1.4; }
    .paste input { font: inherit; font-family: ui-monospace, Consolas, monospace; font-size: 0.85rem; padding: 0.35rem 0.5rem; color: var(--text); background: var(--bg); border: 1px solid var(--border-control); border-radius: 5px; }
    .paste button { justify-self: end; }
    .buttons { display: flex; justify-content: flex-end; gap: 0.5rem; margin-top: 1.25rem; }
  `,
})
export class DrivePanelComponent implements OnInit {
  private readonly notebook = inject(NotebookService);
  private readonly dialogs = inject(DialogService);
  private readonly box = viewChild.required<ElementRef<HTMLDialogElement>>('box');

  readonly status = signal<DriveStatus | null>(null);
  readonly open = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly authUrl = signal<string | null>(null);
  readonly pasted = signal('');
  private poll: ReturnType<typeof setInterval> | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopPolling());
  }

  async ngOnInit(): Promise<void> {
    await this.load();
  }

  label(s: DriveStatus): string {
    switch (s.state) {
      case 'connected':
        return 'connected';
      case 'connecting':
        return 'connecting…';
      case 'error':
      case 'no-client':
        return 'needs attention';
      default:
        return 'not connected';
    }
  }

  value(ev: Event): string {
    return (ev.target as HTMLInputElement).value;
  }

  async show(): Promise<void> {
    this.error.set(null);
    this.open.set(true);
    this.box().nativeElement.showModal();
    await this.load();
  }

  async connect(): Promise<void> {
    await this.run(async () => {
      const { authUrl } = await this.notebook.api.driveConnect();
      this.authUrl.set(authUrl);
      this.pasted.set('');
      window.open(authUrl, '_blank', 'noopener,noreferrer');
      await this.load();
      // When the browser is on this computer, Google comes back to the app, which finishes.
      this.stopPolling();
      this.poll = setInterval(() => void this.load(), 2000);
    });
  }

  async finish(ev: Event): Promise<void> {
    ev.preventDefault();
    await this.run(async () => {
      this.status.set(await this.notebook.api.driveFinish(this.pasted().trim()));
      this.pasted.set('');
    });
  }

  async cancel(): Promise<void> {
    await this.run(async () => this.status.set(await this.notebook.api.driveCancel()));
  }

  async decide(direction: 'local' | 'remote', allow: boolean): Promise<void> {
    if (allow) {
      const ok = await this.dialogs.confirm({
        title: direction === 'local' ? 'Remove these files here?' : 'Trash these files in Google Drive?',
        message:
          direction === 'local'
            ? 'They go to the app’s own trash outside the notebook, where you can restore them for 30 days.'
            : 'They go to the Google Drive trash, where Drive keeps them for 30 days.',
        confirm: 'Allow',
        danger: true,
      });
      if (!ok) return;
    }
    await this.run(async () => this.status.set(await this.notebook.api.driveDeletes(direction, allow)));
  }

  async restore(id: string): Promise<void> {
    await this.run(async () => {
      const s = await this.notebook.api.driveRestore(id);
      this.status.set(s);
      this.notebook.notice.set({ text: `Restored ${s.restored}.`, tone: 'info' });
      await this.notebook.refresh();
    });
  }

  async disconnect(): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Disconnect Google Drive?',
      message: 'Syncing stops, and the app forgets its access to your Drive. Your notes stay on this computer and in Drive.',
      confirm: 'Disconnect',
      danger: true,
    });
    if (!ok) return;
    await this.run(async () => this.status.set(await this.notebook.api.driveDisconnect()));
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

  private async load(): Promise<void> {
    try {
      const s = await this.notebook.api.driveStatus();
      this.status.set(s);
      if (s.state !== 'connecting') {
        this.stopPolling();
        this.authUrl.set(null);
      }
    } catch {
      // An older server, or none: the panel stays hidden.
      this.stopPolling();
    }
  }

  private stopPolling(): void {
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
  }
}
