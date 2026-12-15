import { readdirSync, readFileSync, statSync } from 'node:fs';
import { bodyOf, yamlValue } from './frontmatter.js';
import { locate, nameOf, nameProblem, NotebookError } from './paths.js';

/**
 * Templates and daily notes.
 *
 * A template is an ordinary note in the templates folder (`Templates` unless the settings say
 * otherwise). A new note can start as a copy of one, with its placeholders filled in:
 *
 *   {{title}}  the new note's name          {{date}}  the day, 2026-03-14       {{time}}  14:05
 *
 * A daily note is `<daily folder>/YYYY-MM-DD.md`. A new one starts from the template called
 * `Daily`, when there is one.
 */

/** The template a new daily note starts from, in the templates folder. */
export const DAILY_TEMPLATE = 'Daily';

export interface Template {
  /** The template's name, without `.md`. */
  name: string;
  /** Notebook-relative path. */
  path: string;
}

/** What the placeholders stand for. */
export interface Placeholders {
  title: string;
  /** `YYYY-MM-DD` */
  date: string;
  /** `HH:MM`, 24-hour */
  time: string;
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** A moment as the computer's own date and time: `{ date: '2026-03-14', time: '09:05' }`. */
export function localDateTime(now: Date): { date: string; time: string } {
  return {
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    time: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
  };
}

const PLACEHOLDER = /\{\{[ \t]*(title|date|time)[ \t]*\}\}/gi;
const valueOf = (values: Placeholders, name: string): string => values[name.toLowerCase() as keyof Placeholders];

/**
 * Fill in `{{title}}`, `{{date}}` and `{{time}}` (any case, spaces allowed inside the braces). Others
 * stay. In the note's text they are filled in as they are; in its frontmatter, so that a note named
 * `Robin: plans`, say, still makes valid YAML (and can't add a property of its own), as YAML.
 */
export function fillTemplate(template: string, values: Placeholders): string {
  const body = bodyOf(template);
  const head = template.slice(0, template.length - body.length);
  const plain = (_all: string, name: string): string => valueOf(values, name);
  // (Readers of YAML 1.1 take U+0085, U+2028 and U+2029 for line breaks, which would end a block
  // text early, so in one they become spaces.)
  const inBlock = (_all: string, name: string): string => valueOf(values, name).replace(/[\u0085\u2028\u2029]/g, ' ');
  // The column a block text (`k: |` or `k: >`) must be indented past, while in one; else -1.
  let block = -1;
  const filledHead = head
    .split('\n')
    .map((line) => {
      const indent = line.search(/[^ \t\r]/);
      if (block >= 0 && (indent < 0 || indent > block)) return line.replace(PLACEHOLDER, inBlock);
      block = -1;
      const lead = leadOf(line.endsWith('\r') ? line.slice(0, -1) : line);
      // A block text's lines are text as they stand: a name goes in as it is, quotes and all.
      if (lead && BLOCK_START.test(lead.value)) block = lead.parent;
      return fillYamlLine(line, values);
    })
    .join('\n');
  return filledHead + body.replace(PLACEHOLDER, plain);
}

/** A key at the start of a text: `key: `. */
const KEY = /^[A-Za-z0-9_][A-Za-z0-9_ .-]*:[ \t]+/;
/** A block text's first line, after its key: `|`, `>-`, `|2 # comment`. */
const BLOCK_START = /^[|>][-+0-9]*[ \t]*(?:#.*)?$/;
const isSpace = (c: string | undefined): boolean => c === ' ' || c === '\t';
/** Characters that end an anchor or tag name (`&a`, `!!str`). */
const isNameEnd = (c: string | undefined): boolean => c === undefined || isSpace(c) || ',[]{}'.includes(c);

interface Lead {
  /** Everything before the value: indentation, `- ` items, `key: `, and `&anchor`s and `!tag`s. */
  lead: string;
  value: string;
  /** Whether the value is a list item's (`- x`), not a key's. */
  inList: boolean;
  /** The column of the value's key or `-`: a block text under it is indented further. */
  parent: number;
}

/**
 * A `key: value` or `- item` line split into its lead and its value: `  - a: &x !!str ` and the
 * rest. Items and a key can nest on one line (`- - x`, `- a: x`). Null for any other line.
 */
function leadOf(text: string): Lead | null {
  let i = 0;
  while (isSpace(text[i])) i++;
  let parent = i;
  let inList = false;
  while (text[i] === '-' && isSpace(text[i + 1])) {
    parent = i;
    inList = true;
    i += 2;
    while (isSpace(text[i])) i++;
  }
  const key = KEY.exec(text.slice(i));
  if (key) {
    parent = i;
    inList = false;
    i += key[0].length;
  } else if (!inList) return null;
  // Anchors and tags belong to the value, but are not part of it.
  while (text[i] === '&' || text[i] === '!') {
    let end = i;
    while (!isNameEnd(text[end])) end++;
    if (!isSpace(text[end])) break;
    while (isSpace(text[end])) end++;
    i = end;
  }
  return { lead: text.slice(0, i), value: text.slice(i), inList, parent };
}
/** A placeholder at the very start of a text. */
const LEADING_PLACEHOLDER = /^\{\{[ \t]*(title|date|time)[ \t]*\}\}/i;

/**
 * Whether YAML would read `value`, written bare, as something other than text: null, a yes/no,
 * a number (`1e3`, `0x1F`, `.inf`, `1:30`), or a date. YAML 1.1's wider rules (`yes`, `on`, `y`)
 * count too, as some tools still read frontmatter that way, and so does its merge key, `<<`.
 */
export function readsAsNonText(value: string): boolean {
  const v = value.trim();
  if (/^(?:null|~|true|false|yes|no|on|off|y|n|<<)$/i.test(v)) return true;
  if (/^[-+]?(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][-+]?\d+)?$/.test(v)) return true;
  if (/^[-+]?0(?:x[0-9a-f_]+|o[0-7_]+|b[01_]+)$/i.test(v)) return true;
  if (/^[-+]?\.(?:inf|nan)$/i.test(v)) return true;
  if (/^[-+]?\d[\d_]*(?::[0-5]?\d){1,3}(?:\.\d*)?$/.test(v)) return true;
  return /^\d{4}-\d\d?-\d\d?(?:$|[Tt \t])/.test(v);
}

/** A text as one double-quoted YAML string. */
const quoted = (text: string): string =>
  JSON.stringify(text).replace(/[\u0085\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/**
 * A value that is a placeholder and nothing else, written as YAML: as it is when it reads back as
 * the same text, quoted when it would not (`Robin: plans`, `true`, `1e3`). A date filling
 * `{{date}}` stays bare: a date is what was meant.
 */
function wholeValue(name: string, v: string, inList: boolean): string {
  if (name.toLowerCase() === 'date' && v === yamlValue(v, { inList })) return v;
  const out = yamlValue(v, { inList });
  return out === v && v !== '' && readsAsNonText(v) ? quoted(v) : out;
}

/** One frontmatter line with its placeholders filled in as YAML. */
function fillYamlLine(line: string, values: Placeholders): string {
  if (!/\{\{/.test(line)) return line;
  const eol = line.endsWith('\r') ? '\r' : '';
  const text = eol ? line.slice(0, -1) : line;
  const item = leadOf(text);
  const value = item?.value ?? '';
  // A value written bare: not quoted, not a [list] or {map}, not a block (`|`, `>`), not an
  // `*alias`, not a `# comment`. A value that starts with a placeholder counts, even though it
  // starts with `{`.
  const bare = item !== null && (LEADING_PLACEHOLDER.test(value) || /^[^"'[{|>&*!#\s]/.test(value)) && !/\s#/.test(value);
  if (bare) {
    const { lead, inList } = item;
    const trimmed = value.trimEnd();
    const only = new RegExp(`^${LEADING_PLACEHOLDER.source}$`, 'i').exec(trimmed);
    if (only) return lead + wholeValue(only[1]!, valueOf(values, only[1]!), inList) + eol;
    // `title: Notes on {{title}}`: the whole value, filled in plainly, is written as one YAML text.
    return lead + quoted(trimmed.replace(PLACEHOLDER, (_all, name: string) => valueOf(values, name))) + eol;
  }
  // One pass along the line, so that a line of any length takes time in proportion to it.
  const scan = lineScanner(text);
  const indent = text.search(/\S/);
  let floor = 0; // where the last placeholder ended
  return (
    text.replace(PLACEHOLDER, (all: string, name: string, at: number) => {
      const from = floor;
      floor = at + all.length;
      const v = valueOf(values, name);
      const { quote, flow } = scan(at, all.length);
      // Inside quotes: escaped for them. (A single-quoted text that isn't the whole value, such as
      // `k: 'a' x '{{title}}'`, is not valid YAML to start with; it is escaped all the same.)
      if (quote === '"') return quoted(v).slice(1, -1);
      if (quote === "'") return v.replace(/'/g, "''");
      // Elsewhere (in a `[list]` or `{map}`, or a key): a YAML value of its own, quoted when it would
      // read back as something else, if nothing but punctuation is next to it.
      return alone(text, indent, at, all.length, from) ? wholeValue(name, v, flow > 0) : yamlValue(v, { inList: flow > 0 });
    }) + eol
  );
}

/**
 * Whether the placeholder at `at` stands on its own: at the start, or after `:` and a space, `,`,
 * `[`, `{`, or a `-`/`?` that starts the line, with only `&anchor`s and `!tag`s between; and then
 * at the end, or before `,`, `]`, `}`, `:` or a ` #` comment. It looks back no further than
 * `floor`, where the placeholder before it ended, so a line is read once however many it has.
 */
function alone(text: string, indent: number, at: number, length: number, floor: number): boolean {
  let start = at; // the start of the value, anchors and tags included
  let before = at - 1;
  while (before >= floor && isSpace(text[before])) before--;
  for (;;) {
    let name = before;
    while (name >= floor && !isNameEnd(text[name])) name--;
    // Only a whole word that starts with `&` or `!`, and has a space after it.
    const first = text[name + 1];
    if (name === before || before >= start - 1 || (name < floor && floor > 0) || (first !== '&' && first !== '!')) break;
    start = name + 1;
    before = name;
    while (before >= floor && isSpace(text[before])) before--;
  }
  const b = before < floor ? (floor > 0 ? 'x' : undefined) : text[before];
  const startsLine = (i: number): boolean => i === indent;
  const okBefore =
    b === undefined || b === ',' || b === '[' || b === '{' || (b === ':' && before < start - 1) || ((b === '-' || b === '?') && before < start - 1 && startsLine(before));
  let after = at + length;
  while (after < text.length && isSpace(text[after])) after++;
  const a = text[after];
  const okAfter = after >= text.length || a === ',' || a === ']' || a === '}' || a === ':' || (a === '#' && after > at + length);
  return okBefore && okAfter;
}

/**
 * Reads a YAML line from left to right, once. `scan(at, skip)` says, at `at` (never before the
 * last one asked about), which quote a text is open in (`"`, `'`, or null) and how many `[`/`{`
 * collections are open; the `skip` characters there (a placeholder) count as a plain value.
 */
function lineScanner(text: string): (at: number, skip: number) => { quote: string | null; flow: number } {
  let i = 0;
  let quote: string | null = null;
  let flow = 0;
  let last = ''; // the last character outside quotes that isn't a space
  let inName = false; // in an `&anchor` or `!tag`, which a quoted text can follow
  return (at, skip) => {
    for (; i < at; i++) {
      const c = text.charAt(i);
      if (inName && !isNameEnd(c)) continue;
      inName = false;
      if (quote === '"') {
        if (c === '\\') i++;
        else if (c === '"') [quote, last] = [null, c];
      } else if (quote === "'") {
        if (c === "'" && text.charAt(i + 1) === "'") i++;
        else if (c === "'") [quote, last] = [null, c];
      } else if ((c === '"' || c === "'") && (last === '' || ':-[,{'.includes(last))) {
        quote = c;
      } else if ((c === '&' || c === '!') && (last === '' || ':-[,{?'.includes(last))) {
        inName = true;
      } else if (c !== ' ' && c !== '\t') {
        if (c === '[' || c === '{') flow++;
        else if ((c === ']' || c === '}') && flow > 0) flow--;
        last = c;
      }
    }
    const state = { quote, flow };
    // (An escape can step past `at`; the placeholder is then skipped from where the scan is.)
    if (i <= at) {
      i = at + skip;
      if (quote === null) last = 'x';
      inName = false;
    }
    return state;
  };
}

/** Whether `date` is a real day written `YYYY-MM-DD`. */
export function isDay(date: unknown): date is string {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const day = new Date(Date.UTC(y, m - 1, d));
  return day.getUTCFullYear() === y && day.getUTCMonth() === m - 1 && day.getUTCDate() === d;
}

/** The daily note for a day: `Daily/2026-03-14.md`. */
export function dailyPath(folder: string, date: string): string {
  if (!isDay(date)) throw new NotebookError('BAD_REQUEST', `"${String(date)}" is not a date written YYYY-MM-DD.`);
  return folder ? `${folder}/${date}.md` : `${date}.md`;
}

/** The notes in the templates folder (not its subfolders), by name. None when there is no folder. */
export function listTemplates(root: string, folder: string): Template[] {
  const dir = locate(root, folder, 'folder');
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.md$/i.test(e.name) && !nameProblem(e.name))
    .map((e) => ({ name: e.name.slice(0, -3), path: `${folder}/${e.name}` }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
}

/** A template's text by name, or null when the templates folder has no such template. */
export function readTemplate(root: string, folder: string, name: string): string | null {
  const found = listTemplates(root, folder).find((t) => t.name.toLowerCase() === name.toLowerCase());
  return found ? readFileSync(locate(root, found.path, 'note'), 'utf8') : null;
}

/** The text a new note starts with, from a template (which must exist). */
export function fromTemplate(root: string, folder: string, name: string, notePath: string, now: Date, date?: string): string {
  const template = readTemplate(root, folder, name);
  if (template === null) throw new NotebookError('NOT_FOUND', `There is no template "${name}" in the ${folder} folder.`);
  const { date: today, time } = localDateTime(now);
  return fillTemplate(template, { title: nameOf(notePath).replace(/\.md$/i, ''), date: date ?? today, time });
}
