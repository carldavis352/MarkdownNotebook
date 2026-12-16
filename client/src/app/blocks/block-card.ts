import { afterNextRender, Component, DestroyRef, effect, ElementRef, inject, Injector, input, output, signal, untracked, viewChild } from '@angular/core';
import { AttachService } from '../files/attach.service';
import { ACCEPTED } from '../files/files';
import { typedLink, type Suggestion } from '../links/wikilinks';
import { renderMarkdown } from '../markdown/markdown';
import { pasteAsMarkdown } from '../markdown/paste-markdown';
import { toggleTask } from '../markdown/tasks';
import { NotebookService } from '../notebook.service';
import { clampPictureWidth } from '../markdown/picture-size';
import { addPictureGrips, resizePicture } from './picture-resize';

/** Things in a block a double-click is meant for, which must not open the editor. */
const NOT_FOR_EDITING = 'a, input[data-task], [data-code-copy], audio, video, button, [data-grip]';

/**
 * One block of a note, as a card: the block drawn as it reads, and a plain text editor for it after
 * a double-click or ✎ Edit. With Auto-save on, typing is saved a moment after it stops and Done (or
 * Esc, or Ctrl+Enter) closes the editor; off, Save (Ctrl+Enter) saves and Cancel (Esc) puts the
 * block back as it was.
 *
 * A picture in the drawn block has a grip at its bottom-right corner: dragging it sizes the picture,
 * and the new width is written into the block's Markdown (see picture-resize.ts) and saved at once,
 * through the note's usual save.
 *
 * The card knows only its own text. The list of blocks (blocks-view.ts) puts the text back into the
 * note and saves the note.
 */
@Component({
  selector: 'app-block-card',
  templateUrl: './block-card.html',
  styleUrl: './block-card.css',
})
export class BlockCardComponent {
  private readonly notebook = inject(NotebookService);
  private readonly attacher = inject(AttachService);
  private readonly injector = inject(Injector);

  /** The block's text, as the note has it now. */
  readonly content = input.required<string>();
  /** The note it is part of, for links and attachments. */
  readonly path = input.required<string>();
  /** On the freeform board: a box of its own, its text scrolling inside. */
  readonly boxed = input(false);
  readonly fontSize = input(16);
  /** Changes when the note's text was replaced from outside (a reload): an open editor closes. */
  readonly revision = input(0);
  /** Auto-save on: typing is saved as it goes and Done closes the editor. Off: Save or Cancel. */
  readonly autoSave = input(true);

  /** The edited text, as it is typed. */
  readonly edited = output<string>();
  /** Save now: the editor closed or lost focus, or a box was ticked. */
  readonly commit = output<void>();
  readonly started = output<void>();
  readonly remove = output<void>();
  /** On the board: A− (-1) or A+ (1) for the whole block's text, which the layout keeps. */
  readonly font = output<-1 | 1>();
  /** A click in the drawn block that is not for the card itself (a link, a code block's Copy). */
  readonly follow = output<MouseEvent>();

  readonly accepted = ACCEPTED;
  readonly editing = signal(false);
  readonly dragOver = signal(false);
  readonly uploading = signal(false);
  readonly completions = signal<Suggestion[]>([]);
  readonly active = signal(0);

  private readonly textarea = viewChild<ElementRef<HTMLTextAreaElement>>('ta');
  private readonly rendered = viewChild<ElementRef<HTMLElement>>('rendered');
  /** The text being edited, and the text it started from (to tell typing here from a change elsewhere). */
  private draft = '';
  private base = '';
  private completionFrom = 0;

  constructor() {
    // Drawn with the same sanitizing renderer as the preview, then put in place.
    effect(() => {
      const el = this.rendered()?.nativeElement;
      if (!el) return;
      el.innerHTML = renderMarkdown(this.content(), { note: this.path(), files: this.notebook.fileIndex(), notes: this.notebook.noteIndex() });
      addPictureGrips(el);
    });
    // The block changed while its editor is open: from this card's typing (nothing to do), or from
    // elsewhere while nothing was typed here (show it).
    effect(() => {
      const content = this.content();
      untracked(() => {
        if (!this.editing() || content === this.draft) return;
        if (this.draft === this.base) {
          this.draft = this.base = content;
          const ta = this.textarea()?.nativeElement;
          if (ta) ta.value = content;
          this.fit();
        }
      });
    });
    let revision = -1;
    effect(() => {
      const r = this.revision();
      if (revision >= 0 && r !== revision) untracked(() => this.close());
      revision = r;
    });
    inject(DestroyRef).onDestroy(() => {
      // With Auto-save off the typing stays in the note, unsaved, for Save or the note's prompt.
      if (this.editing() && this.autoSave()) this.commit.emit();
    });
  }

  startEdit(): void {
    if (this.editing()) return;
    this.draft = this.base = this.content();
    this.editing.set(true);
    this.started.emit();
    afterNextRender(
      () => {
        const ta = this.textarea()?.nativeElement;
        if (!ta) return;
        ta.value = this.draft;
        this.fit();
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      },
      { injector: this.injector },
    );
  }

