import { API } from '../api/notebooks';
import type { NotebookFile } from '../api/notebook-api';

/**
 * The one place the app tells Angular to trust an address for a frame: a PDF from the notebook,
 * shown in the page by the browser's own viewer. No Angular here (the sanitizer is passed in), so
 * the checks are unit-tested.
 *
 * The address is never taken from anywhere: it is built here, as `<api>/files/<path>` with each
 * part of the path encoded on its own, from a path the server's own file listing gave. So it is
 * always this app's own origin, with no query, and the server serves a PDF with a policy that runs
 * none of the file's script (server/src/notes/files.ts). Anything else is refused, and reaches no
 * trust at all.
 */

/** What the frame needs from Angular's DomSanitizer. */
export interface ResourceTrust<T> {
  bypassSecurityTrustResourceUrl(url: string): T;
}

/** One part of a path that is a plain name: nothing that could climb, change origin or be decoded into a slash. */
function plainPart(part: string): boolean {
  if (part === '' || part === '.' || part === '..') return false;
  // Backslashes, control characters, and %-escapes of a slash, backslash, dot or % (decoded twice).
  if (/[\\\u0000-\u001f\u007f]/.test(part)) return false;
  if (/%(2f|5c|2e|25|00)/i.test(part)) return false;
  return true;
}

/**
 * The address a listed PDF is framed at, or null for anything that is not one. `listed` is the
 * server's listing entry for the path (null when the listing has none).
 */
export function pdfFrameSrc(path: unknown, listed: Pick<NotebookFile, 'path' | 'kind'> | null | undefined, base: string = API): string | null {
  if (typeof path !== 'string' || !listed || listed.path !== path || listed.kind !== 'pdf') return null;
  if (!/\.pdf$/i.test(path)) return null;
  // A scheme (javascript:, https:), a leading slash (//host) or anything that isn't a plain path.
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith('/')) return null;
  const parts = path.split('/');
  if (!parts.every(plainPart)) return null;
  if (!/^\/api(\/notebooks\/[^/?#\\]+)?$/.test(base)) return null;
  const src = `${base}/files/${parts.map(encodeURIComponent).join('/')}`;
  // Belt and braces: what was built is a path on this origin, with nothing after it.
  if (!src.startsWith(`${base}/files/`) || /[?#\\]|\/\//.test(src)) return null;
  return src;
}

/** The trusted address for framing a listed PDF, or null (and no trust given) for anything else. */
export function trustedPdfFrame<T>(trust: ResourceTrust<T>, path: unknown, listed: Pick<NotebookFile, 'path' | 'kind'> | null | undefined, base: string = API): T | null {
  const src = pdfFrameSrc(path, listed, base);
  return src === null ? null : trust.bypassSecurityTrustResourceUrl(src);
}
