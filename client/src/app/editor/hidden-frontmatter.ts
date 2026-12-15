import { Annotation, EditorSelection, EditorState, StateField, type Extension } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';

/** A change that came from the file or the properties panel, not from typing. */
export const FromFile = Annotation.define<boolean>();

const FRONTMATTER = /^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/;

/** Where the frontmatter ends, or 0. The Markdown grammar doesn't know about frontmatter. */
export function frontmatterEnd(state: EditorState): number {
  if (state.doc.line(1).text.trimEnd() !== '---') return 0;
  // Positions count a line break as one character, whatever the file uses.
  return FRONTMATTER.exec(state.sliceDoc(0, Math.min(state.doc.length, 20_000)).replace(/\r\n/g, '\n'))?.[0].length ?? 0;
}

/**
 * The end of frontmatter that Live mode hides, or 0. Only frontmatter followed by a line break:
 * otherwise the only place left for the cursor would be the end of the closing `---`.
 */
function hiddenEnd(state: EditorState): number {
  const end = frontmatterEnd(state);
  return end > 0 && state.sliceDoc(end - 1, end).endsWith('\n') ? end : 0;
}

const hide = (state: EditorState): DecorationSet => {
  const end = hiddenEnd(state);
  return end ? Decoration.set([Decoration.replace({ block: true }).range(0, end - 1)]) : Decoration.none;
};

/**
 * Live mode leaves the frontmatter out: the properties panel above the note shows and changes it.
 * The cursor stays below it, and typing can't change it (Source mode shows it as it is).
 */
export function hiddenFrontmatter(): Extension {
  const field = StateField.define<DecorationSet>({
    create: hide,
    update: (value, tr) => (tr.docChanged ? hide(tr.state) : value),
    provide: (f) => [EditorView.decorations.from(f), EditorView.atomicRanges.of((view) => view.state.field(f))],
  });
  const keepOut = EditorState.transactionFilter.of((tr) => {
    const end = hiddenEnd(tr.state);
    if (!end || tr.newSelection.ranges.every((r) => r.from >= end)) return tr;
    const ranges = tr.newSelection.ranges.map((r) => EditorSelection.range(Math.max(r.anchor, end), Math.max(r.head, end)));
    return [tr, { selection: EditorSelection.create(ranges, tr.newSelection.mainIndex), sequential: true }];
  });
  // Typing (a Backspace at the top of the note, say) never reaches into it.
  const protect = EditorState.changeFilter.of((tr) => {
    if (tr.annotation(FromFile)) return true;
    const end = hiddenEnd(tr.startState);
    return end ? [0, end] : true;
  });
  return [field, keepOut, protect];
}

/** Where the cursor starts in Live mode: below any frontmatter. */
export function firstEditable(state: EditorState): number {
  return hiddenEnd(state);
}
