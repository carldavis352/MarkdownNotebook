/**
 * A note's properties: the YAML frontmatter between `---` lines at the top of the file.
 *
 * The text is the source of truth. Reading finds the top-level keys line by line; changing one
 * rewrites only that key's own lines and hands every other byte back as it was: comments, blank
 * lines, the order of keys, quoting, line endings, keys this app doesn't understand, and the whole
 * note below the frontmatter. Nothing is parsed into a model and written out again, because that
 * would quietly reformat (or drop) whatever the model leaves out, and a note is the user's file.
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
/** What a key may be made of. Keys may hold spaces, as YAML allows (`due date: …`). */
const KEY_NAME = /^[A-Za-z0-9_][A-Za-z0-9_ .-]*$/;
/**
 * Longer frontmatter lines are not read as properties (they are left as written). A note can come
 * from anywhere (a synced folder, a download), and this keeps reading one quick whatever it holds.
 */
export const MAX_LINE = 4096;

/** `s` without spaces and tabs at either end. (No regex: `/[ \t]+$/` is slow on long runs.) */
function trimBlank(s: string): string {
  let from = 0;
  let to = s.length;
  while (from < to && (s[from] === ' ' || s[from] === '\t')) from++;
  while (to > from && (s[to - 1] === ' ' || s[to - 1] === '\t')) to--;
  return s.slice(from, to);
}

/**
 * A top-level `key: value` line as its key and value (trimmed), or null. Found without a regex
 * over the whole line: the key is what comes before the first `:`, and the `:` must end the line
 * or be followed by a space or tab.
 */
function keyLine(line: string): { key: string; value: string } | null {
  if (line.length > MAX_LINE) return null;
  const colon = line.indexOf(':');
  if (colon < 1) return null;
  const key = trimBlank(line.slice(0, colon));
  if (!KEY_NAME.test(key)) return null;
  const rest = line.slice(colon + 1);
  if (rest !== '' && rest[0] !== ' ' && rest[0] !== '\t') return null;
  return { key, value: trimBlank(rest) };
}

/** A block list item (`- item`, indented or not) as the item's text, trimmed; or null. */
function itemLine(line: string): string | null {
  if (line.length > MAX_LINE) return null;
  const t = trimBlank(line);
  if (t[0] !== '-') return null;
  const rest = t.slice(1);
  if (rest !== '' && rest[0] !== ' ' && rest[0] !== '\t') return null;
  return trimBlank(rest);
}
/** A line that belongs to the key above it: indented, or a list item. */
const UNDER = /^(?:[ \t]+\S|-(?:[ \t]|$))/;

interface Split {
  /** The lines between the fences, without line breaks. Null when the note has no frontmatter. */
  lines: string[] | null;
  /** The same lines with their own line breaks, as written. */
  raw: string[];
  /** Everything before the first property line (the opening fence and its line break). */
  head: string;
  /** The closing fence and everything after it, byte for byte. */
  tail: string;
  /** The note's own line break. */
  eol: string;
}

