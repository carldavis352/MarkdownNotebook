import { Component, DestroyRef, ElementRef, effect, inject, input, output, untracked, viewChild } from '@angular/core';
import { newNotePath, splitLink } from '../links/wikilinks';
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
  /** Changes when `text` must be shown again even if it is the same as last time. */
  readonly revision = input(0);
  readonly textChange = output<string>();
  readonly save = output<void>();
  readonly openLink = output<string>();
  /** The note's path, for finding the notes its links name. */
  readonly path = input.required<string>();

  private readonly notebook = inject(NotebookService);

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
          render: (markdown) => renderMarkdown(markdown, { note: untracked(this.path), notes: untracked(this.notebook.noteIndex) }),
          notes: () => untracked(this.notebook.noteIndex),
          notePath: () => untracked(this.path),
          onOpenWikilink: (target) => this.followWikilink(target),
          onPaste: (data) => pasteAsMarkdown(data.getData('text/html'), data.getData('text/plain')),
        });
        // Not while a dialog is open (the find box, say): it keeps the keys.
        if (!document.querySelector('dialog[open]')) this.editor.focus();
        parent.dataset['ready'] = mode;
      });
    });

    effect(() => {
      const text = this.text();
      this.revision();
      untracked(() => this.editor?.setText(text));
    });
  }

  /** Put the cursor at `pos` and scroll there. */
  goTo(pos: number): void {
    this.editor?.goTo(pos);
  }

  private followWikilink(inner: string): void {
    const { target, heading } = splitLink(inner);
    const path = this.notebook.noteIndex().resolve(target);
    if (path) void this.notebook.openLink({ path, heading });
    else if (target) void this.notebook.openLink({ create: newNotePath(target, untracked(this.path)) });
  }

  onClick(ev: MouseEvent): void {
    // A [[wikilink]] in a table or other block drawn whole (set after sanitizing, see wikilinks-render.ts).
    const wiki = (ev.target as HTMLElement).closest?.<HTMLAnchorElement>('.lp-rendered a.wikilink');
    if (wiki) {
      ev.preventDefault();
      const note = wiki.getAttribute('data-note');
      const created = wiki.getAttribute('data-new');
      if (note) void this.notebook.openLink({ path: note, heading: wiki.getAttribute('data-heading') ?? '' });
      else if (created) void this.notebook.openLink({ create: created });
      return;
    }
    if (copyCodeBlock(ev.target)) ev.preventDefault();
    const link = (ev.target as HTMLElement).closest?.<HTMLAnchorElement>('.lp-rendered a[href]');
    if (link) {
      ev.preventDefault();
      this.openLink.emit(link.getAttribute('href') ?? '');
    }
  }
}
