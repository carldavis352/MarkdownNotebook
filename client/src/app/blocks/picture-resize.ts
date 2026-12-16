import type { FileIndex } from '../files/files';
import { clampPictureWidth, pictureRefs, setPictureWidth } from '../markdown/picture-size';

/**
 * Sizing a picture in a block card by dragging the grip at its bottom-right corner, as in the
 * original: the new width is written into the block's Markdown (`{width=N}`, or `|N` in an
 * Obsidian embed; see markdown/picture-size.ts) and saved like typing.
 */

/** Put a grip on each picture from the notebook (`img[data-file]`, set after sanitizing). DOM calls only. */
export function addPictureGrips(root: HTMLElement): void {
  const doc = root.ownerDocument;
  for (const img of Array.from(root.querySelectorAll<HTMLImageElement>('img[data-file]'))) {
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
 * The block's text with the `occurrence`-th picture of file `path` (counted among the pictures
 * drawn for that file) `width` pixels wide; null when it can't be told which Markdown that picture
 * is (the block also has an HTML `<img>` of the same file, say), so nothing is written.
 */
export function resizePicture(content: string, note: string, files: FileIndex, path: string, occurrence: number, drawn: number, width: number): string | null {
  const w = clampPictureWidth(width);
  if (!w) return null;
  const refs = pictureRefs(content).filter((ref) => (ref.form === 'embed' ? files.embed(ref.target, note) : files.link(ref.target, note)) === path);
  // The pictures drawn for this file must be exactly the ones written as Markdown here.
  if (refs.length !== drawn) return null;
  const ref = refs[occurrence];
  if (!ref) return null;
  const next = setPictureWidth(content, ref, w);
  return next === content ? null : next;
}
