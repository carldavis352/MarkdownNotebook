import { describe, expect, it } from 'vitest';
import { bestTime, timeLimit } from '../../testing/timing';
import { BlockEdits } from './block-edits';
import { appendBlock, blockChange, blockCount, rebaseBlock, forEditing, lineBreakOf, parseNote, withLineBreaksOf, removeBlock, renumberMarkers, replaceBlock, serializeNote } from './blocks';

const contents = (text: string): string[] => parseNote(text).blocks.map((b) => b.content);

const BOARD = ['---', 'title: Bed board', '---', '# Bed board', '', '<!-- block 2 -->', '', '## North bed', '', '- [ ] Sow peas', '', '<!-- block 3 -->', '', '## South bed'].join('\n');

describe('reading blocks', () => {
  it('splits at markers, the first block unmarked and below the frontmatter', () => {
    const parsed = parseNote(BOARD);
    expect(parsed.frontmatter).toBe('---\ntitle: Bed board\n---\n');
    expect(parsed.blocks.map((b) => b.content)).toEqual(['# Bed board', '## North bed\n\n- [ ] Sow peas', '## South bed']);
    for (const b of parsed.blocks) expect(BOARD.slice(b.start, b.end)).toBe(b.content);
  });

  it('is one block, with no markers, for an ordinary note', () => {
    expect(contents('# Soup\n\nTomatoes.\n')).toEqual(['# Soup\n\nTomatoes.\n']);
    expect(contents('')).toEqual(['']);
    expect(blockCount('just text')).toBe(1);
  });

  it('knows a block by its place: hand-edited numbers do not matter', () => {
    const text = 'a\n\n<!-- block 2 -->\n\nb\n\n<!-- block 2 -->\n\nc\n\n<!-- block 9 -->\n\nd';
    expect(contents(text)).toEqual(['a', 'b', 'c', 'd']);
    expect(renumberMarkers(text)).toBe('a\n\n<!-- block 2 -->\n\nb\n\n<!-- block 3 -->\n\nc\n\n<!-- block 4 -->\n\nd');
  });

  it('leaves markers in fenced code, indented markers and prose about markers alone', () => {
    const text = ['Intro', '```md', '<!-- block 2 -->', '```', '~~~~', '<!-- block 2 -->', '~~~', 'still code', '~~~~', '    <!-- block 2 -->', 'A <!-- block 2 --> in a sentence'].join('\n');
    expect(blockCount(text)).toBe(1);
    // An unclosed fence runs to the end of the note, as Markdown draws it.
    expect(blockCount('```\n<!-- block 2 -->\n')).toBe(1);
    // A fence with an info string does not close one.
    expect(blockCount('```\n```js\n<!-- block 2 -->\n```\n')).toBe(1);
  });

  it('allows spaces after a marker, and keeps extra blank lines as the block’s own', () => {
    expect(contents('a\n\n<!-- block 2 -->  \t\n\nb')).toEqual(['a', 'b']);
    expect(contents('a\n\n\n<!-- block 2 -->\n\n\nb')).toEqual(['a\n', '\nb']);
    expect(contents('a\n<!-- block 2 -->\nb')).toEqual(['a', 'b']);
  });

  it('treats frontmatter that never closes as text', () => {
    expect(parseNote('---\ntitle: x\n\n<!-- block 2 -->\n\nb').frontmatter).toBeNull();
    expect(parseNote('---\n---').frontmatter).toBe('---\n---');
    expect(contents('---\n---')).toEqual(['']);
  });
});

