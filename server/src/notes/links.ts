/**
 * Links between notes, as they are written in a note:
 *
 *   [[Tomato soup]]              a wikilink, by the note's name
 *   [[Recipes/Tomato soup]]      by its path in the notebook (or the end of its path)
 *   [[Tomato soup|the soup]]     with the words to show
 *   [[Tomato soup#Method]]       to a heading in it
 *   [Soup](../Recipes/Tomato%20soup.md)    a Markdown link, relative to the note it is in
 *
 * A wikilink is found the way Obsidian finds one: the full path first, then a path that ends with
 * it, then the name alone; case is ignored, and when several notes fit, the shortest path wins.
 *
 * Everything here reads text in one pass: no regular expression is run on a whole note, so a long
 * or hostile note takes time in proportion to its length. Links inside code are not links.
 */

/** A `[[wikilink]]` in a note; offsets are into the note's text. */
export interface WikiLink {
  /** Where `[[` starts and `]]` ends. */
  from: number;
  to: number;
  /** Where the target (before any `#` or `|`) starts and ends. */
  targetFrom: number;
  targetTo: number;
  /** The note it names, tidied: no `.md`, no `./`, forward slashes. */
  target: string;
  heading: string;
  label: string;
  /** `![[…]]`: shown in place rather than linked. */
  embed: boolean;
}

/** The destination of a Markdown link (`[text](dest)`) or reference (`[x]: dest`). */
export interface MarkdownLink {
  /** Where the destination starts and ends, without any `<` `>` around it. */
  from: number;
  to: number;
  href: string;
  /** Written as `<dest>`, which may hold spaces. */
  angle: boolean;
}

