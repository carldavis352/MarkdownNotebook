import { Component, DestroyRef, ElementRef, inject, OnInit, signal, viewChild } from '@angular/core';
import type { DriveStatus } from '../api/notebook-api';
import { NotebookService } from '../notebook.service';
import { noteHref } from '../note-link';
import { DialogService } from '../shared/dialog';
import { DriveFolderPickerComponent } from './drive-folder-picker';
import { ago, driveLabel, lastSyncSummary, readOnlyLine, scopeQuestion, skippedLines } from './drive-text';

/**
 * Google Drive: connect, see how the sync is going (when it last ran, what it did, notes that
 * changed on both sides, files it left out), sync now, disconnect. Shown only when Drive sync is
 * turned on in the settings. The server keeps the token; this page only ever sees whether it is
 * connected, and the account's address.
 *
 * Connecting opens Google's consent page in a new tab. When the browser is on the same computer
 * as the app, Google sends it back to the app and the panel sees it connect. When the app is on a
 * server, the browser ends on a page that can't be reached, and the person pastes its address here.
 */
@Component({
  selector: 'app-drive-panel',
  imports: [DriveFolderPickerComponent],
  template: `
    @if (status(); as s) {
      @if (s.state !== 'off') {
        <button type="button" class="open" (click)="show()" title="Sync this notebook with your Google Drive">
          Google Drive <span class="state" [class.ok]="label(s) === 'synced'" [class.warn]="attention(s)">{{ label(s) }}</span>
        </button>
      }
    }
    <dialog #box (close)="closed()" aria-labelledby="drive-title" data-testid="drive-panel">
      @if (open() && status(); as s) {
        <h2 id="drive-title">Google Drive</h2>
        @switch (s.state) {
          @case ('connected') {
            <p>
              Connected{{ s.account ? ' as ' : '' }}<strong>{{ s.account }}</strong>. This notebook syncs with the folder <strong>{{ s.folderName }}</strong>@if (s.folder?.location) {<span class="where"> ({{ s.folder?.location }})</span>} in your Drive.
            </p>
            @if (s.scope === 'full') {
              @if (picking()) {
                <app-drive-folder-picker (chosen)="chosen($event)" (cancelled)="picking.set(false)" />
              } @else {
                <p class="small">{{ s.folder?.chosen ? 'You chose this folder.' : 'The app made this folder. You can sync with one you already have instead.' }} <button type="button" class="link" data-testid="drive-change-folder" (click)="picking.set(true)">Change folder…</button></p>
              }
            }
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
            @if (s.sync; as sync) {
              <p class="last" data-testid="drive-last-sync">
                @if (sync.state === 'syncing') {
                  Syncing now…
                } @else if (sync.lastSync) {
                  Last synced {{ ago(sync.lastSync) }}@if (sync.last) {: {{ summary(sync) }}}.
                } @else {
                  Not synced yet. The first sync starts in a moment.
                }
              </p>
              @if (sync.lastError) {
                <p class="problem" role="alert">The last sync failed: {{ sync.lastError }} It tries again by itself.</p>
              }
              @if (sync.conflicts.length) {
                <h3>Changed on both sides</h3>
                <p class="small">Both versions are kept: Google Drive's keeps the name, and yours is saved beside it (for a file you can only view in Drive, the other way round). Compare the two, keep what you want, then delete the copy.</p>
                <ul class="conflicts" data-testid="drive-conflicts">
                  @for (c of sync.conflicts; track c.copy) {
                    <li>
                      @if (opens(c.path)) {
                        <a [href]="href(c.path)" (click)="openNote($event, c.path)">{{ title(c.path) }}</a>
                        <span class="arrow" aria-hidden="true">·</span>
                        <a [href]="href(c.copy)" (click)="openNote($event, c.copy)">{{ c.kept === 'drive' ? 'Your version' : "Drive's version" }}</a>
                      } @else {
                        <!-- Obsidian's settings: the app doesn't open them; the copy is beside them in .obsidian. -->
                        <span>{{ c.path }}</span>
                        <span class="arrow" aria-hidden="true">·</span>
                        <span>{{ c.kept === 'drive' ? 'yours' : "Drive's" }} kept as {{ fileName(c.copy) }}</span>
                      }
                      <span class="when">{{ ago(c.at) }}</span>
                    </li>
                  }
                </ul>
              }
              <!-- Read-only is a fact about how the file was shared, not a fault: it still syncs down. -->
              @if (readOnly(sync); as line) {
                <p class="note" data-testid="drive-readonly"><strong>Read-only in Drive:</strong> {{ line }}</p>
              }
              @for (line of skipped(sync); track line.text) {
                <details class="skipped">
                  <summary>Not synced: {{ line.text }}</summary>
                  @if (line.paths.length) {
                    <ul>
                      @for (p of line.paths; track p) {
                        <li>{{ p }}</li>
                      }
                    </ul>
                  }
                </details>
              }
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
            @if (s.scope === 'full') {
              <p>Keep a copy of this notebook in your Google Drive, and sync changes both ways. You connect once for the app; each notebook syncs with its own folder. Once connected, choose a folder you already have, or let the app make <strong>{{ s.folderName }}</strong>.</p>
            } @else {
              <p>Keep a copy of this notebook in your Google Drive, and sync changes both ways. The app makes a folder named <strong>{{ s.folderName }}</strong> there, and can see only what it makes. You connect once for the app; each notebook syncs with its own folder.</p>
            }
          }
          @default {
            @if (s.refused) {
              <!-- Connected on paper, refused in practice: the way back in that doesn't go through Disconnect. -->
              <p class="warn" data-testid="drive-reauth-warning">
                <strong>Google is refusing this connection.</strong>
                Nothing has synced since {{ s.sync?.lastSync ? ago(s.sync!.lastSync!) : 'the last successful sync' }}: edits made here have not gone up, and edits made elsewhere have not come down.
                Signing in again fixes it, and nothing in the notebook is touched.
              </p>
              <p class="small" data-testid="drive-reauth-detail">{{ s.detail }}</p>
            } @else {
              <p class="problem">{{ s.detail }}</p>
            }
          }
        }
        @if (s.state === 'connected' || s.state === 'not-connected' || s.state === 'error') {
          <div class="access" data-testid="drive-access">
            <label>
              <input type="checkbox" [checked]="s.scope === 'full'" [disabled]="busy()" (change)="setScope($event)" data-testid="drive-full-access" />
              Full access to my Google Drive
            </label>
            <p class="small">
              @if (s.scope === 'full') {
                On: the app can see, change and delete every file in your Drive, so each notebook can sync with any folder you choose (in My Drive, shared with you, or a Computers backup).
              } @else {
                Off: the app can see only the folders and files it makes. Turn on to sync a notebook with a folder you already have; the app could then see, change and delete every file in your Drive.
              }
              Changing it disconnects, and you connect again to allow the new access.
            </p>
          </div>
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
          @if (s.state === 'error' && s.refused) {
            <button type="button" class="primary" [disabled]="busy()" (click)="connect(true)" data-testid="drive-reauth">Sign in again</button>
          }
          <button type="button" (click)="box.close()">Close</button>
          @if (s.state === 'connected') {
            <button type="button" class="primary" [disabled]="busy() || s.sync?.state === 'syncing'" (click)="syncNow()">Sync now</button>
          }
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
    .warn { border: 1px solid var(--warn); background: var(--warn-bg); border-radius: 6px; padding: 0.6rem 0.75rem; }
    .note { font-size: 0.9rem; color: var(--text-secondary); }
    .waiting { border: 1px solid var(--warn); background: var(--warn-bg); border-radius: 6px; padding: 0.6rem 0.75rem; margin: 0 0 0.75rem; }
    .waiting p { margin-bottom: 0.4rem; }
    .waiting ul, .removed ul { margin: 0.25rem 0; padding-left: 1.25rem; max-height: 20vh; overflow: auto; font-size: 0.9rem; }
    .choice { display: flex; gap: 0.5rem; justify-content: flex-end; margin-top: 0.5rem; }
    .removed { margin: 0 0 0.75rem; }
    .removed ul { list-style: none; padding: 0; }
    .removed li { display: flex; justify-content: space-between; gap: 0.5rem; align-items: center; padding: 0.15rem 0; }
    .removed li button { font-size: 0.85rem; padding: 0.1rem 0.5rem; }
    .last { color: var(--text-secondary); }
    h3 { font-size: 0.95rem; margin: 1rem 0 0.25rem; }
    .conflicts { list-style: none; margin: 0 0 0.75rem; padding: 0; max-height: 30vh; overflow: auto; border-top: 1px solid var(--border); }
    .conflicts li { display: flex; gap: 0.5rem; align-items: baseline; padding: 0.35rem 0.25rem; border-bottom: 1px solid var(--border); }
    .conflicts .arrow { color: var(--text-secondary); }
    .conflicts .when { margin-left: auto; color: var(--text-secondary); font-size: 0.85rem; white-space: nowrap; }
    .skipped { color: var(--text-secondary); font-size: 0.9rem; margin: 0.25rem 0; }
    .skipped ul { margin: 0.25rem 0 0.5rem; padding-left: 1.25rem; max-height: 20vh; overflow: auto; }
    .paste { display: grid; gap: 0.5rem; margin-top: 0.5rem; }
    .paste label { color: var(--text-secondary); font-size: 0.9rem; line-height: 1.4; }
    .paste input { font: inherit; font-family: ui-monospace, Consolas, monospace; font-size: 0.85rem; padding: 0.35rem 0.5rem; color: var(--text); background: var(--bg); border: 1px solid var(--border-control); border-radius: 5px; }
    .paste button { justify-self: end; }
    .where { color: var(--text-secondary); }
    .link { border: 0; background: none; color: var(--accent); padding: 0; font: inherit; text-decoration: underline; }
    .access { border-top: 1px solid var(--border); margin-top: 1rem; padding-top: 0.75rem; }
    .access label { display: flex; gap: 0.5rem; align-items: center; font-weight: 600; }
    .access p { margin: 0.35rem 0 0; }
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
  /** The folder chooser is open (full access). */
  readonly picking = signal(false);
  readonly label = driveLabel;
  readonly ago = (iso: string) => ago(iso);
  readonly summary = lastSyncSummary;
  readonly skipped = skippedLines;
  readonly readOnly = readOnlyLine;
  private poll: ReturnType<typeof setInterval> | null = null;
  /** The state at the foot of the sidebar is looked at again now and then. */
  private readonly refresh = setInterval(() => void this.load(), 60_000);

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.stopPolling();
      clearInterval(this.refresh);
    });
  }

  attention(s: DriveStatus): boolean {
    return s.state === 'error' || s.state === 'no-client' || s.sync?.state === 'error' || (s.sync?.conflicts.length ?? 0) > 0 || (s.sync?.waiting?.length ?? 0) > 0;
  }

  href(path: string): string {
    return noteHref(path);
  }

  /** Whether the app opens it: not Obsidian's settings (a dot folder). */
  opens(path: string): boolean {
    return !path.startsWith('.');
  }

  fileName(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1);
  }

  title(path: string): string {
    return path.replace(/\.md$/i, '');
  }

  openNote(ev: MouseEvent, path: string): void {
    if (ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.button !== 0) return;
    ev.preventDefault();
    this.box().nativeElement.close();
    this.notebook.open(path);
  }

  async syncNow(): Promise<void> {
    await this.run(async () => {
      const s = this.status();
      if (s?.sync) this.status.set({ ...s, sync: { ...s.sync, state: 'syncing' } });
      this.status.set(await this.notebook.api.driveSync());
      await this.notebook.refresh();
    });
  }

  async ngOnInit(): Promise<void> {
    await this.load();
  }

  value(ev: Event): string {
    return (ev.target as HTMLInputElement).value;
  }

  async show(): Promise<void> {
    this.error.set(null);
    this.open.set(true);
    this.box().nativeElement.showModal();
    await this.load();
    // While the panel is open, it follows the sync as it runs.
    this.stopPolling();
    this.poll = setInterval(() => void this.load(), 3000);
  }

  closed(): void {
    this.open.set(false);
    this.picking.set(false);
    this.stopPolling();
  }

  /** `again`: sign in again while connected, keeping the folder and what was synced. */
  async connect(again = false): Promise<void> {
    await this.run(async () => {
      const { authUrl } = await this.notebook.api.driveConnect(again);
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

  /** The folder chooser chose a folder. */
  chosen(s: DriveStatus): void {
    this.status.set(s);
    this.picking.set(false);
  }

  async setScope(ev: Event): Promise<void> {
    const box = ev.target as HTMLInputElement;
    const scope = box.checked ? 'full' : 'file';
    const connected = this.status()?.state === 'connected' || this.status()?.state === 'error';
    const ok = await this.dialogs.confirm(scopeQuestion(scope, connected));
    if (!ok) {
      box.checked = !box.checked;
      return;
    }
    this.picking.set(false);
    await this.run(async () => this.status.set(await this.notebook.api.driveScope(scope)));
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
      const before = this.status()?.sync?.lastSync;
      this.status.set(s);
      if (s.state !== 'connecting') {
        this.authUrl.set(null);
        if (!this.open()) this.stopPolling();
      }
      // A sync that changed files here: the tree shows them.
      const last = s.sync?.last;
      if (before !== undefined && s.sync?.lastSync && s.sync.lastSync !== before && last && last.downloaded + last.deletedLocal + last.moved > 0) {
        await this.notebook.refresh();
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
