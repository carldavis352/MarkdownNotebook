/**
 * Blocks: a note split into cards, with the split written into the note as plain Markdown
 * comments, so the file stays an ordinary Markdown file that any editor (and Obsidian) shows as it
 * is. See docs/note-format.md.
 *
 * - Block 1 has no marker: it is everything from the top of the note (below any frontmatter) up to
 *   the first marker. A note with one block therefore has no markers at all.
 * - Every later block starts with a marker line, `<!-- block 2 -->`, `<!-- block 3 -->` and so on,
 *   followed by a blank line; one blank line also comes before each marker.
 * - A block is known by its place in the note, not by the number in its marker. A hand-edited note
 *   whose markers read 2, 2, 9 is four blocks, and its markers are numbered 2, 3, 4 again the next
 *   time the app adds or removes a block.
 * - A marker must start at the beginning of its line. One inside a fenced code block (``` or ~~~)
 *   is part of the code, not a split, so a note can show the format itself.
 * - Lines may end in `\n` or `\r\n` (Windows): markers are found either way, and the app writes
 *   a note's own kind of line break.
 *
 * Plain string functions, no regular expressions that can backtrack: each line is looked at once,
 * so a note of any size parses in linear time.
 */

/** A marker line, at the very start of the line; spaces or tabs after it are allowed. */
export const MARKER = /^<!-- block (\d+) -->[ \t]*$/;

export interface Block {
  /** Place in the note, from 0. This is the block's identity. */
  index: number;
  /** The block's text, without the blank lines around its marker. */
  content: string;
  /** Where `content` starts and ends in the note's text (UTF-16 offsets, end exclusive). */
  start: number;
  end: number;
}

export interface ParsedNote {
  /** The frontmatter exactly as written, both `---` lines and the line break after them, or null. */
  frontmatter: string | null;
  /** At least one block: an empty note is one empty block. */
  blocks: Block[];
}

interface Line {
  /** The line without its line break (`\n` or `\r\n`). */
  text: string;
  start: number;
  /** It ended in `\r\n` (Windows line endings). */
  cr: boolean;
}

function lines(text: string, offset = 0): Line[] {
  const out: Line[] = [];
  let at = 0;
  for (;;) {
    const nl = text.indexOf('\n', at);
    if (nl < 0) {
      out.push({ text: text.slice(at), start: offset + at, cr: false });
      return out;
    }
    const cr = nl > at && text.charCodeAt(nl - 1) === 13;
    out.push({ text: text.slice(at, cr ? nl - 1 : nl), start: offset + at, cr });
    at = nl + 1;
  }
}

/** The line break a note uses: `\r\n` when it has any (as Windows editors write), else `\n`. */
export const lineBreakOf = (text: string): string => (text.includes('\r\n') ? '\r\n' : '\n');

/** A block's text as a card edits it, with `\n` line breaks (a text box has no others). */
export const forEditing = (content: string): string => content.replace(/\r\n/g, '\n');

/** Edited text, with the line breaks of the note `text` it goes back into. */
export const withLineBreaksOf = (text: string, content: string): string => (lineBreakOf(text) === '\r\n' ? content.replace(/\r?\n/g, '\r\n') : content);

/** A fence line: up to three spaces, then three or more ` or ~. Its character, length and the rest. */
function fence(line: string): { char: string; length: number; rest: string } | null {
  let i = 0;
  while (i < 3 && line[i] === ' ') i++;
  const char = line[i];
  if (char !== '`' && char !== '~') return null;
  let j = i;
  while (line[j] === char) j++;
  if (j - i < 3) return null;
  return { char, length: j - i, rest: line.slice(j) };
}

/** `---` and nothing but spaces or tabs after it. */
function isFrontmatterFence(line: string): boolean {
  if (!line.startsWith('---')) return false;
  for (let i = 3; i < line.length; i++) if (line[i] !== ' ' && line[i] !== '\t') return false;
  return true;
}

export const isMarker = (line: string): boolean => line.startsWith('<!-- block ') && MARKER.test(line);

/** Which lines are markers, leaving out any inside fenced code. An unclosed fence runs to the end. */
function markerLines(all: Line[]): number[] {
  const out: number[] = [];
  let open: { char: string; length: number } | null = null;
  for (let i = 0; i < all.length; i++) {
    const line = all[i]!.text;
    const f = fence(line);
    if (f) {
      if (!open) open = { char: f.char, length: f.length };
      else if (f.char === open.char && f.length >= open.length && f.rest.trim() === '') open = null;
      continue;
    }
    if (!open && isMarker(line)) out.push(i);
  }
  return out;
}

/** How long the frontmatter is, with the line break after its closing `---`; 0 when there is none. */
function frontmatterLength(all: Line[], text: string): number {
  if (!all.length || !isFrontmatterFence(all[0]!.text)) return 0;
  for (let i = 1; i < all.length; i++) {
    if (isFrontmatterFence(all[i]!.text)) return all[i + 1]?.start ?? text.length;
  }
  return 0; // never closed: all of it is the note's text
}

/**
 * The note's frontmatter and blocks. Exactly one blank line after a marker and one before the next
 * are part of the format; any more are the block's own text and are kept as they are.
 */
export function parseNote(text: string): ParsedNote {
  const all = lines(text);
  const fmLength = frontmatterLength(all, text);
  const body = fmLength ? lines(text.slice(fmLength), fmLength) : all;
  const markers = markerLines(body);
  const ranges: [number, number][] = [];
  let from = 0;
  for (const m of markers) {
    ranges.push([from, m]);
    from = m + 1;
  }
  ranges.push([from, body.length]);
  const blocks = ranges.map(([first, last], index): Block => {
    if (index > 0 && first < last && body[first]!.text === '') first++;
    if (index < ranges.length - 1 && last > first && body[last - 1]!.text === '') last--;
    const start = first < body.length ? body[first]!.start : text.length;
    const end = last > first ? body[last - 1]!.start + body[last - 1]!.text.length : start;
    return { index, content: text.slice(start, end), start, end };
  });
  return { frontmatter: fmLength ? text.slice(0, fmLength) : null, blocks };
}

