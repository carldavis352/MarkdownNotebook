import { ChangeDetectionStrategy, Component, computed, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { ConflictsComponent } from './conflicts';
import { ago, deviceLine, online, replicaLabel, syncDot } from './sync-text';
import { SyncService } from './sync.service';

/**
 * Beside the notebook's name: a dot for how peer sync with other computers is doing (shown only
 * when some computer syncs this notebook), with the list of those computers on a click, and a
 * ⚠ button with the number of notes changed in two places at once, which opens the conflicts
 * screen.
 */
@Component({
  selector: 'app-sync-status',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConflictsComponent],
  host: { '(document:click)': 'devicesOpen.set(false)', '(document:keydown.escape)': 'devicesOpen.set(false)' },
  template: `
    @if (dot(); as d) {
      <button
        type="button"
        class="dot-button"
        [title]="d.text"
        [attr.aria-label]="'Peer sync: ' + d.text"
        [attr.aria-expanded]="devicesOpen()"
        (click)="toggleDevices($event)"
        data-testid="sync-dot"
      >
        <span class="dot" [attr.data-state]="d.state"></span>
      </button>
    }
    @if (sync.conflicts().length) {
      <button type="button" class="conflicts" (click)="showConflicts.set(true)" title="Notes edited in two places at once — compare and choose" data-testid="conflicts-toggle">
        ⚠ {{ sync.conflicts().length }}
      </button>
    }
    @if (devicesOpen()) {
      <div class="devices" role="dialog" aria-label="Computers that sync this notebook" (click)="$event.stopPropagation()" data-testid="sync-devices">
        @if (sync.status(); as st) {
          @if (st.replica; as r) {
            <div class="label">Copy of a notebook on another server</div>
            <div class="line">
              <span>Syncs with {{ st.remote?.url ?? r.remote }} — <strong>{{ replicaLabel(r.state) }}</strong>, last {{ when(r.lastSync) }}</span>
            </div>
            @if (r.lastError) {
              <div class="line warn">{{ r.lastError }}</div>
            }
          }
          @if (st.hub.devices.length) {
            <div class="label">Synced with</div>
          }
        }
        @for (d of sync.status()?.hub?.devices ?? []; track d.device) {
          <div class="line">
            <span class="dot" [attr.data-state]="isOnline(d) ? 'ok' : 'off'"></span>
            <span>{{ line(d) }}</span>
          </div>
        }
      </div>
    }
    @if (showConflicts()) {
      <app-conflicts (closed)="showConflicts.set(false)" />
    }
  `,
  styles: `
    :host { position: relative; display: flex; align-items: center; gap: 0.3rem; }
    .dot-button { display: flex; align-items: center; background: none; border: 0; padding: 0.3rem; border-radius: 4px; cursor: pointer; }
    .dot-button:hover, .dot-button:focus-visible { background: var(--hover); }
    .dot { display: inline-block; width: 0.55rem; height: 0.55rem; border-radius: 50%; background: var(--text-muted); flex: none; }
    .dot[data-state='ok'] { background: var(--ok); }
    .dot[data-state='busy'] { background: var(--accent); }
    .dot[data-state='warn'] { background: var(--warn); }
    .dot[data-state='off'] { background: var(--text-muted); }
    .conflicts { border: 1px solid var(--warn); color: var(--warn); background: none; border-radius: 6px; padding: 0.15rem 0.45rem; cursor: pointer; font: inherit; font-size: 0.85rem; }
    .conflicts:hover { background: var(--warn-bg); }
    .devices {
      position: absolute; z-index: 30; left: 0; top: calc(100% + 0.3rem); min-width: 18rem; max-width: 26rem;
      background: var(--surface-overlay); border: 1px solid var(--border); border-radius: 8px;
      box-shadow: 0 8px 24px var(--shadow); padding: 0.45rem 0.6rem;
    }
    .label { font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-muted); margin-bottom: 0.25rem; }
    .line { font-size: 0.85rem; color: var(--text); margin: 0.2rem 0; display: flex; align-items: baseline; gap: 0.35rem; }
    .line .dot { position: relative; top: 0.05rem; }
    .line.warn { color: var(--danger); }
    .label + .line + .label, .line + .label { margin-top: 0.45rem; }
  `,
})
export class SyncStatusComponent implements OnInit, OnDestroy {
  readonly sync = inject(SyncService);
  readonly showConflicts = signal(false);
  readonly devicesOpen = signal(false);
  /** Ticks every 30 s, so "connected" and "3 min ago" move on between refreshes. */
  private readonly now = signal(Date.now());
  private timer: ReturnType<typeof setInterval> | null = null;
  readonly dot = computed(() => syncDot(this.sync.status(), this.now()));

  ngOnInit(): void {
    this.sync.start();
    this.timer = setInterval(() => this.now.set(Date.now()), 30_000);
  }

  ngOnDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  toggleDevices(event: Event): void {
    event.stopPropagation();
    this.now.set(Date.now());
    this.devicesOpen.set(!this.devicesOpen());
    if (this.devicesOpen()) void this.sync.refreshStatus();
  }

  isOnline(d: Parameters<typeof online>[0]): boolean {
    return online(d, this.now());
  }

  readonly replicaLabel = replicaLabel;

  when(iso: string | null): string {
    return ago(iso, this.now());
  }

  line(d: Parameters<typeof deviceLine>[0]): string {
    return deviceLine(d, this.now());
  }
}