  /** Done, or Save with Auto-save off: close the editor and save the note. */
  done(): void {
    if (!this.editing()) return;
    this.close();
    this.commit.emit();
  }

  /** Cancel (Auto-save off): the block goes back to what it was when the editor opened. */
  cancel(): void {
    if (!this.editing()) return;
    this.close();
    if (this.draft !== this.base) {
      this.draft = this.base;
      this.edited.emit(this.base);
    }
  }

  private close(): void {
    this.completions.set([]);
    this.editing.set(false);
  }

  onInput(): void {
    const ta = this.textarea()?.nativeElement;
    if (!ta) return;
    this.draft = ta.value;
    this.fit();
    this.syncCompletions();
    this.edited.emit(this.draft);
  }

  onBlur(): void {
    this.completions.set([]);
    if (this.autoSave()) this.commit.emit();
  }

  /** The editor is as tall as its text, so the page scrolls rather than the card (not on the board). */
  private fit(): void {
    const ta = this.textarea()?.nativeElement;
    if (!ta) return;
    if (this.boxed()) {
      ta.style.height = '';
      return;
    }
    ta.style.height = 'auto';
    ta.style.height = `${ta.scrollHeight}px`;
  }

  onKeydown(ev: KeyboardEvent): void {
    const items = this.completions();
    if (items.length) {
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        this.active.set((this.active() + (ev.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length);
        return;
      }
      if (ev.key === 'Enter' || ev.key === 'Tab') {
        ev.preventDefault();
        this.accept(this.active());
        return;
      }
      if (ev.key === 'Escape') {
        // Closes the list and nothing else.
        ev.preventDefault();
        this.completions.set([]);
        return;
      }
    }
    if (ev.key === 'Escape') {
      ev.preventDefault();
      if (this.autoSave()) this.done();
      else this.cancel();
    } else if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      this.done();
    }
  }

  // ---- [[ completion ----------------------------------------------------------------------------

  syncCompletions(): void {
    const ta = this.textarea()?.nativeElement;
    if (!ta || ta.selectionStart !== ta.selectionEnd) return this.completions.set([]);
    const before = ta.value.slice(ta.value.lastIndexOf('\n', ta.selectionStart - 1) + 1, ta.selectionStart);
    const typed = typedLink(before);
    if (!typed) return this.completions.set([]);
    this.completionFrom = ta.selectionStart - typed.query.length;
    const items = this.notebook.noteIndex().suggest(typed.query, 8);
    this.completions.set(items);
    if (this.active() >= items.length) this.active.set(0);
  }

  accept(i: number): void {
    const item = this.completions()[i];
    const ta = this.textarea()?.nativeElement;
    if (!item || !ta) return;
    const closed = ta.value.slice(ta.selectionEnd).startsWith(']]');
    const caret = this.completionFrom + item.insert.length + 2;
    this.completions.set([]);
    this.replaceRange(this.completionFrom, ta.selectionEnd, closed ? item.insert : `${item.insert}]]`, caret, caret);
  }

  // ---- formatting ---------------------------------------------------------------------------------

  wrap(before: string, after: string): void {
    const ta = this.textarea()?.nativeElement;
    if (!ta) return;
    const { selectionStart: s, selectionEnd: e, value } = ta;
    this.replaceRange(s, e, before + value.slice(s, e) + after, s + before.length, e + before.length);
  }

  /** Size the selected text: relative, so sizing twice compounds. */
  sizeText(size: '1.3em' | '0.8em'): void {
    this.wrap(`<span data-fs="${size}">`, '</span>');
  }

  /** Start each selected line (or the line with the cursor) with `mark`. */
  prefix(mark: string): void {
    const ta = this.textarea()?.nativeElement;
    if (!ta) return;
    const { selectionStart: s, selectionEnd: e, value } = ta;
    const lineStart = value.lastIndexOf('\n', s - 1) + 1;
    const lines = value
      .slice(lineStart, e)
      .split('\n')
      .map((line) => mark + line)
      .join('\n');
    this.replaceRange(lineStart, e, lines);
  }

  /**
   * Put `text` in place of [start, end), through the browser's own editing where it can, so Ctrl+Z
   * in the editor takes it back like typing.
   */
  private replaceRange(start: number, end: number, text: string, selStart?: number, selEnd?: number): void {
    const ta = this.textarea()?.nativeElement;
    if (!ta) return;
    ta.focus();
    ta.setSelectionRange(start, end);
    let done = false;
    try {
      done = document.execCommand('insertText', false, text);
    } catch {
      done = false;
    }
    if (!done) {
      ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
      this.onInput();
    }
    const a = selStart ?? start + text.length;
    ta.setSelectionRange(a, selEnd ?? a);
  }

  onPaste(ev: ClipboardEvent): void {
    const data = ev.clipboardData;
    if (!data) return;
    const files = Array.from(data.files ?? []);
    if (files.length) {
      ev.preventDefault();
      void this.attach(files);
      return;
    }
    const md = pasteAsMarkdown(data.getData('text/html'), data.getData('text/plain'));
    if (md === null) return;
    ev.preventDefault();
    const ta = this.textarea()?.nativeElement;
    if (ta) this.replaceRange(ta.selectionStart, ta.selectionEnd, md);
  }

