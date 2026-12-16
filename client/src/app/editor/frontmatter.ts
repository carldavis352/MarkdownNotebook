import { Annotation, type EditorState } from '@codemirror/state';

/** A change that came from the file or the properties panel, not from typing. */
export const FromFile = Annotation.define<boolean>();

const FRONTMATTER = /^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/;

/**
 * Where the frontmatter ends, or 0. The Markdown grammar doesn't know about frontmatter, so Live
 * mode draws it itself: as written, in a fixed-width font beside a line (`lp-frontmatter`).
 */
export function frontmatterEnd(state: EditorState): number {
  if (state.doc.line(1).text.trimEnd() !== '---') return 0;
  // Positions count a line break as one character, whatever the file uses.
  return FRONTMATTER.exec(state.sliceDoc(0, Math.min(state.doc.length, 20_000)).replace(/\r\n/g, '\n'))?.[0].length ?? 0;
}

/** Where the cursor starts in Live mode: below any frontmatter, at the start of the note's text. */
export function firstEditable(state: EditorState): number {
  const end = frontmatterEnd(state);
  return end > 0 && state.sliceDoc(end - 1, end).endsWith('\n') ? end : 0;
}