const MAX_WIKILINK = 1000;
const FENCE = /^[ \t]*(`{3,}|~{3,})/;
/** Blockquote markers at the start of a line (`> > `). Each round takes a `>`, so it can't backtrack far. */
const QUOTES = /^(?:[ \t]{0,3}>[ \t]?)*/;
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)/;

/**
 * Which characters of `text` are code, or otherwise not read as Markdown: 1 for those. Fenced code
 * blocks (also inside `>` quotes and list items), indented code blocks (four spaces or a tab, after
 * a blank line, outside lists), inline code (which may run over several lines of a paragraph),
 * and `<!-- HTML comments -->`.
 */
export function codeMask(text: string): Uint8Array {
  const mask = new Uint8Array(text.length);
  let fence: { char: string; len: number } | null = null;
  let para: [number, number] | null = null;
  let prevBlank = true;
  let inList = false;
  let indented = false;
  const flush = (): void => {
    if (para) maskSpans(text.slice(para[0], para[1]), para[0], mask);
    para = null;
  };
  for (let start = 0; start <= text.length; ) {
    let end = text.indexOf('\n', start);
    if (end < 0) end = text.length;
    const line = text.slice(start, end);
    const content = line.slice(QUOTES.exec(line)![0].length);
    const item = LIST_ITEM.exec(content);
    const inner = item ? content.slice(item[0].length) : content;
    const open = FENCE.exec(inner);
    if (fence) {
      mask.fill(1, start, end);
      if (open && open[1]![0] === fence.char && open[1]!.length >= fence.len && inner.slice(open[0].length).trim() === '') fence = null;
    } else if (open && !(open[1]![0] === '`' && inner.slice(open[0].length).includes('`'))) {
      flush();
      fence = { char: open[1]![0]!, len: open[1]!.length };
      mask.fill(1, start, end);
      prevBlank = false;
    } else if (content.trim() === '') {
      flush();
      prevBlank = true;
      indented = false;
    } else {
      const deep = /^(?: {4}| {0,3}\t)/.test(content);
      if (item) inList = true;
      else if (!/^[ \t]/.test(content)) inList = false;
      if (!item && deep && !inList && !para && (prevBlank || indented)) {
        mask.fill(1, start, end);
        indented = true;
      } else {
        indented = false;
        if (para) para[1] = end;
        else para = [start, end];
      }
      prevBlank = false;
    }
    start = end + 1;
  }
  flush();
  // A comment runs to its `-->`. One never closed hides the rest of the note only when it starts a
  // line (an HTML block, as CommonMark reads it); in the middle of a line it is just text.
  const startsLine = (p: number): boolean => {
    let i = p - 1;
    while (i >= 0 && i > p - 5 && text[i] === ' ') i--;
    return p - 1 - i <= 3 && (i < 0 || text[i] === '\n');
  };
  let unclosed = false; // no `-->` after here: none after any later `<!--` either
  for (let p = text.indexOf('<!--'); p >= 0; ) {
    if (mask[p]) {
      p = text.indexOf('<!--', p + 4);
      continue;
    }
    const close = unclosed ? -1 : text.indexOf('-->', p + 4);
    if (close >= 0) {
      mask.fill(1, p, close + 3);
      p = text.indexOf('<!--', close + 3);
      continue;
    }
    unclosed = true;
    if (startsLine(p)) {
      mask.fill(1, p, text.length);
      break;
    }
    p = text.indexOf('<!--', p + 4);
  }
  return mask;
}

/** Inline code in a paragraph: a run of backticks, closed by the next run of the same length. */
function maskSpans(line: string, offset: number, mask: Uint8Array): void {
  const runs: { at: number; len: number }[] = [];
  for (let i = 0; i < line.length; ) {
    if (line.charCodeAt(i) !== 96) {
      i++;
      continue;
    }
    let j = i;
    while (j < line.length && line.charCodeAt(j) === 96) j++;
    runs.push({ at: i, len: j - i });
    i = j;
  }
  // For each length, the runs of that length in order, and how far through them we are.
  const byLen = new Map<number, number[]>();
  runs.forEach((r, k) => {
    const list = byLen.get(r.len);
    if (list) list.push(k);
    else byLen.set(r.len, [k]);
  });
  const seen = new Map<number, number>();
  for (let k = 0; k < runs.length; ) {
    const list = byLen.get(runs[k]!.len)!;
    let p = seen.get(runs[k]!.len) ?? 0;
    while (p < list.length && list[p]! <= k) p++;
    seen.set(runs[k]!.len, p);
    if (p >= list.length) {
      k++;
      continue;
    }
    const close = runs[list[p]!]!;
    mask.fill(1, offset + runs[k]!.at, offset + close.at + close.len);
    k = list[p]! + 1;
  }
}

/** A target as links are compared: trimmed, forward slashes, no `./`, no trailing `/` or `.md`. */
export function normalizeTarget(raw: string): string {
  let t = raw.trim().replace(/\\/g, '/');
  while (t.startsWith('./')) t = t.slice(2);
  while (t.endsWith('/')) t = t.slice(0, -1);
  if (t.toLowerCase().endsWith('.md')) t = t.slice(0, -3);
  return t.trim();
}

/** Split `Target#heading|label` (Obsidian's order: the label may hold a `#`). */
export function splitLink(inner: string): { target: string; rawTarget: string; heading: string; label: string } {
  const pipe = inner.indexOf('|');
  const head = pipe < 0 ? inner : inner.slice(0, pipe);
  const hash = head.indexOf('#');
  const rawTarget = hash < 0 ? head : head.slice(0, hash);
  return {
    target: normalizeTarget(rawTarget),
    rawTarget,
    heading: hash < 0 ? '' : head.slice(hash + 1).trim(),
    label: pipe < 0 ? '' : inner.slice(pipe + 1).trim(),
  };
}

/** Every wikilink in a note, in order, outside code. `[[#heading]]` (this note) is left out. */
export function wikilinks(text: string, mask = codeMask(text)): WikiLink[] {
  const out: WikiLink[] = [];
  for (let p = text.indexOf('[['); p >= 0; p = text.indexOf('[[', p)) {
    if (mask[p]) {
      p += 2;
      continue;
    }
    let q = p + 2;
    let end = -1;
    for (; q < text.length && q - p <= MAX_WIKILINK; q++) {
      const c = text.charCodeAt(q);
      if (c === 10 || c === 91) break; // a new line or another [
      if (c === 93) {
        if (text.charCodeAt(q + 1) === 93) end = q;
        break;
      }
    }
    if (end < 0) {
      p = Math.max(q, p + 2);
      continue;
    }
    const inner = text.slice(p + 2, end);
    const link = splitLink(inner);
    if (link.target) {
      const lead = link.rawTarget.length - link.rawTarget.trimStart().length;
      const targetFrom = p + 2 + lead;
      out.push({
        from: p,
        to: end + 2,
        targetFrom,
        targetTo: targetFrom + link.rawTarget.trim().length,
        target: link.target,
        heading: link.heading,
        label: link.label,
        embed: p > 0 && text.charCodeAt(p - 1) === 33,
      });
    }
    p = end + 2;
  }
  return out;
}

const REFERENCE = /^ {0,3}\[[^\]\n]{1,999}\]:[ \t]*/;

