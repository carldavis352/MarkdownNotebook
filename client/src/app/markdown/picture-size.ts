import { Renderer, type TokenizerAndRendererExtension, type Tokens } from 'marked';

/**
 * Picture sizes, written as the original app writes them:
 *
 *   ![Seed tray](attachments/seed-tray.png){width=320}   320 pixels wide
 *   ![[seed-tray.png|320]]                               Obsidian's form (`|320x200`: and high)
 *   ![[seed-tray.png|Seed tray|320]]                     with alt text as well
 *
 * A width is a whole number of pixels, one to four digits, kept between 16 and 4000. It becomes the
 * picture's `width` attribute (never a style), so nothing else from the note can ride along with it.
 */

export const MIN_PICTURE_WIDTH = 16;
export const MAX_PICTURE_WIDTH = 4000;

/** A width in range, or 0 for none. */
export function clampPictureWidth(px: number): number {
  if (!Number.isFinite(px) || px <= 0) return 0;
  return Math.min(MAX_PICTURE_WIDTH, Math.max(MIN_PICTURE_WIDTH, Math.round(px)));
}

/** `{width=N}` straight after a picture's `)`. */
export const WIDTH_SUFFIX = /^\{width=(\d{1,4})\}/;

/** The size at the end of an embed's label (`320`, `320x200`). */
const EMBED_SIZE = /^(\d{1,4})(?:x(\d{1,4}))?$/;

/** An embed's label, `alt|320` or `320` or `alt`: its alt text, and the size in its last part. */
export function splitEmbedLabel(label: string): { alt: string; width: number; height: number } {
  const parts = label ? label.split('|') : [];
  const size = parts.length ? EMBED_SIZE.exec(parts[parts.length - 1]!.trim()) : null;
  return {
    alt: (size ? parts.slice(0, -1) : parts).join('|').trim(),
    width: size ? clampPictureWidth(Number(size[1])) : 0,
    height: size?.[2] ? clampPictureWidth(Number(size[2])) : 0,
  };
}

interface SizedImage extends Tokens.Image {
  width?: number;
}

/**
 * `![alt](src){width=N}`: marked's own reading of the picture, then the size after it. Anything
 * else (a link, a picture with no size) is left to marked.
 */
export const pictureSizeExtension: TokenizerAndRendererExtension = {
  name: 'sizedImage',
  level: 'inline',
  start: (src: string) => {
    const at = src.indexOf('![');
    return at < 0 ? undefined : at;
  },
  tokenizer(src: string): SizedImage | undefined {
    if (!src.startsWith('![') || src.startsWith('![[')) return undefined;
    const token = this.lexer.tokenizer.link(src) as Tokens.Link | Tokens.Image | undefined;
    if (token?.type !== 'image') return undefined;
    const size = WIDTH_SUFFIX.exec(src.slice(token.raw.length));
    if (!size) return undefined;
    return { ...token, raw: token.raw + size[0], width: clampPictureWidth(Number(size[1])) };
  },
};

/**
 * marked's own `<img>`, with the width the note gave it, and `mark` (see `PictureMarks`) to find its
 * Markdown again.
 */
export function sizedImage(renderer: Renderer, token: Tokens.Image, mark: string | null): string {
  const width = (token as SizedImage).width;
  const html = Renderer.prototype.image.call(renderer, token);
  // marked's picture always starts `<img `; anything else (an address it refused) is left alone.
  if (!html.startsWith('<img ')) return html;
  return `<img${width ? ` width="${width}"` : ''}${mark ? ` data-pic="${mark}"` : ''} ${html.slice(5)}`;
}

/** A picture written in a note's Markdown: where it is, and what it names. */
export interface PictureRef {
  /** Where its Markdown starts and ends, any `{width=N}` included. */
  start: number;
  end: number;
  /** `![alt](address)` or `![[target|…]]`. */
  form: 'markdown' | 'embed';
  /** The address or the embed's target, as written. */
  target: string;
}

/**
 * `![alt](address "title"){width=N}`, tried where `lastIndex` is (sticky). Each part stops at the
 * character that ends it, and has a limit, so trying it at every `![` takes time in proportion to
 * the text.
 */
