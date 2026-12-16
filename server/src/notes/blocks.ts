/**
 * How many blocks a note has, read the way the Blocks view reads them (client/src/app/blocks/
 * blocks.ts; the format is in docs/note-format.md): one, plus one for each `<!-- block N -->`
 * line below the frontmatter that is not inside fenced code. Each line is looked at once, so any
 * note is counted in linear time. The layout of a note's board keeps boxes only for blocks it has.
 */

const MARKER = /^<!-- block \d+ -->[ \t]*$/;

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

const isFrontmatterFence = (line: string): boolean => /^---[ \t]*$/.test(line);

export function blockCount(text: string): number {
  // Windows line endings: the `\r` is part of the line break, not of the line.
  const lines = text.split('\n').map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
  let from = 0;
  if (lines.length && isFrontmatterFence(lines[0]!)) {
    for (let i = 1; i < lines.length; i++) {
      if (isFrontmatterFence(lines[i]!)) {
        from = i + 1;
        break;
      }
    }
  }
  let count = 1;
  let open: { char: string; length: number } | null = null;
  for (let i = from; i < lines.length; i++) {
    const line = lines[i]!;
    const f = fence(line);
    if (f) {
      if (!open) open = { char: f.char, length: f.length };
      else if (f.char === open.char && f.length >= open.length && f.rest.trim() === '') open = null;
      continue;
    }
    if (!open && line.startsWith('<!-- block ') && MARKER.test(line)) count++;
  }
  return count;
}
