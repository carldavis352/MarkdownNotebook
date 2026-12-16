import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { NotebookService } from '../notebook.service';
import { fileName, fileUrl, formatSize, isRunnable, kindOf } from './files';
import { trustedPdfFrame } from './pdf-frame';

/** Text bigger than this is offered as a download, not drawn in the page. */
export const TEXT_PREVIEW_MAX = 2 * 1024 * 1024;

const KIND_LABEL = { image: 'Picture', audio: 'Recording', video: 'Video', pdf: 'PDF', text: 'Text', other: 'File' } as const;

/**
 * A file that is not a note, open in place of a note (`?file=attachments/Seed+list.pdf`): a
 * picture, a player for sound or film, a PDF in the browser's own viewer, text (code, CSV, plain
 * text) as text, or, for anything else, a button to download it. Text is drawn as
 * text only, never as a page, and only up to TEXT_PREVIEW_MAX. The file is served read-only; nothing here changes it.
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
        @if (kind() !== 'other' && !runnable()) {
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
            @case ('text') {
              @if (text() !== null) {
                <pre class="text" data-testid="file-text">{{ text() }}</pre>
              } @else {
                <p class="muted">{{ textNote() }}</p>
              }
            }
            @case ('pdf') {
              @if (frameUrl(); as src) {
                <iframe class="doc" [src]="src" [title]="name()" data-testid="file-pdf"></iframe>
              }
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
    .doc { flex: 1 1 auto; align-self: stretch; box-sizing: border-box; min-height: 70vh; width: 100%; border: 1px solid var(--border); border-radius: 6px; }
    audio { width: min(32rem, 100%); }
    .muted { color: var(--text-secondary); max-width: 36rem; }
    .text {
      align-self: stretch; margin: 0; padding: 0.75rem 1rem; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 0.85rem;
      font-family: ui-monospace, 'Cascadia Code', Consolas, monospace; background: var(--code-bg); color: var(--code-text);
      border: 1px solid var(--border); border-radius: 6px;
    }
  `,
})
export class FileViewComponent {
  readonly notebook = inject(NotebookService);
  private readonly sanitizer = inject(DomSanitizer);
  /** The file shown (the tab's path). */
  readonly path = input<string | null>(null);
  readonly info = computed(() => this.notebook.fileIndex().get(this.path() ?? ''));
  readonly name = computed(() => fileName(this.path() ?? ''));
  readonly folders = computed(() => (this.path() ?? '').split('/').slice(0, -1));
  /** What the server's listing says it is (a `.pdf` that doesn't start as one is `other`), else its name. */
  readonly kind = computed(() => this.info()?.kind ?? kindOf(this.path() ?? ''));
  /** A program, script or shortcut: the server only sends it as a download. */
  readonly runnable = computed(() => isRunnable(this.path() ?? ''));
  readonly url = computed(() => fileUrl(this.info()?.path ?? this.path() ?? ''));
  readonly download = computed(() => fileUrl(this.info()?.path ?? this.path() ?? '', true));
  /** A listed PDF's path alone, so a refreshed file list does not reload the PDF being read. */
  private readonly pdfPath = computed(() => {
    const info = this.info();
    return info?.kind === 'pdf' ? info.path : null;
  });
  /** The PDF's address for the frame: built and checked in pdf-frame.ts, from the listing's own path. */
  readonly frameUrl = computed(() => {
    const path = this.pdfPath();
    return path === null ? null : trustedPdfFrame(this.sanitizer, path, { path, kind: 'pdf' });
  });
  /** A text file's text, once read; until then (or instead) what to say. */
  readonly text = signal<string | null>(null);
  readonly textNote = signal('Loading…');

  constructor() {
    // A link in a PDF opens in the whole tab, even from the frame (the browser's viewer does that,
    // and no header stops it: see PDF_POLICY in server/src/notes/files.ts). While one is shown, the
    // browser asks before the app's tab goes anywhere else, so a PDF can't quietly replace the app
    // with another site.
    effect((onCleanup) => {
      if (!this.frameUrl()) return;
      const ask = (ev: BeforeUnloadEvent) => ev.preventDefault();
      window.addEventListener('beforeunload', ask);
      onCleanup(() => window.removeEventListener('beforeunload', ask));
    });
    effect((onCleanup) => {
      const info = this.info();
      this.text.set(null);
      if (!info || this.kind() !== 'text') return;
      if (info.size > TEXT_PREVIEW_MAX) {
        this.textNote.set(`Too large to show here (${formatSize(info.size)}). Download it to open it.`);
        return;
      }
      this.textNote.set('Loading…');
      const stop = new AbortController();
      onCleanup(() => stop.abort());
      // Only as much as is shown: the file may have grown since it was listed.
      fetch(fileUrl(info.path), { signal: stop.signal, headers: { Range: `bytes=0-${TEXT_PREVIEW_MAX - 1}` } })
        .then((res) => (res.ok ? res.text() : Promise.reject(new Error(String(res.status)))))
        .then((text) => this.text.set(text.slice(0, TEXT_PREVIEW_MAX)))
        .catch(() => {
          if (!stop.signal.aborted) this.textNote.set('The file could not be read.');
        });
    });
  }

  readonly meta = computed(() => {
    const info = this.info();
    return info ? `${KIND_LABEL[this.kind()]} · ${formatSize(info.size)}` : '';
  });
}
