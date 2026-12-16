import { clampPictureWidth, pictureRefs, setPictureWidth } from '../markdown/picture-size';

/**
 * Sizing a picture in a block card by dragging the grip at its bottom-right corner, as in the
 * original: the new width is written into the block's Markdown (`{width=N}`, or `|N` in an
 * Obsidian embed; see markdown/picture-size.ts) and saved like typing.
 */

/**
 * Put a grip on each picture from the notebook whose Markdown is known (`img[data-file][data-src-at]`,
 * both set by the app after sanitizing). DOM calls only.
 */
export function addPictureGrips(root: HTMLElement): void {
  const doc = root.ownerDocument;
  for (const img of Array.from(root.querySelectorAll<HTMLImageElement>('img[data-file][data-src-at]'))) {
    if (img.parentElement?.classList.contains('img-wrap')) continue;
    const wrap = doc.createElement('span');
    wrap.className = 'img-wrap';
    const grip = doc.createElement('span');
    grip.className = 'img-grip';
    grip.setAttribute('data-grip', '');
    grip.setAttribute('aria-hidden', 'true');
    grip.title = 'Drag to resize';
    img.replaceWith(wrap);
    wrap.append(img, grip);
  }
}

/**
 * The block's text (`content`, as it is now) with the picture written at `at` `width` pixels wide.
 * `at` is that picture's `data-src-at` in `drawn`, the text the card was drawn from (set only when
 * certain; see markdown/picture-size.ts). Null, and nothing is written, unless the very same picture
 * is still there in the same place: the text may have changed since it was drawn (another program,
 * another tab).
 */
export function resizePicture(content: string, drawn: string, at: number, width: number): string | null {
  const w = clampPictureWidth(width);
  if (!w || !Number.isSafeInteger(at) || at < 0) return null;
  const was = pictureRefs(drawn).find((r) => r.start === at);
  if (!was) return null;
  const raw = drawn.slice(was.start, was.end);
  const ref = pictureRefs(content).find((r) => r.start === at);
  if (!ref || content.slice(ref.start, ref.end) !== raw) return null;
  const next = setPictureWidth(content, ref, w);
  return next === content ? null : next;
}