describe('notes with Windows line endings', () => {
  const CRLF = BOARD.replace(/\n/g, '\r\n');

  it('are split the same way, with no \\r left at the ends of blocks', () => {
    expect(parseNote(CRLF).frontmatter).toBe('---\r\ntitle: Bed board\r\n---\r\n');
    expect(contents(CRLF)).toEqual(['# Bed board', '## North bed\r\n\r\n- [ ] Sow peas', '## South bed']);
    expect(blockCount('a\r\n\r\n<!-- block 2 -->  \r\n\r\nb')).toBe(2);
    expect(lineBreakOf(CRLF)).toBe('\r\n');
    expect(lineBreakOf(BOARD)).toBe('\n');
  });

  it('keep their line endings, byte for byte, through every change', () => {
    expect(replaceBlock(CRLF, 2, '## South')).toBe(CRLF.replace('## South bed', '## South'));
    expect(appendBlock(CRLF, 'New').text).toBe(`${CRLF}\r\n\r\n<!-- block 4 -->\r\n\r\nNew`);
    expect(removeBlock(CRLF, 1)).toBe(removeBlock(BOARD, 1).replace(/\n/g, '\r\n'));
    expect(removeBlock(CRLF, 0)).toBe(removeBlock(BOARD, 0).replace(/\n/g, '\r\n'));
    // A card edits with \n; what it writes back has the note's \r\n.
    const card = forEditing(parseNote(CRLF).blocks[1]!.content);
    expect(card).toBe('## North bed\n\n- [ ] Sow peas');
    expect(replaceBlock(CRLF, 1, withLineBreaksOf(CRLF, card.replace('[ ]', '[x]')))).toBe(CRLF.replace('[ ]', '[x]'));
    expect(withLineBreaksOf(BOARD, 'a\nb')).toBe('a\nb');
    const odd = 'a\r\n\r\n<!-- block 7 -->\r\n\r\nb\r\n';
    expect(renumberMarkers(odd)).toBe(odd.replace('7', '2'));
  });
});

describe('changing blocks', () => {
  it('replaces one block and leaves every other byte alone', () => {
    const next = replaceBlock(BOARD, 1, '## North bed\n\n- [x] Sow peas');
    expect(next).toBe(BOARD.replace('- [ ] Sow peas', '- [x] Sow peas'));
    expect(replaceBlock(BOARD, 0, '# Board')).toBe(BOARD.replace('# Bed board\n', '# Board\n'));
    expect(() => replaceBlock(BOARD, 3, 'x')).toThrow(RangeError);
  });

  it('adds a block at the end with the next number, or fills an empty note', () => {
    expect(appendBlock(BOARD, 'New')).toEqual({ text: `${BOARD}\n\n<!-- block 4 -->\n\nNew`, index: 3 });
    expect(appendBlock('', 'First')).toEqual({ text: 'First', index: 0 });
    expect(appendBlock('---\na: 1\n---\n', 'First')).toEqual({ text: '---\na: 1\n---\nFirst', index: 0 });
    const empty = appendBlock('Text').text;
    expect(empty).toBe('Text\n\n<!-- block 2 -->\n\n');
    expect(contents(empty)).toEqual(['Text', '']);
  });

  it('removes a block with its marker and renumbers the rest', () => {
    expect(removeBlock(BOARD, 1)).toBe(['---', 'title: Bed board', '---', '# Bed board', '', '<!-- block 2 -->', '', '## South bed'].join('\n'));
    expect(removeBlock(BOARD, 2)).toBe(BOARD.slice(0, BOARD.indexOf('\n\n<!-- block 3 -->')));
    // The first block takes the next one's marker with it, so that one becomes the first.
    expect(removeBlock(BOARD, 0)).toBe(['---', 'title: Bed board', '---', '## North bed', '', '- [ ] Sow peas', '', '<!-- block 2 -->', '', '## South bed'].join('\n'));
    // The last block left: the frontmatter stays.
    expect(removeBlock('---\na: 1\n---\nOnly', 0)).toBe('---\na: 1\n---\n');
  });

  it('writes notes the way it reads them', () => {
    const text = serializeNote('---\na: 1\n---\n', ['One', 'Two', '', 'Four']);
    expect(text).toBe('---\na: 1\n---\nOne\n\n<!-- block 2 -->\n\nTwo\n\n<!-- block 3 -->\n\n\n\n<!-- block 4 -->\n\nFour');
    expect(contents(text)).toEqual(['One', 'Two', '', 'Four']);
    expect(serializeNote(null, ['Only'])).toBe('Only');
    // Replacing each block with itself gives back the same bytes, whatever the padding.
    const odd = '---\nx: 1\n---\n\n\nA\n\n\n<!-- block 7 -->\n\nB\n<!-- block 2 -->\nC\n';
    let same = odd;
    parseNote(odd).blocks.forEach((b) => (same = replaceBlock(same, b.index, b.content)));
    expect(same).toBe(odd);
  });
});

