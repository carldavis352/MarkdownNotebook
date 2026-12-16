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
/** A code fence, also inside a `>` quote or indented in a list item (which marked reads as code too). */
const FENCE = /^(?:[ \t]*>)*[ \t]*(`{3,}|~{3,})/;

/**
 * Tick or untick the `index`-th task in the note (counting from 0, as the preview numbers its
 * checkboxes). Task-like lines in fenced code are not tasks and are skipped, so are any in the
 * frontmatter. Returns the text unchanged when there is no such task.
 */
export function toggleTask(text: string, index: number): string {
  if (!Number.isInteger(index) || index < 0) return text;
  const { frontmatter, body } = splitFrontmatter(text);
  const lines = body.split('\n');
  let fence = '';
  let seen = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const f = FENCE.exec(line);
    if (fence) {
      // A fence closes with the same character, at least as many of them.
      if (f && f[1]![0] === fence[0] && f[1]!.length >= fence.length) fence = '';
      continue;
    }
    if (f) {
      fence = f[1]!;
      continue;
    }
    if (!TASK_LINE.test(line) || seen++ !== index) continue;
    lines[i] = line.replace(TASK_LINE, (_all, before: string, state: string, after: string) => `${before}${state === ' ' ? 'x' : ' '}${after}`);
    return frontmatter + lines.join('\n');
  }
  return text;
}
