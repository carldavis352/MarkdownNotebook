import { Component, computed, effect, input, output } from '@angular/core';
import { BlockCardComponent } from './block-card';
import { BlockEdits } from './block-edits';
import { appendBlock, parseNote, removeBlock } from './blocks';

/**
 * The Blocks view: a note as a column of cards, one per block (see blocks.ts), in the order the file
 * has them. Each card is edited on its own; its text is put back into the note in place, so the
 * rest of the file keeps every byte, and the note is saved the usual way (`textChange`, `commit`).
 */
@Component({
  selector: 'app-blocks-view',
  imports: [BlockCardComponent],
  template: `
    <div class="column" data-testid="blocks">
      @for (block of blocks(); track $index) {
        <app-block-card
          [content]="block.content"
          [path]="path()"
          [revision]="revision()"
          (started)="started(block.index)"
          (edited)="edited(block.index, $event)"
          (commit)="commit.emit()"
          (remove)="remove(block.index)"
          (follow)="follow.emit($event)"
        />
      }
    </div>
  `,
  styles: `
    :host { display: block; min-height: 100%; background: var(--bg); }
    .column { display: flex; flex-direction: column; gap: 16px; padding: 16px; }
    app-block-card { width: 100%; max-width: 820px; }
  `,
})
export class BlocksViewComponent {
  readonly text = input.required<string>();
  readonly path = input.required<string>();
  /** Changes when the note's text was replaced from outside: open editors close. */
  readonly revision = input(0);
  readonly textChange = output<string>();
  /** Save now. */
  readonly commit = output<void>();
  readonly follow = output<MouseEvent>();

  readonly blocks = computed(() => parseNote(this.text()).blocks);
  private readonly edits = new BlockEdits();
  /**
   * The note's text as this view last saw or made it. The `text` input only catches up at the next
   * change detection, and fast typing can come first.
   */
  private latest = '';

  constructor() {
    effect(() => (this.latest = this.text()));
  }

  private emit(text: string): void {
    if (text === this.latest) return;
    this.latest = text;
    this.textChange.emit(text);
  }

  started(index: number): void {
    this.edits.start(this.latest, index);
  }

  edited(index: number, content: string): void {
    const next = this.edits.apply(this.latest, index, content);
    if (next !== null) this.emit(next);
  }

  /** ＋ Add block: an empty block at the end. Returns its place. */
  add(): number {
    const { text, index } = appendBlock(this.latest);
    this.edits.forget();
    this.emit(text);
    this.commit.emit();
    return index;
  }

  remove(index: number): void {
    this.edits.forget();
    if (index >= parseNote(this.latest).blocks.length) return;
    this.emit(removeBlock(this.latest, index));
    this.commit.emit();
  }
}
