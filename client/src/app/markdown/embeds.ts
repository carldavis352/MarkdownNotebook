import type { TokenizerAndRendererExtension, Tokens } from 'marked';
import { fileName, fileUrl, isNotePath, kindOf, type FileIndex } from '../files/files';
import { noteHref } from '../note-link';
import { splitEmbedLabel } from './picture-size';

/**
 * Files shown in a note: pictures, recordings and films, and Obsidian's embeds.
 *
 *   ![Seed tray](../attachments/seed-tray.svg)    a picture, from the note's folder
 *   ![[seed-tray.svg]]                            an embed, found by name
 *   ![[seed-tray.svg|300]]                        300 pixels wide (`|300x200`: and high;
 *                                                 `|Seed tray|300`: with alt text; see picture-size.ts)
 *   ![[Robin's voice note.m4a]]                   a player, for sound or film
 *
 * Embeds are drawn by marked as stamped `<img>`s, sanitized with everything else, and then pointed
 * at the file the note means (the server's `/api/files/…`). A picture that is really a recording
 * becomes a player, and a PDF or other file a link that opens it in the app. All of that is done
 * with DOM calls after sanitizing, never by editing HTML text.
 */

/** Where a note is, and the notebook's files, for finding the files it names. */
export interface FileContext {
  note: string;
  files: FileIndex;
}

interface EmbedToken extends Tokens.Generic {
  type: 'embed';
  raw: string;
  target: string;
  label: string;
}

/**
 * `![[target#part|label]]` on one line. Each part stops at the character that starts the next, so
 * the match takes time in proportion to the text.
 */
const EMBED = /^!\[\[([^[\]\n|#]{1,500})(?:#[^[\]\n|]{0,200})?(?:\|([^[\]\n]{0,200}))?\]\]/;

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** The marked extension for embeds of files (not of notes, which stay as written). */
export function embedExtension(stamp: () => string, mark: (raw: string) => string | null = () => null): TokenizerAndRendererExtension {
  return {
    name: 'embed',
    level: 'inline',
    start: (src: string) => {
      const at = src.indexOf('![[');
      return at < 0 ? undefined : at;
    },
    tokenizer(src: string): EmbedToken | undefined {
      const m = EMBED.exec(src);
      const target = m?.[1]?.trim() ?? '';
      if (!m || !/\.[a-z0-9]{1,8}$/i.test(target) || isNotePath(target)) return undefined;
      return { type: 'embed', raw: m[0], target, label: (m[2] ?? '').trim() };
    },
    renderer(token: Tokens.Generic): string {
      const { target, label } = token as EmbedToken;
      const { alt: text, width, height } = splitEmbedLabel(label);
      const alt = text || fileName(target);
      const dims = width ? ` width="${width}"${height ? ` height="${height}"` : ''}` : '';
      const pic = mark(token.raw);
      return `<img src="${escapeHtml(target)}" alt="${escapeHtml(alt)}"${dims} data-embed="${stamp()}"${pic ? ` data-pic="${pic}"` : ''}>`;
    },
  };
}

/** Point pictures, players and file links at the files they name. */
export function showFiles(root: DocumentFragment, stamp: string, ctx?: FileContext): void {
  const embeds = new Set<Element>();
  for (const el of Array.from(root.querySelectorAll('[data-embed]'))) {
    if (el.nodeName === 'IMG' && el.getAttribute('data-embed') === stamp) embeds.add(el);
    el.removeAttribute('data-embed');
  }
  if (!ctx) return;
  const doc = root.ownerDocument;

  for (const el of Array.from(root.querySelectorAll('img[src], audio[src], video[src], source[src]'))) {
    const src = el.getAttribute('src') ?? '';
    if (/^\s*data:/i.test(src)) continue;
    const embed = embeds.has(el);
    const path = embed ? ctx.files.embed(src, ctx.note) : ctx.files.link(src, ctx.note);
    if (!path) {
      if (embed) el.replaceWith(missing(doc, src));
      else el.removeAttribute('src');
      continue;
    }
    const kind = kindOf(path);
    if (el.nodeName !== 'IMG' || kind === 'image') {
      el.setAttribute('src', fileUrl(path));
      // Which file a picture is, for sizing it by dragging in a block card (blocks/picture-resize.ts).
      if (el.nodeName === 'IMG' && ctx.files.get(path)) el.setAttribute('data-file', path);
    } else if (kind === 'audio' || kind === 'video') {
      const media = doc.createElement(kind);
      media.controls = true;
      media.preload = 'metadata';
      media.src = fileUrl(path);
      media.title = fileName(path);
      media.className = `embed-${kind}`;
      const width = Number(el.getAttribute('width'));
      if (kind === 'video' && width > 0) media.setAttribute('width', String(width));
      el.replaceWith(media);
    } else {
      el.replaceWith(fileLink(doc, path, el.getAttribute('alt') || fileName(path)));
    }
  }

  // Links to files open them in the app.
  for (const a of Array.from(root.querySelectorAll('a[href]'))) {
    const href = a.getAttribute('href') ?? '';
    if (/^\s*(https?:|mailto:)/i.test(href)) continue;
    const path = ctx.files.link(href, ctx.note);
    if (!path || isNotePath(path) || !ctx.files.get(path)) continue;
    a.setAttribute('href', noteHref(path));
    a.setAttribute('data-file', path);
  }
}

function fileLink(doc: Document, path: string, text: string): HTMLAnchorElement {
  const a = doc.createElement('a');
  a.className = 'file-link';
  a.setAttribute('href', noteHref(path));
  a.setAttribute('data-file', path);
  a.textContent = text;
  return a;
}

function missing(doc: Document, target: string): HTMLElement {
  const span = doc.createElement('span');
  span.className = 'embed-missing';
  span.title = 'There is no such file in the notebook';
  span.textContent = target;
  return span;
}
