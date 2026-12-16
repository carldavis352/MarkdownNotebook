import { Component, computed, DestroyRef, effect, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { CURRENT_NOTEBOOK, DEFAULT_NOTEBOOK, NotebooksApi, notebookHome, rememberNotebook, type NotebookInfo, type NotebookPlan, type NotebookUsage } from '../api/notebooks';
import { formatSize } from '../files/files';

/** "1.2 MB in 34 files, plus 400 KB of version history", and what only other computers keep. */
export function usageLine(u: NotebookUsage): string {
  const files = `${u.partial ? 'over ' : ''}${u.files} file${u.files === 1 ? '' : 's'}`;
  const parts = [`${formatSize(u.bytes)} in ${files}${u.historyBytes ? `, plus ${formatSize(u.historyBytes)} of version history` : ''}`];
  for (const d of u.elsewhere) if (d.files) parts.push(`${formatSize(d.bytes)} only on ${d.device}`);
  return parts.join(' · ');
}
import { NotebookService } from '../notebook.service';
import { DialogService } from '../shared/dialog';
import { NotebookSettingsComponent } from './notebook-settings';
import { dismissLayoutOffer, LAYOUT_LINES, NotebookLayoutComponent } from './notebook-layout';
import type { SyncDevice } from '../api/notebook-api';
import { ConflictsComponent } from '../sync/conflicts';
import { ago, deviceLine, online, replicaLabel, syncDot } from '../sync/sync-text';
import { SyncService } from '../sync/sync.service';

/**
 * The notebook menu in the header: which notebook this is, the others to switch to, and adding,
 * renaming and removing notebooks. Switching loads the page again for the other notebook (see
 * api/notebooks.ts), after saving what is open.
 *
 * Adding one with a folder on the server is the most sensitive thing the app does: it gives this
 * browser that folder. So the server checks the folder first, and the person sees its real, full
 * path, and confirms, before anything is added.
 */
@Component({
  selector: 'app-notebook-switcher',
  imports: [NotebookSettingsComponent, NotebookLayoutComponent, ConflictsComponent],
  host: { '(document:click)': 'menuOpen.set(false)', '(document:keydown.escape)': 'menuOpen.set(false)' },
  template: `
    <div class="switcher">
      <button
        type="button"
        class="current"
        aria-haspopup="menu"
        [attr.aria-expanded]="menuOpen()"
        title="Switch notebook, or add one"
        (click)="toggle($event)"
      >
        <span class="name">{{ currentName() }}</span>
        @if (syncDot(); as dot) {
          <span class="dot" [attr.data-state]="dot.state" [title]="dot.text" data-testid="sync-dot"></span>
        }
        <span class="caret" aria-hidden="true">▾</span>
      </button>
      @if (sync.conflicts().length) {
        <button type="button" class="conflicts" (click)="showConflicts.set(true)" title="Notes edited in two places at once — compare and choose" data-testid="conflicts-toggle">
          ⚠ {{ sync.conflicts().length }}
        </button>
      }
      @if (menuOpen()) {
        <div class="menu" role="menu" aria-label="Notebooks" (click)="$event.stopPropagation()">
          @for (nb of notebooks(); track nb.id) {
            <button type="button" role="menuitemradio" [attr.aria-checked]="nb.id === current" (click)="switchTo(nb.id)">
              <span class="tick" aria-hidden="true">{{ nb.id === current ? '✓' : '' }}</span>
              <span class="label">{{ nb.name }}@if (nb.usage; as u) {<span class="size" data-testid="notebook-size">{{ usageLine(u) }}</span>}</span>
              @if (nb.notes !== 'ready') {
                <span class="state">{{ nb.notes === 'missing' ? 'folder not found' : 'no folder' }}</span>
              }
            </button>
          }
          <div class="sync-section" data-testid="notebook-sync">
            <div class="section-label">This notebook</div>
            @if (sync.status(); as st) {
              @if (st.replica; as r) {
                <div class="line">Syncs with {{ st.remote?.url ?? r.remote }} — <strong>{{ replicaLabel(r.state) }}</strong>, last {{ when(r.lastSync) }}</div>
                @if (r.lastError) {
                  <div class="line warn">{{ r.lastError }}</div>
                }
                @for (w of r.waiting; track w.direction) {
                  <div class="waiting" data-testid="replica-waiting">
                    <div class="line warn">
                      {{ w.count }} files {{ w.direction === 'local' ? 'are gone from the other server' : 'were deleted here' }}: nothing has been deleted {{ w.direction === 'local' ? 'here' : 'there' }} yet.
                    </div>
                    <div class="choice">
                      <button type="button" (click)="decide(w.direction, false)">Keep them</button>
                      <button type="button" class="danger" (click)="decide(w.direction, true)">Allow the deletes</button>
                    </div>
                  </div>
                }
              }
              @for (d of st.hub.devices; track d.device) {
                <div class="line device">
                  <span class="dot" [attr.data-state]="isOnline(d) ? 'ok' : 'off'"></span>
                  <span>{{ deviceText(d) }}</span>
                </div>
              }
              @if (!st.replica && !st.hub.devices.length) {
                <div class="line muted">No other machine has synced this notebook since the server started.</div>
              }
            }
          </div>
          <hr />
          @if (canAdd()) {
            <button type="button" role="menuitem" (click)="startAdd()">New notebook…</button>
          }
          <button type="button" role="menuitem" (click)="openSettings()" data-testid="notebook-settings-open">Settings for “{{ currentName() }}”…</button>
          <button type="button" role="menuitem" (click)="addLayout()" data-testid="notebook-layout-open">Add the recommended folders…</button>
          <button type="button" role="menuitem" (click)="rename()">Rename “{{ currentName() }}”…</button>
          @if (current !== defaultId) {
            <button type="button" role="menuitem" class="danger" (click)="remove()">Remove “{{ currentName() }}” from the list…</button>
          }
        </div>
      }
    </div>

    <app-notebook-settings #settings />
    <app-notebook-layout #layout />

    <dialog #addBox class="add" aria-labelledby="add-title" (cancel)="closeAdd($event)">
      <form method="dialog" (submit)="submitAdd($event)">
        <h2 id="add-title">{{ plan() ? 'Add this notebook?' : 'New notebook' }}</h2>
        @if (plan(); as p) {
          @if (p.remote; as r) {
            <p class="message" data-testid="remote-confirm">
              “{{ p.name }}” will be a copy of the notebook “{{ r.notebook }}” on <strong>{{ r.url }}</strong>. This server will connect to that address, now and in the
              background, to keep the copy in step with it. A new, empty folder will be made for it:
            </p>
          } @else if (p.create) {
            <p class="message">A new, empty folder will be made for “{{ p.name }}”:</p>
          } @else {
            <p class="message">“{{ p.name }}” will use this folder on the server. Markdown Notebook will be able to read and change every file in it:</p>
          }
          <p class="path" data-testid="notebook-path">{{ p.root }}</p>
          @if (p.empty && !p.remote) {
            <label class="check">
              <input type="checkbox" name="useLayout" [checked]="useLayout()" (change)="useLayout.set(checked($event))" data-testid="notebook-layout" />
              Use the recommended layout
            </label>
            <ul class="layout" [class.off]="!useLayout()">
              @for (line of layoutLines; track line.folder) {
                <li><strong>{{ line.folder }}/</strong> {{ line.what }}</li>
              }
            </ul>
          }
          <p class="message">Removing it from the list later never deletes its files.</p>
        } @else {
          <label>
            Name
            <input #nameField name="name" [value]="name()" (input)="name.set(nameField.value)" autocomplete="off" maxlength="80" />
          </label>
          <label class="folder">
            Folder on the server (optional)
            <input #folderField name="folder" [value]="folder()" (input)="folder.set(folderField.value)" autocomplete="off" spellcheck="false" placeholder="Leave empty to make a new folder" />
          </label>
          <p class="hint">To use notes you already have, type the full path of their folder on the computer that runs Markdown Notebook, such as C:\\Users\\you\\Notes or /home/you/notes.</p>
          <details class="remote" [open]="remoteUrl() !== ''">
            <summary>Copy of a notebook on another server</summary>
            <input #remoteUrlField name="remoteUrl" [value]="remoteUrl()" (input)="remoteUrl.set(remoteUrlField.value)" autocomplete="off" spellcheck="false" placeholder="http://100.64.0.10:8870" aria-label="The other server's address" />
            <input #remoteIdField name="remoteId" [value]="remoteId()" (input)="remoteId.set(remoteIdField.value)" autocomplete="off" spellcheck="false" placeholder="That server's notebook id" aria-label="The notebook's id on that server" />
            <p class="hint">Keeps a full copy here, in a new folder, in step with that notebook over peer sync, offline too. The id is in that notebook's address (/api/notebooks/&lt;id&gt;), or “default”.</p>
          </details>
        }
        @if (problem()) {
          <p class="problem" role="alert">{{ problem() }}</p>
        }
        <div class="buttons">
          @if (plan()) {
            <button type="button" (click)="plan.set(null)">Back</button>
          } @else {
            <button type="button" (click)="closeAdd()">Cancel</button>
          }
          <button type="submit" class="primary" [disabled]="busy()">{{ plan() ? 'Add notebook' : 'Next' }}</button>
        </div>
      </form>
    </dialog>
    @if (showConflicts()) {
      <app-conflicts (closed)="showConflicts.set(false)" />
    }
  `,
  styles: `
    :host { position: relative; z-index: 30; display: flex; align-items: center; align-self: center; }
    /* (z-index: the menu opens over the sidebar's tabs below it.) */
    /* The sidebar's notebook row is bold; the menu and the dialog are not. */
    .menu, dialog { font-weight: 400; }
    .switcher { display: flex; align-items: center; gap: 0.3rem; }
    .dot { display: inline-block; width: 0.55rem; height: 0.55rem; border-radius: 50%; background: var(--text-muted); flex: none; align-self: center; }
    .dot[data-state='ok'] { background: var(--ok); }
    .dot[data-state='busy'] { background: var(--accent); }
    .dot[data-state='warn'] { background: var(--warn); }
    .dot[data-state='off'] { background: var(--text-muted); }
    .conflicts { border: 1px solid var(--warn); color: var(--warn); background: none; border-radius: 6px; padding: 0.15rem 0.45rem; cursor: pointer; font: inherit; font-size: 0.85rem; }
    .conflicts:hover { background: var(--warn-bg); }
    .sync-section { border-top: 1px solid var(--border); margin-top: 0.25rem; padding: 0.4rem 0.6rem 0.2rem; }
    .section-label { font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-muted); margin-bottom: 0.25rem; }
    .line { font-size: 0.85rem; color: var(--text); margin: 0.2rem 0; display: flex; align-items: baseline; gap: 0.35rem; flex-wrap: wrap; }
    .line.device { flex-wrap: nowrap; }
    .line.device .dot { position: relative; top: 0.05rem; }
    .muted { color: var(--text-secondary); }
    .warn { color: var(--danger); }
    .current { display: flex; align-items: baseline; gap: 0.4rem; border: 0; background: none; font: inherit; color: var(--text); padding: 0.15rem 0.45rem; border-radius: 4px; cursor: pointer; }
    .current:hover, .current:focus-visible { background: var(--hover); }
    .name { font-size: 0.95rem; max-width: 18rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .caret { color: var(--text-secondary); font-size: 0.75rem; }
    .menu {
      position: absolute; left: 0; top: calc(100% + 0.3rem); z-index: 20; display: flex; flex-direction: column; min-width: 16rem; max-width: 24rem;
      padding: 0.25rem; background: var(--surface-overlay); border: 1px solid var(--border); border-radius: 6px; box-shadow: 0 6px 20px var(--shadow);
    }
    .menu button { display: flex; gap: 0.5rem; align-items: baseline; text-align: left; border: 0; background: none; padding: 0.35rem 0.6rem; border-radius: 4px; font: inherit; font-size: 0.9rem; color: var(--text); cursor: pointer; }
    .menu button:hover, .menu button:focus-visible { background: var(--hover); }
    .menu .danger { color: var(--danger); }
    .tick { width: 0.9rem; flex: none; color: var(--accent); }
    .label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .size { display: block; color: var(--text-secondary); font-size: 0.78rem; white-space: normal; }
    .state { margin-left: auto; color: var(--text-secondary); font-size: 0.8rem; white-space: nowrap; }
    hr { border: 0; border-top: 1px solid var(--border); margin: 0.25rem 0; width: 100%; }
    dialog {
      border: 1px solid var(--border); border-radius: 8px; padding: 1.25rem 1.5rem; width: 30rem; max-width: calc(100vw - 2rem);
      background: var(--surface-overlay); color: var(--text); box-shadow: 0 10px 30px var(--shadow);
    }
    dialog::backdrop { background: var(--backdrop); }
    h2 { margin: 0 0 0.75rem; font-size: 1.1rem; }
    .message { margin: 0 0 0.6rem; color: var(--text-secondary); }
    .path { margin: 0 0 0.75rem; padding: 0.5rem 0.6rem; font-family: var(--mono, monospace); font-size: 0.85rem; word-break: break-all; background: var(--bg); border: 1px solid var(--border); border-radius: 4px; }
    label { display: flex; flex-direction: column; gap: 0.35rem; font-size: 0.9rem; }
    .folder { margin-top: 0.85rem; }
    label.check { flex-direction: row; align-items: center; gap: 0.5rem; cursor: pointer; margin: 0 0 0.4rem; }
    .layout { margin: 0 0 0.75rem; padding: 0.45rem 0.6rem 0.45rem 1.6rem; font-size: 0.85rem; background: var(--bg); border: 1px solid var(--border); border-radius: 4px; }
    .layout li { margin: 0.1rem 0; color: var(--text-secondary); }
    .layout strong { color: var(--text); font-weight: 600; }
    .layout.off { opacity: 0.5; }
    .remote { margin-top: 0.85rem; font-size: 0.9rem; color: var(--text-secondary); }
    .remote input { display: block; width: 100%; box-sizing: border-box; margin-top: 0.4rem; }
    .remote summary { cursor: pointer; }
    .waiting { margin: 0.3rem 0; }
    .waiting .choice { display: flex; gap: 0.4rem; margin-top: 0.25rem; }
    .waiting .choice button { border: 1px solid var(--border-control); padding: 0.15rem 0.5rem; font-size: 0.82rem; }
    input { font: inherit; padding: 0.4rem 0.5rem; border: 1px solid var(--border-control); border-radius: 4px; background: var(--bg); color: var(--text); }
    .hint { margin: 0.4rem 0 0; color: var(--text-secondary); font-size: 0.85rem; }
    .problem { color: var(--danger); margin: 0.6rem 0 0; font-size: 0.9rem; }
    .buttons { display: flex; justify-content: flex-end; gap: 0.5rem; margin-top: 1.25rem; }
  `,
})
export class NotebookSwitcherComponent {
  /** The name the server's health check gave, until the list has loaded. */
  readonly fallbackName = input<string | null>(null);
  private readonly api = new NotebooksApi();
  private readonly notebook = inject(NotebookService);
  private readonly dialogs = inject(DialogService);
  readonly current = CURRENT_NOTEBOOK;
  readonly defaultId = DEFAULT_NOTEBOOK;
  readonly usageLine = usageLine;
  readonly notebooks = signal<NotebookInfo[]>([]);
  readonly canAdd = signal(false);
  readonly menuOpen = signal(false);
  // Peer sync (see sync/): the dot, the ⚠ button and the "This notebook" part of the menu.
  readonly sync = inject(SyncService);
  readonly showConflicts = signal(false);
  /** Ticks every 30 s, so "connected" and "3 min ago" move on between refreshes. */
  private readonly now = signal(Date.now());
  readonly syncDot = computed(() => syncDot(this.sync.status(), this.now()));
  readonly currentName = computed(() => this.notebooks().find((nb) => nb.id === this.current)?.name ?? this.fallbackName() ?? 'Notebook');

  // The "New notebook" dialog.
  readonly name = signal('');
  readonly folder = signal('');
  readonly remoteUrl = signal('');
  readonly remoteId = signal('');
  readonly plan = signal<NotebookPlan | null>(null);
  /** A new, empty notebook starts with the recommended layout unless this is unticked. */
  readonly useLayout = signal(true);
  readonly layoutLines = LAYOUT_LINES;
  readonly problem = signal<string | null>(null);
  readonly busy = signal(false);
  private readonly addBox = viewChild.required<ElementRef<HTMLDialogElement>>('addBox');
  private readonly nameField = viewChild<ElementRef<HTMLInputElement>>('nameField');
  private readonly settingsDialog = viewChild.required<NotebookSettingsComponent>('settings');
  private readonly layoutDialog = viewChild.required<NotebookLayoutComponent>('layout');
  /** The layout is offered for an empty notebook once, when the page first has the list. */
  private offered = false;

  constructor() {
    void this.load();
    this.sync.start();
    const tick = setInterval(() => this.now.set(Date.now()), 30_000);
    inject(DestroyRef).onDestroy(() => clearInterval(tick));
    // The name field gets the focus whenever the first step shows.
    effect(() => {
      const field = this.nameField();
      if (field && !this.plan()) queueMicrotask(() => field.nativeElement.focus());
    });
  }

  async load(): Promise<void> {
    try {
      const list = await this.api.list();
      this.notebooks.set(list.notebooks);
      this.canAdd.set(list.canAdd);
      const here = list.notebooks.find((nb) => nb.id === this.current);
      if (!this.offered && here?.notes === 'ready' && !here.remote) {
        this.offered = true;
        void this.layoutDialog().offerIfEmpty(here.id, here.name);
      }
    } catch (err) {
      this.notebook.fail(err);
    }
  }

  toggle(ev: Event): void {
    ev.stopPropagation();
    this.menuOpen.set(!this.menuOpen());
    if (this.menuOpen()) {
      this.now.set(Date.now());
      void this.load().then(() => this.loadSizesLater());
      void this.sync.refreshStatus();
    }
  }

  /** Sizes are measured in the background: ask again once, shortly, for any not there yet. */
  private loadSizesLater(): void {
    if (this.notebooks().every((nb) => nb.usage)) return;
    setTimeout(() => {
      if (this.menuOpen()) void this.load();
    }, 1500);
  }

  isOnline(d: SyncDevice): boolean {
    return online(d, this.now());
  }

  deviceText(d: SyncDevice): string {
    return deviceLine(d, this.now());
  }

  readonly replicaLabel = replicaLabel;

  when(iso: string | null): string {
    return ago(iso, this.now());
  }

  async decide(direction: 'local' | 'remote', allow: boolean): Promise<void> {
    await this.sync.decideDeletes(direction, allow);
  }


  /** Open another notebook: save what is open, then load the page for it. */
  async switchTo(id: string): Promise<void> {
    this.menuOpen.set(false);
    if (id === this.current) return;
    try {
      if (!(await this.notebook.readyToLeave())) return;
    } catch (err) {
      this.notebook.fail(err);
      return;
    }
    rememberNotebook(id);
    window.location.assign(notebookHome(id));
  }

  startAdd(): void {
    this.menuOpen.set(false);
    this.name.set('');
    this.folder.set('');
    this.remoteUrl.set('');
    this.remoteId.set('');
    this.plan.set(null);
    this.useLayout.set(true);
    this.problem.set(null);
    this.addBox().nativeElement.showModal();
  }

  closeAdd(ev?: Event): void {
    ev?.preventDefault();
    this.addBox().nativeElement.close();
    this.plan.set(null);
    this.problem.set(null);
  }

  /** First step: ask the server what adding would do. Second: add it, and open it. */
  async submitAdd(ev: Event): Promise<void> {
    ev.preventDefault();
    if (this.busy()) return;
    this.busy.set(true);
    this.problem.set(null);
    try {
      const plan = this.plan();
      if (!plan) {
        const url = this.remoteUrl().trim();
        const remote = url ? { url, notebook: this.remoteId().trim() || 'default' } : undefined;
        this.plan.set(await this.api.check(this.name().trim(), remote ? '' : this.folder().trim(), remote));
        return;
      }
      // The folder (or other server) confirmed is the one added, as the server gave it.
      const added = await this.api.add(plan.name, plan.create ? '' : plan.root, plan.remote, plan.empty && !plan.remote && this.useLayout());
      if (plan.empty && !this.useLayout()) dismissLayoutOffer(added.id);
      this.addBox().nativeElement.close();
      await this.switchTo(added.id);
    } catch (err) {
      this.problem.set(err instanceof Error ? err.message : String(err));
    } finally {
      this.busy.set(false);
    }
  }

  checked(ev: Event): boolean {
    return (ev.target as HTMLInputElement).checked;
  }

  addLayout(): void {
    this.menuOpen.set(false);
    void this.layoutDialog().addMissing(this.current, this.currentName());
  }

  openSettings(): void {
    this.menuOpen.set(false);
    void this.settingsDialog().open(this.current, this.currentName());
  }

  async rename(): Promise<void> {
    this.menuOpen.set(false);
    const others = this.notebooks().filter((nb) => nb.id !== this.current);
    const name = await this.dialogs.prompt({
      title: 'Rename notebook',
      label: 'Name',
      value: this.currentName(),
      confirm: 'Rename',
      message: 'Only the name the app shows changes. Its folder keeps its name.',
      validate: (v) => {
        const t = v.trim();
        if (!t) return 'A notebook needs a name.';
        if (t.length > 80) return 'A notebook’s name can be at most 80 characters.';
        if (others.some((nb) => nb.name.toLowerCase() === t.toLowerCase())) return 'There is already a notebook called that.';
        return null;
      },
    });
    if (!name || name === this.currentName()) return;
    try {
      const renamed = await this.api.rename(this.current, name);
      this.notebooks.update((list) => list.map((nb) => (nb.id === renamed.id ? renamed : nb)));
    } catch (err) {
      this.notebook.fail(err);
    }
  }

  async remove(): Promise<void> {
    this.menuOpen.set(false);
    const nb = this.notebooks().find((n) => n.id === this.current);
    if (!nb || nb.isDefault) return;
    const ok = await this.dialogs.confirm({
      title: `Remove “${nb.name}” from the list?`,
      message: `Its folder and every note in it stay where they are${nb.root ? `, in ${nb.root}` : ''}, and so does its version history. You can add the folder again later.`,
      confirm: 'Remove from list',
      danger: true,
    });
    if (!ok) return;
    try {
      if (!(await this.notebook.readyToLeave())) return;
      await this.api.remove(nb.id);
      rememberNotebook(DEFAULT_NOTEBOOK);
      window.location.assign(notebookHome(DEFAULT_NOTEBOOK));
    } catch (err) {
      this.notebook.fail(err);
    }
  }
}
