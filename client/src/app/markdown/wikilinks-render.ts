import type { TokenizerAndRendererExtension, Tokens } from 'marked';
import { findWikilinks, newNotePath, splitLink, type NoteIndex } from '../links/wikilinks';
import { noteHref } from '../note-link';

/**
 * `[[Wikilinks]]` in the preview (and in what the live editor draws whole, such as tables).
 *
 * marked draws each as a stamped `<a>` whose href holds what was written; after sanitizing, it is
 * pointed at the note it names (`data-note`), or marked as a link to a note not made yet
 * (`data-new`). Those attributes are only ever set here, after DOMPurify, so a note's own HTML
 * can't pose as one.
 */

/** Where the links are, and the notes they may name. */
export interface LinkContext {
  note: string;
  notes: NoteIndex;
}

interface WikiToken extends Tokens.Generic {
  type: 'wikilink';
  raw: string;
  href: string;
  text: string;
  /** An embed of a file, which this doesn't draw: shown as written. */
  plain?: boolean;
}

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** `[[Note]]`, and `![[Note]]` (an embedded note, shown here as a link). Embeds of files are left alone. */
export function wikilinkExtension(stamp: () => string): TokenizerAndRendererExtension {
  return {
    name: 'wikilink',
    level: 'inline',
    start: (src: string) => {
      const at = src.indexOf('[[');
      return at < 0 ? undefined : at > 0 && src[at - 1] === '!' ? at - 1 : at;
    },
    tokenizer(src: string): WikiToken | undefined {
      const bang = src.startsWith('![[') ? 1 : 0;
      if (!src.startsWith('[[', bang)) return undefined;
      const link = findWikilinks(src.slice(bang, bang + 1004))[0];
      if (!link || link.from !== 0) return undefined;
      // `![[photo.png]]` is a picture, not a note: kept as written (not as `!` and a link).
      if (bang && /\.[a-z0-9]{1,8}$/i.test(link.target)) return { type: 'wikilink', raw: src.slice(0, 1 + link.to), href: '', text: src.slice(0, 1 + link.to), plain: true };
      const inner = src.slice(bang + 2, bang + link.to - 2);
      const pipe = inner.indexOf('|');
      const href = pipe < 0 ? inner : inner.slice(0, pipe);
      const text = link.label || (link.heading ? `${link.target} › ${link.heading}` : link.target);
      return { type: 'wikilink', raw: src.slice(0, bang + link.to), href: href.trim(), text };
    },
    renderer(token: Tokens.Generic): string {
      const { href, text, plain } = token as WikiToken;
      if (plain) return escapeHtml(text);
      return `<a href="${escapeHtml(href)}" data-wikilink="${stamp()}">${escapeHtml(text)}</a>`;
    },
  };
}

/** Point each wikilink at its note, or mark it as not made yet. */
export function showWikilinks(root: DocumentFragment, stamp: string, ctx?: LinkContext): void {
  for (const a of Array.from(root.querySelectorAll('a[data-wikilink]'))) {
    const ours = a.getAttribute('data-wikilink') === stamp;
    a.removeAttribute('data-wikilink');
    if (!ours || !ctx) continue;
    const { target, heading } = splitLink(a.getAttribute('href') ?? '');
    const path = target ? ctx.notes.resolve(target) : null;
    a.classList.add('wikilink');
    if (path) {
      a.setAttribute('href', noteHref(path));
      a.setAttribute('data-note', path);
      if (heading) a.setAttribute('data-heading', heading);
    } else if (target) {
      const created = newNotePath(target, ctx.note);
      a.classList.add('unresolved');
      a.setAttribute('href', noteHref(created));
      a.setAttribute('data-new', created);
      a.setAttribute('title', `No note "${target}" yet. Click to make it.`);
    } else {
      a.removeAttribute('href');
    }
  }
}
