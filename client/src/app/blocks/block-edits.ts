import { parseNote, replaceBlock, spliceBlock } from './blocks';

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
  /** The note as the last edit made it. */
  private made = '';

  start(text: string, index: number): void {
    const block = parseNote(text).blocks[index];
    this.span = block ? { index, before: text.slice(0, block.start), content: block.content, after: text.slice(block.end) } : null;
    this.made = text;
  }

  forget(): void {
    this.span = null;
  }

  /** The note with block `index` reading `content`, or null when the note has no such block. */
  apply(text: string, index: number, content: string): string | null {
    const span = this.span;
    if (span && span.index === index && text === this.made) {
      span.content = content;
      // Put between the same two parts each time, with the line breaks an empty block next to a marker needs.
      const at = span.before.length;
      this.made = spliceBlock(span.before + span.after, { start: at, end: at }, content);
      return this.made;
    }
    if (index >= parseNote(text).blocks.length) return null;
    this.start(text, index);
    this.span!.content = content;
    this.made = replaceBlock(text, index, content);
    return this.made;
  }
}