describe('timing', () => {
  it('reads and changes 100 KB+ notes built to be slow in linear time', () => {
    const inputs = [
      '<!-- block 2 -->\n'.repeat(20_000),
      '<!-- block '.repeat(20_000),
      '```\n'.repeat(40_000),
      `---\n${'a: b\n'.repeat(40_000)}`,
      `${'`'.repeat(150_000)}\n<!-- block 2 -->`,
      `<!-- block ${'9'.repeat(150_000)} -->${' '.repeat(50_000)}x`,
      '\n'.repeat(200_000),
      '---\n'.repeat(30_000),
    ];
    for (const text of inputs) {
      expect(bestTime(() => removeBlock(renumberMarkers(appendBlock(text, 'x').text), 0))).toBeLessThan(timeLimit());
    }
  });
});

describe('one block edited', () => {
  const NOTE = '---\ntitle: Beds\n---\nNorth\n\n<!-- block 2 -->\n\nSouth\n';

  it('tells which block changed, and nothing when more did', () => {
    expect(blockChange(NOTE, NOTE.replace('South', 'South bed'))).toEqual({ index: 1, base: 'South\n', content: 'South bed\n' });
    expect(blockChange(NOTE, NOTE)).toBeNull();
    expect(blockChange(NOTE, NOTE.replace('North', 'N').replace('South', 'S'))).toBeNull();
    expect(blockChange(NOTE, NOTE.replace('title: Beds', 'title: B'))).toBeNull();
    expect(blockChange(NOTE, `${NOTE}\n\n<!-- block 3 -->\n\nmore`)).toBeNull();
    expect(blockChange(NOTE, NOTE.replace('<!-- block 2 -->', '<!-- block 7 -->'))).toBeNull();
  });

  it('puts it into a newer text that changed elsewhere, but not over the same block', () => {
    const mine = NOTE.replace('South', 'South bed');
    expect(rebaseBlock(NOTE, mine, NOTE.replace('North', 'North (theirs)').replace('Beds', 'All beds'))).toBe('---\ntitle: All beds\n---\nNorth (theirs)\n\n<!-- block 2 -->\n\nSouth bed\n');
    expect(rebaseBlock(NOTE, mine, NOTE.replace('South', 'South (theirs)'))).toBeNull();
    expect(rebaseBlock(NOTE, mine, 'North only')).toBeNull();
    expect(rebaseBlock(NOTE, NOTE, 'anything')).toBe('anything');
  });

  it('compares 100 KB+ notes built to be slow in linear time', () => {
    for (const text of ['<!-- block 2 -->\n'.repeat(20_000), '```\n'.repeat(40_000), '\n'.repeat(200_000), `${'a\n\n<!-- block 2 -->\n\n'.repeat(8_000)}`]) {
      const mine = `${text}x`;
      expect(bestTime(() => rebaseBlock(text, mine, `y${text}`))).toBeLessThan(timeLimit());
    }
  });
});

describe('filling an empty block next to a marker', () => {
  it('adds the line breaks it needs instead of running into the marker', () => {
    const tight = 'One\n\n<!-- block 2 -->\n<!-- block 3 -->\n\nThree';
    const filled = replaceBlock(tight, 1, 'X');
    expect(filled).toBe('One\n\n<!-- block 2 -->\nX\n\n<!-- block 3 -->\n\nThree');
    expect(contents(filled)).toEqual(['One', 'X', 'Three']);
    expect(replaceBlock('One\r\n\r\n<!-- block 2 -->', 1, 'Two')).toBe('One\r\n\r\n<!-- block 2 -->\r\n\r\nTwo');
    expect(replaceBlock('---\ntitle: T\n---', 0, 'Body')).toBe('---\ntitle: T\n---\nBody');
    expect(replaceBlock(tight, 1, '')).toBe(tight);
  });

  it('keeps doing so keystroke by keystroke, and takes it back when the block is emptied', () => {
    const tight = 'One\n\n<!-- block 2 -->\n<!-- block 3 -->\n\nThree';
    const edits = new BlockEdits();
    edits.start(tight, 1);
    const x = edits.apply(tight, 1, 'X')!;
    const xy = edits.apply(x, 1, 'XY')!;
    expect(contents(xy)).toEqual(['One', 'XY', 'Three']);
    expect(edits.apply(xy, 1, '')).toBe(tight);
  });

  it('is one block changed, for a block save', () => {
    const tight = 'One\n\n<!-- block 2 -->\n<!-- block 3 -->\n\nThree';
    expect(blockChange(tight, replaceBlock(tight, 1, 'X'))).toEqual({ index: 1, base: '', content: 'X' });
  });
});
