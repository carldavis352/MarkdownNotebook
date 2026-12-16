import type { NotebookFile } from '../api/notebook-api';
import { queryTerms } from './marks';

/** Most files a search lists under its notes. */
export const MAX_FILE_HITS = 20;

/** Files whose path holds every word searched for (a PDF is found by its name, not its text). Tags and is:starred find no files. */
export function fileHits(files: readonly NotebookFile[], query: string, max = MAX_FILE_HITS): NotebookFile[] {
  const words = queryTerms(query);
  if (!words.length || /(?:^|\s)(?:tag:|#)\S/i.test(query) || /(?:^|\s)is:starred(?:\s|$)/i.test(query)) return [];
  return files.filter((f) => words.every((w) => f.path.toLowerCase().includes(w))).slice(0, max);
}