const MARKDOWN_PICTURE = /!\[([^[\]\n]{0,1000})\]\([ \t]*(<[^<>\n]{0,2000}>|[^\s()<>]{1,2000})(?:[ \t]+(?:"[^"\n]{0,500}"|'[^'\n]{0,500}'))?[ \t]*\)(\{width=\d{1,4}\})?/y;
/** `![[target#part|label]]`, as the embeds are read (embeds.ts); sticky too. */
const EMBED_PICTURE = /!\[\[([^[\]\n|#]{1,500})(#[^[\]\n|]{0,200})?(?:\|([^[\]\n]{0,200}))?\]\]/y;

/** Whether `raw` is all one picture, written as `pictureRefs` finds them. */
function isPictureMarkdown(raw: string): boolean {
  return matchAt(EMBED_PICTURE, raw, 0)?.[0].length === raw.length || matchAt(MARKDOWN_PICTURE, raw, 0)?.[0].length === raw.length;
}

/** An embed of a file, not of a note: what embeds.ts draws. */
const FILE_TARGET = /\.[a-z0-9]{1,8}$/i;
const isFileEmbed = (target: string): boolean => FILE_TARGET.test(target) && !/\.md$/i.test(target);

/**
 * Where in the Markdown each drawn picture was written, so a block card can change exactly that one
 * (picture-resize.ts). While a note is drawn, each picture marked draws gets a mark (`stamp-N`, kept
 * through sanitizing like a task's); afterwards the pictures drawn, in order, are matched against
 * the pictures `pictureRefs` finds in the text. Only when the two lists agree exactly, picture for
 * picture, do the marks get places: an escaped `\![…]`, a picture in indented code or in an HTML
 * block, a reference-style `![a][r]` or anything else the two read differently gives no places at
 * all, rather than a guess.
 */
export class PictureMarks {
  private stamp = '';
  private drawn: string[] = [];

  start(stamp: string): void {
    this.stamp = stamp;
    this.drawn = [];
  }

  /** A mark for a picture marked is drawing (its Markdown, `raw`), or null for one not written as `pictureRefs` reads. */
  mark(raw: string): string | null {
    if (!isPictureMarkdown(raw)) {
      this.drawn.push('');
      return null;
    }
    this.drawn.push(raw);
    return `${this.stamp}-${this.drawn.length - 1}`;
  }

  /** Each mark's place in `markdown` (by mark), or an empty map when the pictures can't be matched up. */
  places(markdown: string): Map<string, number> {
    const refs = pictureRefs(markdown).filter((ref) => ref.form === 'markdown' || isFileEmbed(ref.target));
    const out = new Map<string, number>();
    if (refs.length !== this.drawn.length) return out;
    for (let i = 0; i < refs.length; i++) {
      if (markdown.slice(refs[i]!.start, refs[i]!.end) !== this.drawn[i]) return new Map();
    }
    refs.forEach((ref, i) => out.set(`${this.stamp}-${i}`, ref.start));
    return out;
  }
}

/** A sticky pattern's match at `at` in `text`. */
function matchAt(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

/** A fence line: up to three spaces, then three or more ` or ~, and the rest of the line. */
function fence(line: string): { char: string; length: number; rest: string } | null {
  let i = 0;
  while (i < 3 && line[i] === ' ') i++;
  const char = line[i];
  if (char !== '`' && char !== '~') return null;
  let j = i;
  while (line[j] === char) j++;
  return j - i < 3 ? null : { char, length: j - i, rest: line.slice(j) };
}

/** Only spaces or tabs. */
const BLANK = /^[ \t]*$/;

/**
 * Fences read as CommonMark (and marked) reads them: a backtick fence opens only if no backtick
 * follows on its line, and a fence closes only with as many of the same character or more and
 * nothing after them but spaces.
 */
const opens = (f: { char: string; rest: string } | null): boolean => f !== null && !(f.char === '`' && f.rest.includes('`'));
const closes = (f: { char: string; length: number; rest: string } | null, open: { char: string; length: number }): boolean =>
  f !== null && f.char === open.char && f.length >= open.length && BLANK.test(f.rest);

/** Where a line's inline code is (`code`), as [start, end) pairs: a run of N backticks to the next run of N. */
function codeSpans(line: string): [number, number][] {
  const runs: { at: number; length: number }[] = [];
  for (let i = 0; i < line.length; ) {
    if (line[i] !== '`') {
      i++;
      continue;
    }
    let j = i;
    while (line[j] === '`') j++;
    runs.push({ at: i, length: j - i });
    i = j;
  }
  // For each length, its runs in order: a span opens at one and closes at the next of that length.
  const open = new Map<number, number>();
  const spans: [number, number][] = [];
  for (const run of runs) {
    const from = open.get(run.length);
    if (from === undefined) open.set(run.length, run.at);
    else {
      // A span hides any runs that opened inside it.
      for (const [length, at] of open) if (at > from) open.delete(length);
      open.delete(run.length);
      spans.push([from, run.at + run.length]);
    }
  }
  return spans;
}

/**
 * The pictures in a note's Markdown, in order: `![alt](address)` (with any `{width=N}`) and
 * `![[file]]` embeds, leaving out any in fenced or inline code. Each line is looked at once.
 */
export function pictureRefs(markdown: string): PictureRef[] {
  const out: PictureRef[] = [];
  let inFence: { char: string; length: number } | null = null;
  let lineStart = 0;
  while (lineStart <= markdown.length) {
    const nl = markdown.indexOf('\n', lineStart);
    const lineEnd = nl < 0 ? markdown.length : nl;
    const line = markdown.slice(lineStart, lineEnd);
    const f = fence(line);
    if (inFence) {
      if (closes(f, inFence)) inFence = null;
    } else if (opens(f)) {
      inFence = f;
    } else if (line.includes('![')) {
      const spans = codeSpans(line);
      let span = 0;
      for (let at = line.indexOf('!['); at >= 0; ) {
        while (span < spans.length && spans[span]![1] <= at) span++;
        if (span < spans.length && spans[span]![0] <= at) {
          at = line.indexOf('![', spans[span]![1]);
          continue;
        }
        // `\![…]` is text, not a picture (an even number of backslashes is escaped backslashes).
        let slashes = 0;
        while (at - slashes > 0 && line[at - slashes - 1] === '\\') slashes++;
        if (slashes % 2 === 1) {
          at = line.indexOf('![', at + 2);
          continue;
        }
        const embed = matchAt(EMBED_PICTURE, line, at);
        const md = embed ? null : matchAt(MARKDOWN_PICTURE, line, at);
        const m = embed ?? md;
        if (m) {
          out.push({ start: lineStart + at, end: lineStart + at + m[0].length, form: embed ? 'embed' : 'markdown', target: m[embed ? 1 : 2]!.trim() });
          at = line.indexOf('![', at + m[0].length);
        } else at = line.indexOf('![', at + 2);
      }
    }
    if (nl < 0) break;
    lineStart = nl + 1;
  }
  return out;
}

/**
 * The note with one picture `width` pixels wide: `{width=N}` after a Markdown picture (any old
 * one replaced), or the size at the end of an embed's label (`![[photo.png|alt|N]]`), as the
 * original writes them. Each form keeps its own way of writing it, so the note stays readable in
 * Obsidian. A width out of range is kept in range.
 */
export function setPictureWidth(markdown: string, ref: PictureRef, width: number): string {
  const w = clampPictureWidth(width);
  if (!w) return markdown;
  const raw = markdown.slice(ref.start, ref.end);
  let next: string;
  if (ref.form === 'embed') {
    const m = matchAt(EMBED_PICTURE, raw, 0);
    if (!m) return markdown;
    const { alt } = splitEmbedLabel(m[3] ?? '');
    next = `![[${m[1]}${m[2] ?? ''}|${alt ? `${alt}|` : ''}${w}]]`;
  } else {
    const size = /\{width=\d{1,4}\}$/.exec(raw);
    next = `${size ? raw.slice(0, size.index) : raw}{width=${w}}`;
  }
  return markdown.slice(0, ref.start) + next + markdown.slice(ref.end);
}
