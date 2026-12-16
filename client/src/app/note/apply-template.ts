/**
 * A template applied to a note that already exists (⧉ Template in the note header). A new note made
 * from a template is simply a copy of it; here the note's own text is what must be kept.
 *
 *   - append: the note keeps everything. Properties the template has and the note hasn't are added
 *     to its frontmatter (a property the note has keeps the note's value: the template's is only a
 *     placeholder), and the template's text goes below the note's.
 *   - replace: the note becomes the template, as a new note made from it would be.
 *
 * Text in, text out, line by line: nothing is read into a model and written back, so whatever the
 * app doesn't understand in the note (comments, odd YAML) stays exactly as it was.
 */

export type TemplateMode = 'append' | 'replace';

/** A property's line at the top level of frontmatter: `key:`, not indented. */
const KEY = /^([A-Za-z0-9_][A-Za-z0-9_ .-]{0,199}):(?:[ \t]|$)/;
/** A line that belongs to the property above it: indented, or a list item. */
const CONTINUES = /^[ \t]+\S|^-[ \t]/;

const isFence = (line: string): boolean => line.trimEnd() === '---';

/** The frontmatter's lines (fences left out) and where it closes, or null when there is none. */
function frontmatterOf(lines: readonly string[]): { body: string[]; close: number } | null {
  if (!lines.length || !isFence(lines[0]!)) return null;
  for (let i = 1; i < lines.length; i++) if (isFence(lines[i]!)) return { body: lines.slice(1, i), close: i };
  // An opening `---` that never closes is a rule on the first line, not frontmatter.
  return null;
}

/** The names of the properties in frontmatter lines, in order. */
export function keysOf(lines: readonly string[]): string[] {
  const keys: string[] = [];
  for (const line of lines) {
    const m = KEY.exec(line);
    if (m) keys.push(m[1]!.trim());
  }
  return keys;
}

/** The lines of each property in `lines` whose name is not in `have`, with the lines under it. */
export function missingProperties(lines: readonly string[], have: ReadonlySet<string>): string[] {
  const out: string[] = [];
  let keeping = false;
  for (const line of lines) {
    const m = KEY.exec(line);
    if (m) {
      keeping = !have.has(m[1]!.trim().toLowerCase());
      if (keeping) out.push(line);
    } else if (keeping && CONTINUES.test(line)) out.push(line);
    else keeping = false;
  }
  return out;
}

const trimBlank = (lines: readonly string[]): string[] => {
  let from = 0;
  let to = lines.length;
  while (from < to && lines[from]!.trim() === '') from++;
  while (to > from && lines[to - 1]!.trim() === '') to--;
  return lines.slice(from, to);
};

/** The note with the template added, losing nothing it had. Its line endings are kept. */
export function appendTemplate(note: string, template: string): string {
  const eol = note.includes('\r\n') ? '\r\n' : '\n';
  const lines = note.replace(/\r\n/g, '\n').split('\n');
  const own = frontmatterOf(lines);
  let head = own ? lines.slice(0, own.close + 1) : [];
  const body = own ? lines.slice(own.close + 1) : lines;

  const tplLines = template.replace(/\r\n/g, '\n').split('\n');
  const tpl = frontmatterOf(tplLines);
  if (tpl) {
    const have = new Set(keysOf(own?.body ?? []).map((k) => k.toLowerCase()));
    const add = missingProperties(tpl.body, have);
    if (add.length) head = own ? [...lines.slice(0, own.close), ...add, lines[own.close]!] : ['---', ...add, '---'];
  }
  const coming = trimBlank(tpl ? tplLines.slice(tpl.close + 1) : tplLines);

  // Only properties arrive: the note's text stays exactly as it was, blank lines and all.
  if (!coming.length) return finish([...head, ...body], eol);
  const written = trimBlank(body);
  const merged = written.length ? [...written, '', ...coming] : coming;
  return finish(head.length ? [...head, '', ...merged] : merged, eol);
}

/** The note's new text: `append` keeps the note, `replace` is the template exactly. */
export function applyTemplate(note: string, template: string, mode: TemplateMode): string {
  return mode === 'replace' ? template : appendTemplate(note, template);
}

/** Lines back to text, ending with exactly one line break (empty stays empty). */
function finish(lines: readonly string[], eol: string): string {
  const out = [...lines];
  while (out.length && out[out.length - 1] === '') out.pop();
  return out.length ? out.join(eol) + eol : '';
}
