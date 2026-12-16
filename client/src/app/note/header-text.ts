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

/**
 * What the header shows for `title` or `theme`: the note's own property as typed, when it has one
 * (even empty); else what the notebook keeps for it (`stored`: the tree's, which reads an older
 * install's `migration-meta.json`), as the tree, the tabs and search show it.
 */
export function headerProperty(text: string, key: string, stored: string | undefined): string {
  if (readProperties(text).some((p) => p.key === key)) return textProperty(text, key);
  return stored?.trim() ?? '';
}
