import { Component, computed, inject, input } from '@angular/core';
import { NotebookService } from '../notebook.service';
import { fileName, fileUrl, formatSize, kindOf } from './files';

const KIND_LABEL = { image: 'Picture', audio: 'Recording', video: 'Video', pdf: 'PDF', other: 'File' } as const;

/**
 * A file that is not a note, open in place of a note (`?file=attachments/Seed+list.pdf`): a
 * picture, a player for sound or film, or, for a PDF or anything else, buttons to open it in the
 * browser's own viewer or to download it. The file is served read-only; nothing here changes it.
 */
@Component({
  selector: 'app-file-view',
  template: `
    @if (path(); as p) {
      <header class="note-head">
        <div class="place">
          @for (f of folders(); track $index) {
            <span class="crumb">{{ f }}</span><span class="sep" aria-hidden="true">/</span>
          }
          <h1>{{ name() }}</h1>
        </div>
        <span class="meta">{{ meta() }}</span>
        @if (kind() !== 'other') {
          <a class="button" [href]="url()" target="_blank" rel="noopener">Open in a new tab</a>
        }
        <a class="button" [href]="download()" download>Download</a>
      </header>
      <div class="page" data-testid="file-view">
        @if (!info()) {
          <p class="muted">{{ notebook.files().length ? 'This file is not in the notebook.' : 'Loading…' }}</p>
        } @else {
          @switch (kind()) {
            @case ('image') {
              <img [src]="url()" [alt]="name()" />
            }
            @case ('audio') {
              <audio controls preload="metadata" [src]="url()"></audio>
            }
            @case ('video') {
              <video controls preload="metadata" [src]="url()"></video>
            }
            @case ('pdf') {
              <p class="muted">A PDF opens in your browser’s own viewer: use <strong>Open in a new tab</strong>, or download it.</p>
            }
            @default {
              <p class="muted">The app can’t show this kind of file. Download it to open it in another program.</p>
            }
          }
        }
      </div>
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 0; height: 100%; }
    .note-head { display: flex; align-items: center; gap: 1rem; padding: 0.55rem 1.5rem; border-bottom: 1px solid var(--border); background: var(--toolbar-bg); }
    .place { flex: 1; min-width: 0; display: flex; align-items: baseline; gap: 0.35rem; white-space: nowrap; overflow: hidden; }
    .crumb, .sep, .meta { color: var(--text-secondary); font-size: 0.9rem; }
    h1 { margin: 0; font-size: 1.05rem; font-weight: 600; overflow: hidden; text-overflow: ellipsis; }
    .button {
      font-size: 0.85rem; padding: 0.25rem 0.75rem; border: 1px solid var(--border); border-radius: 6px;
      color: var(--text); background: var(--surface); text-decoration: none;
    }
    .button:hover { border-color: var(--accent); }
    .page { flex: 1; overflow: auto; padding: 1.5rem 2rem; display: flex; flex-direction: column; align-items: center; gap: 1rem; }
    img, video { max-width: 100%; max-height: 75vh; border-radius: 6px; }
    audio { width: min(32rem, 100%); }
    .muted { color: var(--text-secondary); max-width: 36rem; }
  `,
})
export class FileViewComponent {
  readonly notebook = inject(NotebookService);
  /** The file shown (the tab's path). */
  readonly path = input<string | null>(null);
  readonly info = computed(() => this.notebook.fileIndex().get(this.path() ?? ''));
  readonly name = computed(() => fileName(this.path() ?? ''));
  readonly folders = computed(() => (this.path() ?? '').split('/').slice(0, -1));
  readonly kind = computed(() => kindOf(this.path() ?? ''));
  readonly url = computed(() => fileUrl(this.info()?.path ?? this.path() ?? ''));
  readonly download = computed(() => fileUrl(this.info()?.path ?? this.path() ?? '', true));
  readonly meta = computed(() => {
    const info = this.info();
    return info ? `${KIND_LABEL[this.kind()]} · ${formatSize(info.size)}` : '';
  });
}
