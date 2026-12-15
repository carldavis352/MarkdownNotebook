import type { TokenizerAndRendererExtension, Tokens } from 'marked';

/**
 * `==highlighted==` text, as Obsidian writes it, drawn as `<mark>`. Inline Markdown inside it
 * still works (`==**very** important==`). The text must not start or end with a space, as in
 * Obsidian. A closing `==` is looked for within a few thousand characters, without a regular
 * expression, so a long run of unmatched `==` can't make rendering slow.
 */

const MAX_SPAN = 2000;
/** How far ahead `start` looks for a `==`. */
const SCAN = 1024;
const isSpace = (ch: string | undefined): boolean => ch === undefined || ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';

/** Where the `==` closing a highlight at the start of `src` is, or -1. */
export function closingMark(src: string): number {
  if (!src.startsWith('==') || isSpace(src[2]) || src[2] === '=') return -1;
  const limit = Math.min(src.length, MAX_SPAN);
  let at = src.indexOf('==', 3);
  while (at >= 0 && at < limit) {
    if (!isSpace(src[at - 1])) return at;
    at = src.indexOf('==', at + 1);
  }
  return -1;
}

export function highlightExtension(): TokenizerAndRendererExtension {
  return {
    name: 'highlightMark',
    level: 'inline',
    // marked asks this before every piece of inline text, so it looks only a little way ahead:
    // searching a whole long paragraph each time would take time growing with its square. With
    // no `==` near, it stops the text there, and is asked again from that point.
    start: (src: string) => {
      const at = src.slice(0, SCAN + 1).indexOf('==');
      return at >= 0 ? at : src.length > SCAN ? SCAN - 1 : undefined;
    },
    tokenizer(src: string): Tokens.Generic | undefined {
      const end = closingMark(src);
      if (end < 0) return undefined;
      const text = src.slice(2, end);
      return { type: 'highlightMark', raw: src.slice(0, end + 2), text, tokens: this.lexer.inlineTokens(text) };
    },
    renderer(token: Tokens.Generic): string {
      return `<mark>${this.parser.parseInline(token.tokens ?? [])}</mark>`;
    },
  };
}