export const blockCount = (text: string): number => parseNote(text).blocks.length;

/** A whole note from frontmatter and block texts, with markers numbered from 2. */
export function serializeNote(frontmatter: string | null, contents: readonly string[]): string {
  let out = (frontmatter ?? '') + (contents[0] ?? '');
  for (let i = 1; i < contents.length; i++) out += `\n\n<!-- block ${i + 1} -->\n\n${contents[i]}`;
  return out;
}

/** Number the markers 2, 3, 4… in order, changing nothing else. */
export function renumberMarkers(text: string): string {
  const all = lines(text);
  const markers = new Set(markerLines(all));
  if (!markers.size) return text;
  let n = 1;
  return all.map((line, i) => (markers.has(i) ? `<!-- block ${++n} -->` : line.text) + (line.cr ? '\r' : '')).join('\n');
}

function blockAt(text: string, index: number): { blocks: Block[]; block: Block } {
  const { blocks } = parseNote(text);
  const block = blocks[index];
  if (!block) throw new RangeError(`There is no block ${index + 1}; the note has ${blocks.length}.`);
  return { blocks, block };
}

/**
 * `text` with `content` in place of the block at [start, end). An empty block can sit right against
 * a marker (a hand-edited note with too few blank lines, or a note ending in a marker); text put
 * there gets the line breaks it needs, so it never runs into the marker and stays one block.
 */
export function spliceBlock(text: string, block: { start: number; end: number }, content: string): string {
  const at = block.start;
  if (block.end !== at || content === '') return text.slice(0, at) + content + text.slice(block.end);
  const nl = lineBreakOf(text);
  let before = '';
  if (at > 0 && text[at - 1] !== '\n') {
    // The end of a line with no break after it: a marker (then a blank line, as the format has) or the frontmatter.
    const line = text.slice(text.lastIndexOf('\n', at - 1) + 1, at);
    before = isMarker(line) ? nl + nl : nl;
  }
  // The start of a line that is not blank: the next block's marker.
  const after = at < text.length && text[at] !== '\n' && text[at] !== '\r' ? nl + nl : '';
  return text.slice(0, at) + before + content + after + text.slice(at);
}

/** Put new text in one block. Every other character of the note stays exactly as it was. */
export function replaceBlock(text: string, index: number, content: string): string {
  const { block } = blockAt(text, index);
  return spliceBlock(text, block, content);
}

/**
 * Add a block at the end. A note whose only block is empty gets that block filled instead, so no
 * empty card is left above the new one.
 */
export function appendBlock(text: string, content = ''): { text: string; index: number } {
  const { frontmatter, blocks } = parseNote(text);
  if (blocks.length === 1 && blocks[0]!.content === '') {
    return { text: (frontmatter ?? '') + content + text.slice(blocks[0]!.end), index: 0 };
  }
  const nl = lineBreakOf(text);
  return { text: `${text}${nl}${nl}<!-- block ${blocks.length + 1} -->${nl}${nl}${content}`, index: blocks.length };
}

/**
 * Take one block out, with its marker. Taking out the first block (which has no marker) takes the
 * next block's marker instead, so that block becomes the first. The markers left are renumbered.
 */
export function removeBlock(text: string, index: number): string {
  const { blocks, block } = blockAt(text, index);
  if (blocks.length === 1) return text.slice(0, block.start) + text.slice(block.end);
  const [from, to] = index === 0 ? [block.start, blocks[1]!.start] : [blocks[index - 1]!.end, block.end];
  return renumberMarkers(text.slice(0, from) + text.slice(to));
}

/** One block edited, and nothing else: which block, its text before (`base`) and after (`content`). */
export interface BlockChange {
  index: number;
  base: string;
  content: string;
}

/**
 * How `mine` differs from `base`, when that is one block's text and nothing else: the same
 * frontmatter, the same blocks, the same markers and blank lines. Null when more changed (two
 * blocks, a block added or taken out), or nothing did.
 */
export function blockChange(base: string, mine: string): BlockChange | null {
  if (base === mine) return null;
  const was = parseNote(base).blocks;
  const now = parseNote(mine).blocks;
  if (was.length !== now.length) return null;
  // The first and last blocks that differ must be the same one.
  let i = 0;
  while (i < was.length && was[i]!.content === now[i]!.content) i++;
  let j = was.length - 1;
  while (j > i && was[j]!.content === now[j]!.content) j--;
  if (i !== j || i >= was.length) return null;
  const b = was[i]!;
  const content = now[i]!.content;
  // Everything around it, byte for byte (not only the other blocks' text): as the server will splice it.
  if (spliceBlock(base, b, content) !== mine) return null;
  return { index: i, base: b.content, content };
}

/**
 * Put the one block edited in `mine` (from `base`) into `theirs`, a newer text of the same note that
 * changed elsewhere: another block, the frontmatter. Null when that cannot be done without losing
 * something: more than one block was edited here, or the same block changed there too (or is
 * gone). With nothing edited here, `theirs` as it is.
 */
export function rebaseBlock(base: string, mine: string, theirs: string): string | null {
  if (base === mine) return theirs;
  const change = blockChange(base, mine);
  if (!change) return null;
  const there = parseNote(theirs).blocks[change.index];
  if (!there || there.content !== change.base) return null;
  return spliceBlock(theirs, there, change.content);
}
