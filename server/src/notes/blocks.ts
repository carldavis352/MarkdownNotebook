/**
 * A note's blocks, read the way the Blocks view reads them (client/src/app/blocks/blocks.ts; the
 * format is in docs/note-format.md): block 1 is everything below the frontmatter up to the first
 * `<!-- block N -->` line, and each such line not inside fenced code starts the next block. One
 * blank line after a marker and one before the next belong to the format, not to the block.
 *
 * Each line is looked at once, so any note is read in linear time. The server uses this to count a
 * note's blocks (a board keeps boxes only for blocks the note has) and to save one block on its own
 * (`saveBlock` in notes.ts).
 */

const MARKER = /^<!-- block \d+ -->[ \t]*$/;

/** One block: its text, and where that text starts and ends in the note (end exclusive). */
export interface BlockSpan {
  content: string;
  start: number;
  end: number;
}

interface Line {
  /** Without its line break (`\n` or `\r\n`). */
  text: string;
  start: number;
}

function lines(text: string, offset = 0): Line[] {
  const out: Line[] = [];
  let at = 0;
  for (;;) {
    const nl = text.indexOf('\n', at);
    if (nl < 0) {
      out.push({ text: text.slice(at), start: offset + at });
      return out;
    }
    const cr = nl > at && text.charCodeAt(nl - 1) === 13;
    out.push({ text: text.slice(at, cr ? nl - 1 : nl), start: offset + at });
    at = nl + 1;
  }
}

/** A fence line: up to three spaces, then three or more ` or ~. */
function fence(line: string): { char: string; length: number; rest: string } | null {
  let i = 0;
  while (i < 3 && line[i] === ' ') i++;
  const char = line[i];
  if (char !== '`' && char !== '~') return null;
  let j = i;
  while (line[j] === char) j++;
  return j - i < 3 ? null : { char, length: j - i, rest: line.slice(j) };
}

/** `---` and nothing but spaces or tabs after it. */
function isFrontmatterFence(line: string): boolean {
  if (!line.startsWith('---')) return false;
  for (let i = 3; i < line.length; i++) if (line[i] !== ' ' && line[i] !== '\t') return false;
  return true;
}

/** How long the frontmatter is, with the line break after its closing `---`; 0 when there is none. */
function frontmatterLength(all: Line[], text: string): number {
  if (!all.length || !isFrontmatterFence(all[0]!.text)) return 0;
  for (let i = 1; i < all.length; i++) {
    if (isFrontmatterFence(all[i]!.text)) return all[i + 1]?.start ?? text.length;
  }
  return 0; // never closed: all of it is the note's text
}

/** The note's blocks, at least one (an empty note is one empty block). */
export function parseBlocks(text: string): BlockSpan[] {
  const all = lines(text);
  const fmLength = frontmatterLength(all, text);
  const body = fmLength ? lines(text.slice(fmLength), fmLength) : all;
  const markers: number[] = [];
  let open: { char: string; length: number } | null = null;
  for (let i = 0; i < body.length; i++) {
    const line = body[i]!.text;
    const f = fence(line);
    if (f) {
      if (!open) open = { char: f.char, length: f.length };
      else if (f.char === open.char && f.length >= open.length && f.rest.trim() === '') open = null;
      continue;
    }
    if (!open && line.startsWith('<!-- block ') && MARKER.test(line)) markers.push(i);
  }
  const ranges: [number, number][] = [];
  let from = 0;
  for (const m of markers) {
    ranges.push([from, m]);
    from = m + 1;
  }
  ranges.push([from, body.length]);
  return ranges.map(([first, last], index) => {
    if (index > 0 && first < last && body[first]!.text === '') first++;
    if (index < ranges.length - 1 && last > first && body[last - 1]!.text === '') last--;
    const start = first < body.length ? body[first]!.start : text.length;
    const end = last > first ? body[last - 1]!.start + body[last - 1]!.text.length : start;
    return { content: text.slice(start, end), start, end };
  });
}

export const blockCount = (text: string): number => parseBlocks(text).length;

const isMarker = (line: string): boolean => line.startsWith('<!-- block ') && MARKER.test(line);

/**
 * `text` with `content` in place of `block`. An empty block can sit right against a marker (a
 * hand-edited note with too few blank lines, or a note ending in a marker); text put there gets the
 * line breaks it needs, so it never runs into the marker. The same as the Blocks view's own splice.
 */
export function spliceBlock(text: string, block: { start: number; end: number }, content: string): string {
  const at = block.start;
  if (block.end !== at || content === '') return text.slice(0, at) + content + text.slice(block.end);
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  let before = '';
  if (at > 0 && text[at - 1] !== '\n') {
    const line = text.slice(text.lastIndexOf('\n', at - 1) + 1, at);
    before = isMarker(line) ? nl + nl : nl;
  }
  const after = at < text.length && text[at] !== '\n' && text[at] !== '\r' ? nl + nl : '';
  return text.slice(0, at) + before + content + after + text.slice(at);
}

/** The frontmatter as written (everything before block 1), and the blocks' texts. */
export function noteShape(text: string): { frontmatter: string; blocks: string[] } {
  const blocks = parseBlocks(text);
  // Without the line break after it, which a note that was only frontmatter gains when block 1 is filled.
  const frontmatter = text.slice(0, frontmatterLength(lines(text), text)).replace(/\r?\n$/, '');
  return { frontmatter, blocks: blocks.map((b) => b.content) };
}
