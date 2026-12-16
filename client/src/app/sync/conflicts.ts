import { ChangeDetectionStrategy, Component, inject, OnInit, output, signal } from '@angular/core';
import type { ConflictCompare } from '../api/notebook-api';
import { NotebookService } from '../notebook.service';
import { conflictLabel, size, toRows, type Row } from './sync-text';
import { SyncService } from './sync.service';

/**
 * Notes that were changed in two places at once and could not be merged (the conflict copies sync
 * kept beside them), with a side-by-side compare and a choice of which to keep.
 *
 * Either choice is an ordinary change on the server, so version history keeps the side not kept,
 * and every synced computer gets the result.
 */
@Component({
  selector: 'app-conflicts',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'closed.emit()' },
  template: `
    <div class="backdrop" (click)="closed.emit()"></div>
    <section class="panel" role="dialog" aria-label="Sync conflicts" data-testid="conflicts-panel">
      <header>
        <h2>Edited in two places</h2>
        <button type="button" class="close" (click)="closed.emit()" aria-label="Close">×</button>
      </header>

      @if (!selected()) {
        <p class="intro">
          Each of these notes was changed on two computers before they synced, in the same lines, so neither version could be merged into the other. Both are kept: the
          note itself, and a <em>conflict copy</em> beside it. Compare them and keep one.
        </p>
        @for (c of sync.conflicts(); track c.copy) {
          <button type="button" class="item" (click)="openCompare(c.copy)" data-testid="conflict-item">
            <span class="item-name">{{ c.original }}</span>
            <span class="item-where">conflict copy from {{ label(c.copy) }}</span>
          </button>
        } @empty {
          <p class="intro">Nothing to resolve.</p>
        }
      } @else {
        @let cmp = selected()!;
        <button type="button" class="back" (click)="selected.set(null)">← All conflicts</button>
        <h3 class="title">{{ cmp.original }}</h3>
        <div class="legend">
          <span class="tag orig">Current note</span>
          <span class="tag copy">Conflict copy — {{ label(cmp.copy) }}</span>
        </div>

        @if (!cmp.originalExists) {
          <p class="intro">The note itself has since been deleted; only the conflict copy is left.</p>
        }
        @if (cmp.text) {
          <div class="compare" data-testid="conflict-compare">
            @for (row of rows(); track $index) {
              @if (row.kind === 'same') {
                @for (line of row.head; track $index) {
                  <div class="line same"><span>{{ line || ' ' }}</span><span>{{ line || ' ' }}</span></div>
                }
                @if (row.folded) {
                  <div class="fold">⋯ {{ row.folded }} unchanged line{{ row.folded === 1 ? '' : 's' }} ⋯</div>
                }
                @for (line of row.tail; track $index) {
                  <div class="line same"><span>{{ line || ' ' }}</span><span>{{ line || ' ' }}</span></div>
                }
              } @else {
                <div class="line diff">
                  <span class="orig">@for (l of row.original; track $index) {<div>{{ l || ' ' }}</div>}</span>
                  <span class="copy">@for (l of row.copy; track $index) {<div>{{ l || ' ' }}</div>}</span>
                </div>
              }
            }
          </div>
        } @else {
          <p class="intro">Not a text file, so it can't be shown line by line: the note is {{ size(cmp.originalSize) }}, the copy {{ size(cmp.copySize) }}. Open each to look.</p>
        }

        <div class="actions">
          @if (cmp.originalExists) {
            <button type="button" (click)="keep('original')" [disabled]="sync.busy()" data-testid="keep-original">Keep the current note</button>
          }
          <button type="button" (click)="keep('copy')" [disabled]="sync.busy()" data-testid="keep-copy">Keep the conflict copy</button>
          @if (cmp.originalExists) {
            <button type="button" class="plain" (click)="open(cmp.original)">Open note</button>
          }
          <button type="button" class="plain" (click)="open(cmp.copy)">Open copy</button>
        </div>
        <p class="hint">The version you don't keep stays in version history.</p>
      }
      @if (sync.error(); as e) {
        <p class="warn" role="alert">{{ e }}</p>
      }
    </section>
  `,
  styles: `
    .backdrop { position: fixed; inset: 0; background: var(--backdrop); z-index: 40; }
    .panel {
      position: fixed; z-index: 41; top: 5vh; left: 50%; transform: translateX(-50%);
      width: min(64rem, calc(100vw - 2rem)); max-height: 90vh; overflow-y: auto; box-sizing: border-box;
      background: var(--surface); color: var(--text); border: 1px solid var(--border);
      border-radius: 10px; box-shadow: 0 16px 48px var(--shadow); padding: 1rem 1.2rem; font-weight: 400;
    }
    header { display: flex; align-items: center; justify-content: space-between; }
    h2 { font-size: 1.05rem; margin: 0; }
    .close { background: none; border: 0; font-size: 1.4rem; cursor: pointer; color: inherit; }
    .intro, .hint { color: var(--text-secondary); font-size: 0.9rem; }
    .hint { font-size: 0.8rem; }
    .item {
      display: flex; flex-direction: column; align-items: flex-start; width: 100%; text-align: left;
      background: none; border: 1px solid var(--border); border-radius: 6px; padding: 0.5rem 0.6rem;
      margin-bottom: 0.4rem; cursor: pointer; color: inherit; font: inherit;
    }
    .item:hover { background: var(--hover); }
    .item-name { font-weight: 600; }
    .item-where { font-size: 0.8rem; color: var(--text-secondary); }
    .back { background: none; border: 0; color: var(--accent); cursor: pointer; font: inherit; padding: 0; margin-top: 0.4rem; }
    .title { margin: 0.5rem 0 0.3rem; font-size: 1rem; word-break: break-all; }
    .legend { display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem; margin-bottom: 0.3rem; }
    .tag { font-size: 0.78rem; font-weight: 600; padding: 0.2rem 0.4rem; border-radius: 4px; }
    .tag.orig, .diff .orig { background: var(--diff-add-bg); }
    .tag.copy, .diff .copy { background: var(--warn-bg); }
    .compare { border: 1px solid var(--border); border-radius: 6px; font-family: ui-monospace, Consolas, monospace; font-size: 0.8rem; }
    .line { display: grid; grid-template-columns: 1fr 1fr; }
    .line > span { padding: 0.05rem 0.5rem; white-space: pre-wrap; word-break: break-word; min-width: 0; }
    .line > span:first-child { border-right: 1px solid var(--border); }
    .same { color: var(--text-secondary); }
    .fold { text-align: center; color: var(--text-muted); font-size: 0.75rem; padding: 0.15rem; background: var(--bg); }
    .actions { display: flex; gap: 0.5rem; flex-wrap: wrap; margin-top: 0.8rem; }
    .actions button {
      font: inherit; font-size: 0.9rem; padding: 0.35rem 0.8rem; border-radius: 6px; cursor: pointer;
      border: 1px solid var(--accent); background: var(--accent); color: var(--accent-contrast);
    }
    .actions button.plain { background: var(--surface-overlay); color: var(--text); border-color: var(--border-control); }
    .warn { color: var(--danger); }
  `,
})
export class ConflictsComponent implements OnInit {
  readonly sync = inject(SyncService);
  private readonly notebook = inject(NotebookService);
  readonly closed = output<void>();
  readonly selected = signal<ConflictCompare | null>(null);
  readonly rows = signal<Row[]>([]);
  readonly label = conflictLabel;
  readonly size = size;

  ngOnInit(): void {
    void this.sync.refreshConflicts();
  }

  async openCompare(copy: string): Promise<void> {
    const cmp = await this.sync.compare(copy);
    if (!cmp) return;
    this.rows.set(toRows(cmp.blocks));
    this.selected.set(cmp);
  }

  async keep(which: 'original' | 'copy'): Promise<void> {
    const cmp = this.selected();
    if (!cmp) return;
    if (!(await this.sync.resolve(cmp, which))) return;
    this.selected.set(null);
    if (this.sync.conflicts().length === 0) this.closed.emit();
  }

  open(path: string): void {
    this.notebook.open(path);
    this.closed.emit();
  }
}
