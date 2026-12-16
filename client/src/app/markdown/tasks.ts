/**
 * Task lists: `- [ ] thing` and `- [x] done`. A click on a rendered checkbox changes the one
 * character between the brackets in the note's text, and the note is saved; nothing else in the
 * file moves.
 */

/** Frontmatter at the very top of a note: `---`, YAML, `---`. */
const FRONTMATTER = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

/** The note split into its frontmatter (exactly as written, or `''`) and the rest. */
export function splitFrontmatter(text: string): { frontmatter: string; body: string } {
  const match = FRONTMATTER.exec(text);
  return match ? { frontmatter: match[0], body: text.slice(match[0].length) } : { frontmatter: '', body: text };
}

/** A task line, also inside a `>` quote, with text after the box (as GFM requires). */
const TASK_LINE = /^((?:[ \t]*>)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[)([ xX])(\](?=[ \t]+\S))/;
/** A code fence's opening, at the start of a line's text. */
const FENCE = /^(`{3,}|~{3,})/;
/** A list item's marker and the spaces after it. */
const LIST_MARK = /^(?:[-*+]|\d{1,9}[.)])[ \t]+/;

/** A line without its `>` quote marks (and the one space after each), as Markdown reads it. */
function unquoted(line: string): string {
  let rest = line;
  for (;;) {
    let i = 0;
    while (i < rest.length && (rest[i] === ' ' || rest[i] === '\t')) i++;
    if (rest[i] !== '>') return rest;
    rest = rest.slice(i + 1);
    if (rest[0] === ' ') rest = rest.slice(1);
  }
}

/** How far a line's text is indented, a tab counting to the next multiple of four, and the text. */
function indented(line: string): { indent: number; text: string } {
  let indent = 0;
  let i = 0;
  for (; i < line.length && (line[i] === ' ' || line[i] === '\t'); i++) indent = line[i] === '\t' ? indent + 4 - (indent % 4) : indent + 1;
  return { indent, text: line.slice(i) };
}

/**
 * Tick or untick the `index`-th task in the note (counting from 0, as the preview numbers its
 * checkboxes). Task-like lines in code (fenced, or indented four spaces past their list item) are
 * not tasks and are skipped, so are any in the frontmatter. Returns the text unchanged when there
 * is no such task.
 */
export function toggleTask(text: string, index: number): string {
  if (!Number.isInteger(index) || index < 0) return text;
  const { frontmatter, body } = splitFrontmatter(text);
  const lines = body.split('\n');
  let fence = '';
  let seen = 0;
  // Where the text of the list item being read starts (0: not in one), as code is indented from it.
  let listIndent = 0;
  let afterBlank = true;
  let inCode = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const { indent, text: rest } = indented(unquoted(line).replace(/\r$/, ''));
    const f = FENCE.exec(rest);
    if (fence) {
      // A fence closes with the same character, at least as many of them.
      if (f && f[1]![0] === fence[0] && f[1]!.length >= fence.length) fence = '';
      continue;
    }
    if (rest === '') {
      afterBlank = true;
      continue;
    }
    // Indented code: four spaces past the list item's text (or the margin), after a blank line.
    if (indent >= listIndent + 4 && (afterBlank || inCode)) {
      inCode = true;
      afterBlank = false;
      continue;
    }
    inCode = false;
    afterBlank = false;
    // A fence may be indented up to three spaces past the list item's text; deeper, it is text.
    if (f && indent <= listIndent + 3) {
      fence = f[1]!;
      continue;
    }
    const item = LIST_MARK.exec(rest);
    if (item) listIndent = indent + item[0].length;
    else if (indent === 0) listIndent = 0;
    if (!TASK_LINE.test(line) || seen++ !== index) continue;
    lines[i] = line.replace(TASK_LINE, (_all, before: string, state: string, after: string) => `${before}${state === ' ' ? 'x' : ' '}${after}`);
    return frontmatter + lines.join('\n');
  }
  return text;
}
