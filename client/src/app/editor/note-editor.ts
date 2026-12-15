import { Component, DestroyRef, ElementRef, effect, inject, input, output, untracked, viewChild } from '@angular/core';
import { AttachService } from '../files/attach.service';
import { copyCodeBlock } from '../markdown/clipboard';
import { renderMarkdown } from '../markdown/markdown';
import { NotebookService } from '../notebook.service';
import { pasteAsMarkdown } from '../markdown/paste-markdown';
import type { NoteEditor } from './live-editor';

/**
 * Hosts the CodeMirror editor (live-editor.ts) for one note in live or source mode. The editor's
 * code is fetched the first time a note is edited. `text` is read when the editor is made, and
 * again whenever it changes from outside (a reload); typing goes out through `textChange`.
 */
@Component({
  selector: 'app-note-editor',
  template: `<div #host class="editor-host" (click)="onClick($event)"></div>`,
  styles: `
    :host { display: block; }
    .editor-host { min-height: 60vh; }
  `,
})
export class NoteEditorComponent {
  readonly mode = input.required<'live' | 'source'>();
  readonly text = input.required<string>();
  readonly textChange = output<string>();
  readonly save = output<void>();
  readonly openLink = output<string>();
  /** The note's path, for links to the files attached to it. */
  readonly path = input.required<string>();

  private readonly notebook = inject(NotebookService);
  private readonly attacher = inject(AttachService);

  private readonly host = viewChild.required<ElementRef<HTMLElement>>('host');
  private editor: NoteEditor | null = null;

  constructor() {
    let gone = false;
    inject(DestroyRef).onDestroy(() => {
      gone = true;
      this.editor?.destroy();
    });

    // A new editor for each mode.
    effect((onCleanup) => {
      const mode = this.mode();
      const parent = this.host().nativeElement;
      let stale = false;
      onCleanup(() => {
        stale = true;
        this.editor?.destroy();
        this.editor = null;
      });
      void import('./live-editor').then(({ createNoteEditor }) => {
        if (stale || gone) return;
        this.editor = createNoteEditor({
          parent,
          mode,
          text: untracked(this.text),
          onChange: (text) => this.textChange.emit(text),
          onSave: () => this.save.emit(),
          onOpenLink: (href) => this.openLink.emit(href),
          render: (markdown) => renderMarkdown(markdown, { note: untracked(this.path), files: untracked(this.notebook.fileIndex) }),
          onFiles: (files) => void this.attach(files),
          onPaste: (data) => pasteAsMarkdown(data.getData('text/html'), data.getData('text/plain')),
        });
        // Not while a dialog is open (the find box, say): it keeps the keys.
        if (!document.querySelector('dialog[open]')) this.editor.focus();
        parent.dataset['ready'] = mode;
      });
    });

    effect(() => {
      const text = this.text();
      untracked(() => this.editor?.setText(text));
    });

    // An upload, or a file that appeared: look the pictures up again.
    effect(() => {
      this.notebook.fileIndex();
      untracked(() => this.editor?.redraw());
    });
  }

  /** Type `text` where the cursor is. */
  insert(text: string): void {
    this.editor?.insert(text);
    this.editor?.focus();
  }

  private async attach(files: File[]): Promise<void> {
    const markdown = await this.attacher.attach(files, untracked(this.path));
    if (markdown) this.insert(markdown);
  }

  onClick(ev: MouseEvent): void {
    if (copyCodeBlock(ev.target)) ev.preventDefault();
    const link = (ev.target as HTMLElement).closest?.<HTMLAnchorElement>('.lp-rendered a[href]');
    if (link) {
      ev.preventDefault();
      this.openLink.emit(link.getAttribute('href') ?? '');
    }
  }
}
