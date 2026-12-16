import { parseNote } from '../blocks/blocks';
import { readProperties } from '../properties/frontmatter';

/** How many lines of frontmatter the header shows before it folds the rest away. */
export const PROPS_FOLD_LINES = 8;

/**
 * A note's frontmatter exactly as the file has it, both `---` lines included, for the header to
 * show. Only the line break after the closing `---` is left off: it would draw an empty line.
 */
export function frontmatterText(text: string): string {
  return (parseNote(text).frontmatter ?? '').replace(/\r?\n$/, '').replace(/\r\n/g, '\n');
}

export const lineCount = (text: string): number => (text === '' ? 0 : text.split('\n').length);

/** A simple text property of the note (`title`, `theme`), or ''. */
export function textProperty(text: string, key: string): string {
  const found = readProperties(text).find((p) => p.key === key);
  return found && found.kind !== 'list' && found.kind !== 'complex' ? found.value.trim() : '';
}