  // ---- the drawn block ---------------------------------------------------------------------------

  onRenderedClick(ev: MouseEvent): void {
    const target = ev.target as HTMLElement;
    if (ev.type === 'click' && target instanceof HTMLInputElement && target.dataset['task'] !== undefined) {
      // The box shows what the file says: the click changes the text, and the box follows.
      ev.preventDefault();
      const next = toggleTask(this.content(), Number(target.dataset['task']));
      if (next !== this.content()) {
        this.edited.emit(next);
        this.commit.emit();
      }
      return;
    }
    this.follow.emit(ev);
  }

  onRenderedDblClick(ev: MouseEvent): void {
    if ((ev.target as HTMLElement).closest(NOT_FOR_EDITING)) return;
    this.startEdit();
  }

  // ---- sizing a picture by its corner grip ------------------------------------------------------

  private sizing: { img: HTMLImageElement; startX: number; startW: number; maxW: number; moved: boolean } | null = null;

  gripDown(ev: PointerEvent): void {
    const grip = ev.target as HTMLElement;
    if (ev.button !== 0 || !grip.hasAttribute?.('data-grip')) return;
    const img = grip.parentElement?.querySelector('img');
    if (!img) return;
    ev.preventDefault();
    // Not a drag of the card on the board, and not the start of a text selection.
    ev.stopPropagation();
    const container = ev.currentTarget as HTMLElement;
    this.sizing = { img, startX: ev.clientX, startW: img.getBoundingClientRect().width, maxW: Math.max(24, container.clientWidth - 16), moved: false };
    try {
      grip.setPointerCapture(ev.pointerId);
    } catch {
      // No pointer capture here (a test's pretend browser): the moves still reach the card.
    }
  }

  gripMove(ev: PointerEvent): void {
    const s = this.sizing;
    if (!s) return;
    ev.preventDefault();
    const w = clampPictureWidth(Math.min(s.maxW, s.startW + (ev.clientX - s.startX)));
    if (!w) return;
    // Shown as it goes (a style set through the DOM, never from the note); written when let go.
    s.img.style.width = `${w}px`;
    s.moved = true;
  }

  gripUp(ev: PointerEvent): void {
    const s = this.sizing;
    this.sizing = null;
    if (!s) return;
    try {
      (ev.target as HTMLElement).releasePointerCapture?.(ev.pointerId);
    } catch {
      // Already let go.
    }
    if (!s.moved) return; // a click on the grip, not a drag
    const width = clampPictureWidth(Number.parseFloat(s.img.style.width) || s.img.getBoundingClientRect().width);
    const path = s.img.getAttribute('data-file') ?? '';
    const root = this.rendered()?.nativeElement;
    const same = root ? Array.from(root.querySelectorAll<HTMLImageElement>('img[data-file]')).filter((i) => i.getAttribute('data-file') === path) : [];
    const next = resizePicture(this.content(), this.path(), this.notebook.fileIndex(), path, Math.max(0, same.indexOf(s.img)), same.length, width);
    if (next === null) {
      s.img.style.width = '';
      return;
    }
    // Saved at once, as a ticked box or a dropped file is, and as the original saves it: a drag is
    // a finished change, not typing (and Blocks view has no Save button outside the editor).
    this.edited.emit(next);
    this.commit.emit();
  }

  gripCancel(): void {
    if (this.sizing) this.sizing.img.style.width = '';
    this.sizing = null;
  }

  // ---- attachments --------------------------------------------------------------------------------

  chosen(picker: HTMLInputElement): void {
    const files = Array.from(picker.files ?? []);
    picker.value = '';
    void this.attach(files);
  }

  onDragOver(ev: DragEvent): void {
    if (!ev.dataTransfer?.types.includes('Files')) return;
    ev.preventDefault();
    ev.stopPropagation();
    this.dragOver.set(true);
  }

  onDragLeave(ev: DragEvent): void {
    const card = ev.currentTarget as HTMLElement;
    if (ev.relatedTarget instanceof Node && card.contains(ev.relatedTarget)) return;
    this.dragOver.set(false);
  }

  onDrop(ev: DragEvent): void {
    this.dragOver.set(false);
    const files = Array.from(ev.dataTransfer?.files ?? []);
    if (!files.length) return;
    ev.preventDefault();
    ev.stopPropagation();
    void this.attach(files);
  }

  /** Upload, then put the Markdown for the files at the cursor, or at the end of the block. */
  private async attach(files: File[]): Promise<void> {
    if (!files.length) return;
    this.uploading.set(true);
    let markdown = '';
    try {
      markdown = await this.attacher.attach(files, this.path());
    } finally {
      this.uploading.set(false);
    }
    if (!markdown) return;
    const ta = this.textarea()?.nativeElement;
    if (this.editing() && ta) {
      this.replaceRange(ta.selectionStart, ta.selectionEnd, markdown);
      return;
    }
    const current = this.content();
    this.edited.emit(current ? `${current.trimEnd()}\n\n${markdown}` : markdown);
    this.commit.emit();
  }
}
