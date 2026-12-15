import { Component, computed, ElementRef, inject, signal, viewChild } from '@angular/core';
import type { NotebookFile } from '../api/notebook-api';
import { NotebookService } from '../notebook.service';
import { DialogService } from '../shared/dialog';
import { fileName, fileUrl, formatSize } from './files';

/**
 * Attachments that no note mentions any more, to tidy up. The list is only ever a suggestion:
 * nothing is deleted until the person ticks files and confirms, and the server checks each of
 * them again before it deletes it.
 */
@Component({
  selector: 'app-unused-attachments',
  template: `
    <button type="button" class="open" (click)="show()" title="List attachments that no note uses, and delete the ones you pick">Find unused attachments…</button>
    <dialog #box (close)="closed()" aria-labelledby="unused-title" data-testid="unused-attachments">
      @if (open()) {
        <h2 id="unused-title">Unused attachments</h2>
        @if (files(); as list) {
          @if (list.length === 0) {
            <p class="message">Every file in the {{ folder() }} folder is used by a note.</p>
          } @else {
            <p class="message">No note mentions these files in the {{ folder() }} folder. Tick the ones to delete.</p>
            <label class="all"><input type="checkbox" [checked]="allPicked()" (change)="pickAll(!allPicked())" /> All {{ list.length }}</label>
            <ul>
              @for (f of list; track f.path) {
                <li>
                  <label>
                    <input type="checkbox" [checked]="picked().has(f.path)" (change)="toggle(f.path)" />
                    @if (f.kind === 'image') {
                      <img [src]="url(f.path)" alt="" loading="lazy" />
                    } @else {
                      <span class="thumb" aria-hidden="true">{{ f.kind === 'other' ? 'file' : f.kind }}</span>
                    }
                    <span class="name">{{ name(f.path) }}</span>
                    <span class="size">{{ size(f.size) }}</span>
                  </label>
                </li>
              }
            </ul>
          }
        } @else {
          <p class="message">Looking through the notes…</p>
        }
        <div class="buttons">
          <button type="button" (click)="box.close()">Close</button>
          <button type="button" class="primary danger" [disabled]="picked().size === 0" (click)="remove()">Delete {{ picked().size || '' }} selected…</button>
        </div>
      }
    </dialog>
  `,
  styles: `
    .open { border: 1px solid var(--border-strong); background: var(--toolbar-bg); color: var(--text); border-radius: 6px; padding: 6px 10px; font-size: 12px; }
    .open:hover { background: var(--toolbar-hover); }
    dialog {
      border: 1px solid var(--border); border-radius: 8px; padding: 1.25rem 1.5rem; width: min(34rem, 90vw);
      background: var(--surface-overlay); color: var(--text); box-shadow: 0 10px 30px var(--shadow);
    }
    dialog::backdrop { background: var(--backdrop); }
    h2 { margin: 0 0 0.75rem; font-size: 1.1rem; }
    .message { margin: 0 0 0.75rem; color: var(--text-secondary); }
    ul { list-style: none; margin: 0.5rem 0 0; padding: 0; max-height: 50vh; overflow: auto; border-top: 1px solid var(--border); }
    li { border-bottom: 1px solid var(--border); }
    li label, .all { display: flex; align-items: center; gap: 0.6rem; padding: 0.35rem 0.25rem; cursor: pointer; }
    .all { font-size: 0.9rem; color: var(--text-secondary); }
    img, .thumb { width: 2.5rem; height: 2.5rem; object-fit: cover; border-radius: 4px; background: var(--bg); flex: none; }
    .thumb { display: grid; place-items: center; font-size: 0.65rem; color: var(--text-secondary); border: 1px solid var(--border); }
    .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .size { color: var(--text-secondary); font-size: 0.85rem; }
    .buttons { display: flex; justify-content: flex-end; gap: 0.5rem; margin-top: 1.25rem; }
  `,
})
export class UnusedAttachmentsComponent {
  private readonly notebook = inject(NotebookService);
  private readonly dialogs = inject(DialogService);
  private readonly box = viewChild.required<ElementRef<HTMLDialogElement>>('box');

  readonly open = signal(false);
  /** The unused files; null while they are looked for. */
  readonly files = signal<NotebookFile[] | null>(null);
  readonly picked = signal<Set<string>>(new Set());
  readonly folder = computed(() => this.notebook.settings().attachmentsDir);
  readonly allPicked = computed(() => (this.files()?.length ?? 0) > 0 && this.picked().size === this.files()!.length);
  readonly url = (path: string) => fileUrl(path);
  readonly name = fileName;
  readonly size = formatSize;

  async show(): Promise<void> {
    this.files.set(null);
    this.picked.set(new Set());
    this.open.set(true);
    this.box().nativeElement.showModal();
    await this.load();
  }

  closed(): void {
    this.open.set(false);
    this.files.set(null);
  }

  private async load(): Promise<void> {
    try {
      const { files } = await this.notebook.api.unusedAttachments();
      if (this.box().nativeElement.open) this.files.set(files);
    } catch (err) {
      this.box().nativeElement.close();
      this.notebook.fail(err);
    }
  }

  toggle(path: string): void {
    const next = new Set(this.picked());
    if (!next.delete(path)) next.add(path);
    this.picked.set(next);
  }

  pickAll(on: boolean): void {
    this.picked.set(new Set(on ? (this.files() ?? []).map((f) => f.path) : []));
  }

  async remove(): Promise<void> {
    const paths = [...this.picked()];
    const one = paths.length === 1;
    const ok = await this.dialogs.confirm({
      title: one ? `Delete ${fileName(paths[0]!)}?` : `Delete ${paths.length} attachments?`,
      message: `${one ? 'It is' : 'They are'} deleted from the notebook folder, and can't be brought back from here. A file that a note has started to use since this list was made is kept.`,
      confirm: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      const { deleted, kept } = await this.notebook.api.deleteAttachments(paths);
      const text = `Deleted ${deleted.length} attachment${deleted.length === 1 ? '' : 's'}.${kept.length ? ` Kept ${kept.length} that ${kept.length === 1 ? 'is' : 'are'} in use now.` : ''}`;
      this.notebook.notice.set({ text, tone: 'info' });
    } catch (err) {
      this.notebook.fail(err);
    }
    await this.notebook.refreshFiles();
    this.picked.set(new Set());
    this.files.set(null);
    await this.load();
  }
}