function split(text: string): Split {
  const eol = /\r\n/.test(text.slice(0, 2000)) ? '\r\n' : '\n';
  // A byte order mark (some Windows programs write one) goes before the frontmatter, in `head`.
  const first = /^\uFEFF?---[ \t]*\r?\n/.exec(text);
  if (!first) return { lines: null, raw: [], head: '', tail: text, eol };
  // Find the closing fence: a line that is exactly `---`.
  let at = first[0].length;
  const lines: string[] = [];
  const raw: string[] = [];
  while (at <= text.length) {
    const nl = text.indexOf('\n', at);
    const end = nl === -1 ? text.length : nl;
    const line = text.slice(at, end).replace(/\r$/, '');
    if (FENCE.test(line)) return { lines, raw, head: first[0], tail: text.slice(at), eol };
    lines.push(line);
    raw.push(text.slice(at, nl === -1 ? text.length : nl + 1));
    if (nl === -1) break;
    at = nl + 1;
  }
  // An opening `---` with no closing one is a horizontal rule, not frontmatter.
  return { lines: null, raw: [], head: '', tail: text, eol };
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
    const m = keyLine(lines[i] ?? '');
    if (!m) continue;
    const { key, value } = m;
    let to = i + 1;
    while (to < lines.length && UNDER.test(lines[to] ?? '')) to++;
    const under = lines.slice(i + 1, to);
    let field: Field;
    const inline = inlineList(value);
    if (under.length === 0 && inline) field = { key, kind: 'list', value: '', items: inline, inline: true, from: i, to };
    else if (under.length === 0 && !/^[|>][-+0-9]*$|^[&*!{[]/.test(value)) {
      field = { key, kind: 'text', value: unquote(value), items: [], inline: false, from: i, to };
    } else if (value === '' && under.every((l) => itemLine(l) !== null && !/^[ \t]*-[ \t]+[^\s"'][^:]*:(?:\s|$)/.test(l))) {
      const items = under.map((l) => unquote(itemLine(l) ?? '')).filter((item) => item !== '');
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

/**
 * The frontmatter's lines that are not part of any property shown: comments, a key written a
 * second time, lines too long to read, and anything else that isn't `key: value`. Blank lines are
 * left out. The properties panel shows these as written, so nothing in a note's frontmatter (one
 * that came from a synced folder, say) can be kept out of sight.
 */
export function unreadLines(text: string): string[] {
  const { lines } = split(text);
  if (lines === null) return [];
  const read = new Set<number>();
  for (const f of fields(lines)) for (let i = f.from; i < f.to; i++) read.add(i);
  return lines.filter((line, i) => !read.has(i) && line.trim() !== '');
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

/** Whether a key can be written by this app (and read back as the same key). */
export function isPropertyKey(key: string): boolean {
  return /^[A-Za-z0-9_][A-Za-z0-9_ .-]*$/.test(key) && key === key.trim() && key.length <= 100;
}

/**
 * A text value as YAML: bare where that reads back the same, quoted where it would not. Line
 * breaks of any kind (`\u0085`, `\u2028` and `\u2029` are line breaks to some YAML readers) are
 * written as escapes inside the quotes, so the value always stays on its own line.
 */
export function yamlValue(value: string, { inList = false } = {}): string {
  if (value === '') return inList ? '""' : '';
  const risky =
    value !== value.trim() ||
    /^[-?:,[\]{}#&*!|>'"%@`]/.test(value) ||
    /:(?:\s|$)|\s#|[\r\n\t\u0085\u2028\u2029]/.test(value) ||
    (inList && /[,[\]{}]/.test(value));
  if (!risky) return value;
  return JSON.stringify(value).replace(/[\u0085\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

const tooLong = (): Error => new Error(`That is too long for a property (over ${MAX_LINE} characters on one line): put it in the note instead.`);

function fieldLines(key: string, value: string | readonly string[], inline: boolean): string[] {
  // A longer line would not be read back (see MAX_LINE).
  if (typeof value === 'string') {
    const v = yamlValue(value);
    const line = v === '' ? `${key}:` : `${key}: ${v}`;
    if (line.length > MAX_LINE) throw tooLong();
    return [line];
  }
  const items = value.map((v) => v.trim()).filter(Boolean);
  const one = `${key}: [${items.map((v) => yamlValue(v, { inList: true })).join(', ')}]`;
  // A list too long for one line is written one item a line.
  if ((inline || items.length === 0) && one.length <= MAX_LINE) return [one];
  const lines = [`${key}:`, ...items.map((v) => `  - ${yamlValue(v, { inList: true })}`)];
  if (lines.some((l) => l.length > MAX_LINE)) throw tooLong();
  return lines;
}

/** Replace lines `from`–`to` of the frontmatter with `next`; every other line keeps its bytes. */
function splice(text: string, s: Split, from: number, to: number, next: readonly string[]): string {
  const raw = [...s.raw];
  raw.splice(from, to - from, ...next.map((l) => l + s.eol));
  // No frontmatter yet: it is added above the note, which is kept as it was.
  if (s.lines === null) {
    // Below a byte order mark, which stays first.
    const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
    return `${bom}---${s.eol}${raw.join('')}---${s.eol}${text.slice(bom.length)}`;
  }
  return s.head + raw.join('') + s.tail;
}

/**
 * Set a property: a text value, or a list of items. Only that key's lines change; a key the note
 * doesn't have yet is added at the end of the frontmatter (and frontmatter is added if there is
 * none). A list keeps the style it was written in (`[a, b]` or `- a` lines); a new one is `[a, b]`.
 */
export function setProperty(text: string, key: string, value: string | readonly string[]): string {
  if (!isPropertyKey(key)) throw new Error(`"${key}" can't be used as a property name.`);
  const s = split(text);
  const lines = s.lines ?? [];
  const field = fields(lines).find((f) => f.key === key);
  if (!field) {
    // After the last line that isn't blank, so trailing blank lines stay last.
    let at = lines.length;
    while (at > 0 && (lines[at - 1] ?? '').trim() === '') at--;
    // The line before may be the file's last, with no line break of its own.
    const before = s.raw[at - 1];
    if (before !== undefined && !before.endsWith('\n')) s.raw[at - 1] = before + s.eol;
    return splice(text, s, at, at, fieldLines(key, value, true));
  }
  const next = fieldLines(key, value, field.kind === 'list' ? field.inline : true);
  if (next.join('\n') === lines.slice(field.from, field.to).join('\n')) return text;
  return splice(text, s, field.from, field.to, next);
}

/** Remove a property and its lines; everything else stays as it was. */
export function removeProperty(text: string, key: string): string {
  const s = split(text);
  if (s.lines === null) return text;
  const field = fields(s.lines).find((f) => f.key === key);
  return field ? splice(text, s, field.from, field.to, []) : text;
}

/** Rename a property in place, keeping its value and its place. */
export function renameProperty(text: string, key: string, next: string): string {
  if (!isPropertyKey(next)) throw new Error(`"${next}" can't be used as a property name.`);
  const s = split(text);
  if (s.lines === null || key === next) return text;
  const all = fields(s.lines);
  const field = all.find((f) => f.key === key);
  if (!field || all.some((f) => f.key === next)) return text;
  return splice(text, s, field.from, field.from + 1, [(s.lines[field.from] ?? '').replace(/^[^:]*:/, `${next}:`)]);
}