/** Every Markdown link destination in a note (`](dest)`, and `[name]: dest` lines), outside code. */
export function markdownLinks(text: string, mask = codeMask(text)): MarkdownLink[] {
  const out: MarkdownLink[] = [];
  const dest = (start: number): MarkdownLink | null => {
    if (text.charCodeAt(start) === 60) {
      // <dest with spaces>
      let q = start + 1;
      while (q < text.length && text[q] !== '>' && text[q] !== '<' && text[q] !== '\n') q++;
      return text[q] === '>' ? { from: start + 1, to: q, href: text.slice(start + 1, q), angle: true } : null;
    }
    let q = start;
    let depth = 0;
    for (; q < text.length; q++) {
      const c = text[q]!;
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') break;
      if (c === '(') depth++;
      else if (c === ')' && depth-- === 0) break;
    }
    return q > start ? { from: start, to: q, href: text.slice(start, q), angle: false } : null;
  };
  for (let p = text.indexOf('](', 0); p >= 0; p = text.indexOf('](', p + 2)) {
    if (mask[p]) continue;
    const link = dest(p + 2);
    if (link) {
      out.push(link);
      p = Math.max(p, link.to - 2);
    }
  }
  for (let start = 0; start < text.length; ) {
    let end = text.indexOf('\n', start);
    if (end < 0) end = text.length;
    if (!mask[start]) {
      const m = REFERENCE.exec(text.slice(start, Math.min(end, start + 1100)));
      const link = m ? dest(start + m[0].length) : null;
      if (link) out.push(link);
    }
    start = end + 1;
  }
  return out.sort((a, b) => a.from - b.from);
}

// ---- finding the note a link names ------------------------------------------------------------------

/** The notes, for finding the one a wikilink names. Paths have their `.md`. */
export interface NoteIndex {
  paths: readonly string[];
  /** Lower-case path without `.md` → the path. */
  byPath: ReadonlyMap<string, string>;
  /** Lower-case name without `.md` → the paths with it, shortest first. */
  byName: ReadonlyMap<string, readonly string[]>;
}

const stem = (path: string): string => path.slice(0, -3);
const nameOf = (path: string): string => stem(path).slice(path.lastIndexOf('/') + 1);

/** Shortest path first, then the shorter, then alphabetical: never the order of a listing. */
export function byDepth(a: string, b: string): number {
  return a.split('/').length - b.split('/').length || a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

export function indexNotes(paths: readonly string[]): NoteIndex {
  const byPath = new Map<string, string>();
  const byName = new Map<string, string[]>();
  for (const path of paths) {
    byPath.set(stem(path).toLowerCase(), path);
    const key = nameOf(path).toLowerCase();
    const list = byName.get(key);
    if (list) list.push(path);
    else byName.set(key, [path]);
  }
  for (const list of byName.values()) list.sort(byDepth);
  return { paths, byPath, byName };
}

/** The note a wikilink target names, or null. */
export function resolveWikilink(index: NoteIndex, target: string): string | null {
  return wikilinkCandidates(index, target)[0] ?? null;
}

/**
 * Every note a wikilink target could mean, the one it names first (Obsidian's rule: the shortest
 * path), then the others with that name, or with a path ending that way.
 */
export function wikilinkCandidates(index: NoteIndex, target: string): string[] {
  const key = normalizeTarget(target).toLowerCase();
  if (!key) return [];
  if (key.includes('/')) {
    const exact = index.byPath.get(key);
    if (exact) return [exact];
    const tail = `/${key}`;
    return index.paths.filter((p) => stem(p).toLowerCase().endsWith(tail)).sort(byDepth);
  }
  return [...(index.byName.get(key) ?? [])];
}

/** A note offered for a half-typed `[[`, as the original's API gave it. */
export interface NoteSuggestion {
  /** Its name, without `.md`. */
  name: string;
  path: string;
  /** Whether the name alone finds this note; when not, a link to it needs the path. */
  unique: boolean;
}

/**
 * Notes for a half-typed link, best first: names starting with it, then names holding it, then
 * paths holding it; within each, the shortest path first.
 */
export function suggestNotes(index: NoteIndex, query: string, limit: number): NoteSuggestion[] {
  const needle = normalizeTarget(query).toLowerCase();
  const scored: { path: string; rank: number }[] = [];
  for (const path of index.paths) {
    const name = nameOf(path).toLowerCase();
    const rank = !needle ? 1 : name.startsWith(needle) ? 0 : name.includes(needle) ? 1 : path.toLowerCase().includes(needle) ? 2 : -1;
    if (rank >= 0) scored.push({ path, rank });
  }
  scored.sort((a, b) => a.rank - b.rank || byDepth(a.path, b.path));
  return scored.slice(0, Math.max(0, limit)).map(({ path }) => {
    const name = nameOf(path);
    return { name, path, unique: index.byName.get(name.toLowerCase())?.length === 1 };
  });
}

export function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** `base` and `ref` joined, `.` and `..` worked out; null when it climbs out of the notebook. */
export function joinPath(base: string, ref: string): string | null {
  const parts = base ? base.split('/') : [];
  for (const part of ref.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.length ? parts.join('/') : null;
}

export const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** The note path a Markdown link in `note` points at (whether or not it exists), or null. */
export function markdownTarget(href: string, note: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#') || href.startsWith('//')) return null;
  const path = decoded(href.split('#')[0]!.split('?')[0]!);
  if (!/\.md$/i.test(path)) return null;
  return path.startsWith('/') ? joinPath('', path) : joinPath(folderOf(note), path);
}
