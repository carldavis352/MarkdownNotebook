import { parseNote, replaceBlock } from './blocks';

/**
 * Puts a block's edited text back into the note, keystroke by keystroke.
 *
 * Editing starts from the note as it is (`start`). While the note is still what the last edit made
 * it, each new text goes between the same two parts of the file, even after it has gained a marker
 * of its own and so reads as two blocks: typing on after a marker must not copy the new block again.
 * If the note changed some other way in between, the text replaces the block at that place.
 */
export class BlockEdits {
  private span: { index: number; before: string; content: string; after: string } | null = null;

  start(text: string, index: number): void {
    const block = parseNote(text).blocks[index];
    this.span = block ? { index, before: text.slice(0, block.start), content: block.content, after: text.slice(block.end) } : null;
  }

  forget(): void {
    this.span = null;
  }

  /** The note with block `index` reading `content`, or null when the note has no such block. */
  apply(text: string, index: number, content: string): string | null {
    const span = this.span;
    if (span && span.index === index && text.length === span.before.length + span.content.length + span.after.length && text === span.before + span.content + span.after) {
      span.content = content;
      return span.before + content + span.after;
    }
    if (index >= parseNote(text).blocks.length) return null;
    this.start(text, index);
    this.span!.content = content;
    return replaceBlock(text, index, content);
  }
}
