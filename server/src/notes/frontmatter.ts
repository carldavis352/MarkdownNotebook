/**
 * A note's properties: the YAML frontmatter between `---` lines at the top of the file.
 *
 * The text is the source of truth: the top-level keys are found line by line, and nothing here
 * changes a note. (Search reads a note's title and tags with it.)
 *
 * What is understood: `key: value` (a text value, quoted or not), `key: [a, b]` (an inline list)
 * and `key:` followed by `- item` lines (a block list). Anything else under a key (a nested map,
 * a `|` block of text) is reported as `complex`, with its lines as written, and left alone.
 *
 * No imports, so the web app uses this same file (client/src/app/properties/frontmatter.ts).
 */

export type PropertyKind = 'text' | 'list' | 'complex';

export interface Property {
  key: string;
  kind: PropertyKind;
  /** A text value, unquoted. `''` for a list. For `complex`, the lines under the key as written. */
  value: string;
  /** A list's items, unquoted. Empty for text. */
  items: string[];
  /** A list written `[a, b]` on the key's own line (kept that way when it is changed). */
  inline: boolean;
}

/** The frontmatter fence: `---` alone on the first line, and again to close it. */
const FENCE = /^---[ \t]*$/;
/** A top-level `key: value` line. Keys may hold spaces, as YAML allows (`due date: …`). */
const KEY = /^([A-Za-z0-9_][A-Za-z0-9_ .-]*?)[ \t]*:(?:[ \t]+(.*?))?[ \t]*$/;
/** A block list item: `- item`, indented or not. */
const ITEM = /^[ \t]*-(?:[ \t]+(.*?))?[ \t]*$/;
/** A line that belongs to the key above it: indented, or a list item. */
const UNDER = /^(?:[ \t]+\S|-(?:[ \t]|$))/;

interface Split {
  /** The lines between the fences, without line breaks. Null when the note has no frontmatter. */
  lines: string[] | null;
  /** Everything before the first property line (the opening fence and its line break). */
  head: string;
  /** The closing fence and everything after it, byte for byte. */
  tail: string;
  /** The note's own line break. */
  eol: string;
}

function split(text: string): Split {
  const eol = /\r\n/.test(text.slice(0, 2000)) ? '\r\n' : '\n';
  const first = /^---[ \t]*\r?\n/.exec(text);
  if (!first) return { lines: null, head: '', tail: text, eol };
  // Find the closing fence: a line that is exactly `---`.
  let at = first[0].length;
  const lines: string[] = [];
  while (at <= text.length) {
    const nl = text.indexOf('\n', at);
    const end = nl === -1 ? text.length : nl;
    const line = text.slice(at, end).replace(/\r$/, '');
    if (FENCE.test(line)) return { lines, head: first[0], tail: text.slice(at), eol };
    lines.push(line);
    if (nl === -1) break;
    at = nl + 1;
  }
  // An opening `---` with no closing one is a horizontal rule, not frontmatter.
  return { lines: null, head: '', tail: text, eol };
}

/** Whether the note starts with frontmatter. */
export function hasFrontmatter(text: string): boolean {
  return split(text).lines !== null;
}

/** The note without its frontmatter: what is below the closing fence. */
export function bodyOf(text: string): string {
  const s = split(text);
  return s.lines === null ? text : s.tail.replace(/^---[ \t]*(?:\r?\n|$)/, '');
}

export function unquote(raw: string): string {
  const t = raw.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    try {
      return JSON.parse(t) as string;
    } catch {
      return t.slice(1, -1);
    }
  }
  if (t.length >= 2 && t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
  return t;
}

/** `[a, "b, c"]` as its items, or null when the value is not an inline list. */
function inlineList(value: string): string[] | null {
  const t = value.trim();
  if (!t.startsWith('[') || !t.endsWith(']')) return null;
  const inner = t.slice(1, -1);
  if (/[[\]{}]/.test(inner.replace(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'/g, ''))) return null; // nested: not ours
  const items: string[] = [];
  let current = '';
  let quote: string | null = null;
  for (let i = 0; i < inner.length; i++) {
    const c = inner.charAt(i);
    if (quote) {
      current += c;
      if (c === '\\' && quote === '"') current += inner.charAt(++i);
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
      current += c;
    } else if (c === ',') {
      items.push(current);
      current = '';
    } else current += c;
  }
  items.push(current);
  return items.map(unquote).filter((item) => item !== '');
}

interface Field extends Property {
  /** Its first line (the `key:` line) and one past its last, in the frontmatter's lines. */
  from: number;
  to: number;
}

function fields(lines: readonly string[]): Field[] {
  const out: Field[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const m = KEY.exec(lines[i] ?? '');
    if (!m) continue;
    const key = m[1] ?? '';
    const value = m[2] ?? '';
    let to = i + 1;
    while (to < lines.length && UNDER.test(lines[to] ?? '')) to++;
    const under = lines.slice(i + 1, to);
    let field: Field;
    const inline = inlineList(value);
    if (under.length === 0 && inline) field = { key, kind: 'list', value: '', items: inline, inline: true, from: i, to };
    else if (under.length === 0 && !/^[|>][-+0-9]*$|^[&*!{[]/.test(value)) {
      field = { key, kind: 'text', value: unquote(value), items: [], inline: false, from: i, to };
    } else if (value === '' && under.every((l) => ITEM.test(l) && !/^[ \t]*-[ \t]+[^\s"'][^:]*:(?:\s|$)/.test(l))) {
      const items = under.map((l) => unquote(ITEM.exec(l)?.[1] ?? '')).filter((item) => item !== '');
      field = { key, kind: 'list', value: '', items, inline: false, from: i, to };
    } else {
      field = { key, kind: 'complex', value: [value, ...under].filter((l) => l !== '').join('\n'), items: [], inline: false, from: i, to };
    }
    // A key written twice: YAML would refuse the file; the first one is the one shown.
    if (!seen.has(key)) {
      seen.add(key);
      out.push(field);
    }
    i = to - 1;
  }
  return out;
}

/** The note's properties, in the order they are written. */
export function readProperties(text: string): Property[] {
  const { lines } = split(text);
  return lines === null ? [] : fields(lines).map(({ key, kind, value, items, inline }) => ({ key, kind, value, items, inline }));
}

/** One property's value as text (a list's items joined), or null when the note doesn't have it. */
export function propertyText(properties: readonly Property[], key: string): string | null {
  const p = properties.find((f) => f.key.toLowerCase() === key.toLowerCase());
  if (!p) return null;
  return p.kind === 'list' ? p.items.join(', ') : p.value;
}

/** A note's tags (`tags:` or `tag:`, a list or one word), without any leading `#`. */
export function tagsOf(properties: readonly Property[]): string[] {
  const p = properties.find((f) => /^tags?$/i.test(f.key));
  if (!p || p.kind === 'complex') return [];
  const raw = p.kind === 'list' ? p.items : p.value.split(/[\s,]+/);
  return raw.map((t) => t.trim().replace(/^#/, '')).filter(Boolean);
}
