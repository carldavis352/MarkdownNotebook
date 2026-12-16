import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { copyText } from '../markdown/clipboard';
import { NotebookService } from '../notebook.service';
import { SyncService } from '../sync/sync.service';
import { devicePathOf } from '../tree/tree-model';
import { fileMeta, fileName, fileUrl, formatSize, isRunnable, KIND_ICON, kindOf } from './files';
import { trustedPdfFrame } from './pdf-frame';

/** Text bigger than this is offered as a download, not drawn in the page. */
export const TEXT_PREVIEW_MAX = 2 * 1024 * 1024;

/**
 * A file that is not a note, open in place of a note (`?file=attachments/Seed+list.pdf`): a
 * picture, a player for sound or film, a PDF in the browser's own viewer, text (code, CSV, plain
 * text) as text, or, for anything else, a button to download it. Text is drawn as
 * text only, never as a page, and only up to TEXT_PREVIEW_MAX. The file is served read-only; nothing here changes it.
 *
 * As in the original, the head shows the file's icon, name, size and when it changed, with Copy path
 * (its full path on the computer running the app, asked for only when clicked), Open in new tab,
 * Download and ✕ to close the tab; below it, where the file is in the notebook. A file only another
 * device keeps (peer sync lists it) opens too, to say where it is: Copy path then copies its path
 * on that device.
 */
@Component({
  selector: 'app-file-view',
  template: `
    @if (path(); as p) {
      <header class="file-head">
        <span class="icon" aria-hidden="true">{{ icon() }}</span>
        <div class="title">
          <h1>{{ name() }}</h1>
          @if (meta()) {
            <div class="meta" data-testid="file-meta">{{ meta() }}</div>
          }
        </div>
        <button type="button" class="button" (click)="copyPath()" data-testid="file-copy-path">{{ copied() ? 'Copied' : 'Copy path' }}</button>
        @if (!away()) {
          @if (kind() !== 'other' && !runnable()) {
            <a class="button" [href]="url()" target="_blank" rel="noopener">Open in new tab</a>
          }
          <a class="button" [href]="download()" download>Download</a>
        }
        <button type="button" class="close" title="Close" aria-label="Close" (click)="closed.emit()" data-testid="file-close">✕</button>
      </header>
      <div class="where" [title]="away()?.path || p">{{ away()?.path || p }}</div>
      <div class="page" data-testid="file-view">
        @if (away(); as a) {
          <p class="muted" data-testid="file-away">
            This file stays on <strong>{{ a.device }}</strong>. The server lists it but does not store it, so it can't be opened here. Open it on {{ a.device }}, or copy its path for an AI session there.
          </p>
        } @else if (!info()) {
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
    .file-head { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; padding: 0.9rem 1.1rem 0; }
    .icon { font-size: 1.6rem; }
    .title { flex: 1 1 12rem; min-width: 0; }
    h1 { font-size: 1.15rem; margin: 0; overflow-wrap: anywhere; }
    .meta { font-size: 0.8rem; color: var(--text-muted); }
    .button {
      font: inherit; font-size: 0.85rem; padding: 0.3rem 0.6rem; border: 1px solid var(--border); border-radius: 6px; cursor: pointer;
      color: var(--text); background: var(--surface); text-decoration: none;
    }
    .button:hover { border-color: var(--accent); }
    .close { border: 0; background: none; color: var(--text); font-size: 1rem; cursor: pointer; padding: 0.3rem 0.4rem; }
    .where { padding: 0.5rem 1.1rem 0; font-family: ui-monospace, Consolas, monospace; font-size: 0.78rem; color: var(--text-muted); overflow-wrap: anywhere; }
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
  /** ✕: close the tab. */
  readonly closed = output<void>();
  /** Copy path was clicked a moment ago. */
  readonly copied = signal(false);
  private readonly sync = inject(SyncService);
  readonly info = computed(() => this.notebook.fileIndex().get(this.path() ?? ''));
  /** Where the file is when only another device keeps it (and its size, for the line under the name). */
  readonly away = computed(() => {
    const path = this.path() ?? '';
    const there = this.info() ? undefined : this.sync.elsewhere().get(path);
    return there ? { device: there.device, size: there.size, path: devicePathOf(there.root, path) } : null;
  });
  readonly name = computed(() => fileName(this.path() ?? ''));
  /** What the server's listing says it is (a `.pdf` that doesn't start as one is `other`), else its name. */
  readonly kind = computed(() => this.info()?.kind ?? kindOf(this.path() ?? ''));
  readonly icon = computed(() => KIND_ICON[this.kind()]);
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
    const away = this.away();
    return info ? fileMeta(info) : away ? `${formatSize(away.size)} · only on ${away.device}` : '';
  });

  /** Copy the file's full path on the computer running the app: asked for only now, when wanted. */
  async copyPath(): Promise<void> {
    const away = this.away();
    if (away) {
      if (away.path && (await copyText(away.path))) this.showCopied();
      return;
    }
    const path = this.info()?.path ?? this.path();
    if (!path) return;
    let full: string;
    try {
      full = (await this.notebook.api.fullPath(path, 'file')).path;
    } catch (err) {
      this.notebook.fail(err);
      return;
    }
    if (!(await copyText(full))) {
      this.notebook.fail(new Error('Could not copy the path.'));
      return;
    }
    this.showCopied();
  }

  private showCopied(): void {
    this.copied.set(true);
    setTimeout(() => this.copied.set(false), 1500);
  }
}
