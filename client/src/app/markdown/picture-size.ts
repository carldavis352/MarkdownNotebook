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

/** marked's own `<img>`, with the width the note gave it. */
export function sizedImage(renderer: Renderer, token: Tokens.Image): string | false {
  const width = (token as SizedImage).width;
  if (!width) return false;
  const html = Renderer.prototype.image.call(renderer, token);
  // marked's picture always starts `<img `; anything else (an address it refused) is left alone.
  return html.startsWith('<img ') ? `<img width="${width}" ${html.slice(5)}` : html;
}
