import { describe, expect, it } from 'vitest';
import { BlockEdits } from './block-edits';
import { parseNote } from './blocks';

const NOTE = '# Board\n\n<!-- block 2 -->\n\nNorth\n\n<!-- block 3 -->\n\nSouth\n';

describe('editing one block', () => {
  it('puts each keystroke back in place, leaving the rest of the file alone', () => {
    const edits = new BlockEdits();
    let text = NOTE;
    edits.start(text, 1);
    for (const content of ['North ', 'North b', 'North bed']) text = edits.apply(text, 1, content)!;
    expect(text).toBe(NOTE.replace('North', 'North bed'));
  });

  it('keeps typing in one place after a marker is typed, rather than copying the new block', () => {
    const edits = new BlockEdits();
    let text = NOTE;
    edits.start(text, 1);
    for (const content of ['North\n\n<!-- block 9 -->\n\nS', 'North\n\n<!-- block 9 -->\n\nSp', 'North\n\n<!-- block 9 -->\n\nSplit']) {
      text = edits.apply(text, 1, content)!;
    }
    expect(text).toBe(NOTE.replace('North', 'North\n\n<!-- block 9 -->\n\nSplit'));
    expect(parseNote(text).blocks.map((b) => b.content)).toEqual(['# Board', 'North', 'Split', 'South\n']);
  });

  it('replaces the block at its place when the note changed elsewhere meanwhile', () => {
    const edits = new BlockEdits();
    edits.start(NOTE, 1);
    edits.apply(NOTE, 1, 'North bed');
    const elsewhere = NOTE.replace('South', 'South bed');
    expect(edits.apply(elsewhere, 1, 'North beds')).toBe(elsewhere.replace('North', 'North beds'));
    expect(edits.apply(elsewhere, 7, 'x')).toBeNull();
  });
});
