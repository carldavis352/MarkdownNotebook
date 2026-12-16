import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState, StateField, Transaction, type Extension, type Range, type StateCommand } from '@codemirror/state';
import { Decoration, drawSelection, EditorView, keymap, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { fileDrops, fileEmbeds, redrawFiles } from './file-embeds';
import type { NoteIndex } from '../links/wikilinks';
import { firstEditable, frontmatterEnd, FromFile } from './frontmatter';
import { wikilinks } from './wikilinks-live';

/**
 * The note in a CodeMirror editor, in one of two modes:
 *
 * - `live`: drawn as it will read while it is typed. Headings are big, `**bold**` is bold and
 *   its asterisks are hidden, tasks are checkboxes, tables and code blocks are drawn whole. The
 *   line the cursor is on shows its Markdown, so it can be edited.
 * - `source`: the file as it is, in a monospaced font.
 *
 * Either way the editor holds the file's text itself, not a rich-text copy of it: what is saved
 * is exactly what was typed, and anything this editor doesn't understand passes through untouched.
 * A note with Windows line endings keeps them. Loaded only when a note is edited (see
 * note-editor.component.ts), so reading needs none of this code.
 */

export interface EditorOptions {
  parent: HTMLElement;
  text: string;
  mode: 'live' | 'source';
  /** The text changed by the person typing (not by {@link NoteEditor.setText}). */
  onChange(text: string): void;
  /** Ctrl+S (Cmd+S on a Mac). */
  onSave(): void;
  /** A link to another note was clicked: its target, as written. */
  onOpenLink(href: string, newTab: boolean): void;
  /** Markdown as the preview draws it (sanitized HTML). */
  render(markdown: string): string;
  /** Rich clipboard contents as Markdown, or null to paste the plain text. */
  onPaste(data: DataTransfer): string | null;
  /** Files dropped or pasted into the note, to attach; the cursor is where they go. */
  onFiles(files: File[]): void;
  /** The notebook's notes, for `[[wikilinks]]`. */
  notes(): NoteIndex;
  /** The note being edited. */
  notePath(): string;
  /** A `[[wikilink]]` was clicked: what was written between the brackets. */
  onOpenWikilink(target: string, newTab: boolean): void;
}

export interface NoteEditor {
  /** Show newer text (the file was re-read), keeping the cursor where it can. Not undoable. */
  setText(text: string): void;
  /** Type `text` where the cursor is. */
  insert(text: string): void;
  /** Draw pictures and players again (the list of files changed). */
  redraw(): void;
  /** Put the cursor at `pos` (a heading, say) and scroll it into view. */
  goTo(pos: number): void;
  focus(): void;
  destroy(): void;
}


// ---- pieces drawn in place of Markdown ------------------------------------------------------------

class HtmlWidget extends WidgetType {
  constructor(
    private readonly html: string,
    private readonly block: boolean,
  ) {
    super();
  }
  override eq(other: HtmlWidget): boolean {
    return other.html === this.html && other.block === this.block;
  }
  toDOM(): HTMLElement {
    const el = document.createElement(this.block ? 'div' : 'span');
    el.className = `lp-rendered markdown-body${this.block ? ' lp-block' : ''}`;
    // From render(), which sanitizes it.
    el.innerHTML = this.html;
    return el;
  }
  /** The Copy button and links handle their own clicks; a click elsewhere puts the cursor there. */
  override ignoreEvent(ev: Event): boolean {
    return !!(ev.target as HTMLElement | null)?.closest?.('a, button');
  }
}

class CheckboxWidget extends WidgetType {
  constructor(private readonly checked: boolean) {
    super();
  }
  override eq(other: CheckboxWidget): boolean {
    return other.checked === this.checked;
  }
  toDOM(): HTMLElement {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = this.checked;
    box.className = 'lp-check';
    box.setAttribute('aria-label', this.checked ? 'Done' : 'To do');
    return box;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

class TextWidget extends WidgetType {
  constructor(
    private readonly text: string,
    private readonly className: string,
  ) {
    super();
  }
  override eq(other: TextWidget): boolean {
    return other.text === this.text && other.className === this.className;
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = this.className;
    el.textContent = this.text;
    return el;
  }
}

const hidden = Decoration.replace({});
const lineClass = (className: string): Decoration => Decoration.line({ class: className });
const markClass = (className: string, attributes?: Record<string, string>): Decoration => Decoration.mark({ class: className, attributes });


/** Whether the cursor or selection is in or touching `from`–`to`: then the Markdown shows. */
function touches(state: EditorState, focused: boolean, from: number, to: number): boolean {
  return focused && state.selection.ranges.some((r) => r.from <= to && r.to >= from);
}

const INLINE: Record<string, string> = { Emphasis: 'lp-em', StrongEmphasis: 'lp-strong', Strikethrough: 'lp-strike', InlineCode: 'lp-code' };

// ---- live preview, line by line -------------------------------------------------------------------

function draw(view: EditorView): DecorationSet {
  const { state } = view;
  const out: Range<Decoration>[] = [];
  const touched = (from: number, to: number): boolean => touches(state, view.hasFocus, from, to);
  const lineTouched = (pos: number): boolean => {
    const l = state.doc.lineAt(pos);
    return touched(l.from, l.to);
  };
  /** The lines a stretch is on are being edited: show its Markdown. */
  const linesTouched = (from: number, to: number): boolean => touched(state.doc.lineAt(from).from, state.doc.lineAt(to).to);
  const replace = (from: number, to: number, deco: Decoration = hidden): void => {
    if (to > from) out.push(deco.range(from, to));
  };
  const eachLine = (from: number, to: number, fn: (at: number, i: number) => void): void => {
    const last = state.doc.lineAt(to).number;
    for (let n = state.doc.lineAt(from).number, i = 0; n <= last; n++, i++) fn(state.doc.line(n).from, i);
  };
  const fmEnd = frontmatterEnd(state);

  for (const { from, to } of view.visibleRanges) {
    if (from < fmEnd) eachLine(from, Math.min(to, fmEnd - 1), (at) => out.push(lineClass('lp-frontmatter').range(at)));
    syntaxTree(state).iterate({
      from,
      to,
      enter: (node) => {
        if (node.from < fmEnd) return node.name === 'Document';
        const name = node.name;
        const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(name);
        if (heading) {
          eachLine(node.from, node.to, (at) => out.push(lineClass(`lp-h lp-h${heading[1]}`).range(at)));
          return;
        }
        if (name === 'HeaderMark') {
          if (!lineTouched(node.from)) replace(node.from, node.to + (state.sliceDoc(node.to, node.to + 1) === ' ' ? 1 : 0));
          return;
        }
        if (INLINE[name]) {
          out.push(markClass(INLINE[name]!).range(node.from, node.to));
          return;
        }
        if (name === 'EmphasisMark' || name === 'StrikethroughMark' || (name === 'CodeMark' && node.node.parent?.name === 'InlineCode')) {
          const parent = node.node.parent!;
          if (!linesTouched(parent.from, parent.to)) replace(node.from, node.to);
          return;
        }
        if (name === 'FencedCode' || name === 'CodeBlock') {
          // Drawn whole by blocks() below until the cursor goes in; then shown as code lines.
          eachLine(node.from, node.to, (at) => out.push(lineClass('lp-codeline').range(at)));
          return false;
        }
        if (name === 'Blockquote') {
          eachLine(node.from, node.to, (at) => out.push(lineClass('lp-quote').range(at)));
          return;
        }
        if (name === 'QuoteMark') {
          if (!lineTouched(node.from)) replace(node.from, node.to + (state.sliceDoc(node.to, node.to + 1) === ' ' ? 1 : 0));
          return;
        }
        if (name === 'HorizontalRule') {
          if (!lineTouched(node.from)) {
            out.push(lineClass('lp-rule').range(state.doc.lineAt(node.from).from));
            replace(node.from, node.to);
          }
          return;
        }
        if (name === 'ListMark') {
          const mark = state.sliceDoc(node.from, node.to);
          const task = /^ \[[ xX]\] /.test(state.sliceDoc(node.to, node.to + 5));
          if (!/^[-*+]$/.test(mark)) out.push(markClass('lp-number').range(node.from, node.to));
          else if (task) {
            if (!touched(node.from, node.to + 4)) replace(node.from, node.to + 1);
          } else if (!touched(node.from, node.to)) {
            replace(node.from, node.to, Decoration.replace({ widget: new TextWidget('•', 'lp-bullet') }));
          }
          return;
        }
        if (name === 'TaskMarker') {
          const checked = /x/i.test(state.sliceDoc(node.from, node.to));
          const l = state.doc.lineAt(node.from);
          if (checked && node.to < l.to) out.push(markClass('lp-done').range(node.to, l.to));
          if (!touched(node.from, node.to)) replace(node.from, node.to, Decoration.replace({ widget: new CheckboxWidget(checked) }));
          return;
        }
        if (name === 'Link') {
          const url = node.node.getChild('URL');
          const close = node.node.getChildren('LinkMark')[1];
          if (!url || !close) return;
          if (linesTouched(node.from, node.to)) out.push(markClass('lp-link-raw').range(node.from, node.to));
          else {
            out.push(markClass('lp-link', { 'data-href': state.sliceDoc(url.from, url.to) }).range(node.from + 1, close.from));
            replace(node.from, node.from + 1);
            replace(close.from, node.to);
          }
          return;
        }
        if (name === 'URL' && node.node.parent?.name !== 'Link' && node.node.parent?.name !== 'Image') {
          out.push(markClass('lp-link', { 'data-href': state.sliceDoc(node.from, node.to) }).range(node.from, node.to));
          return;
        }
        if (name === 'CommentBlock' || name === 'Comment') {
          out.push(markClass('lp-comment').range(node.from, node.to));
          return false;
        }
        return;
      },
    });
  }
  return Decoration.set(out, true);
}

const drawing = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = draw(view);
    }
    update(u: ViewUpdate): void {
      if (u.docChanged || u.selectionSet || u.viewportChanged || u.focusChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) {
        this.decorations = draw(u.view);
      }
    }
  },
  { decorations: (p) => p.decorations },
);

/**
 * Tables and fenced code blocks span several lines, which only a state field may replace. Each is
 * drawn as the preview draws it (a table; coloured code with a Copy button) until the cursor goes
 * into it.
 */
function blocks(render: (markdown: string) => string): Extension {
  const build = (state: EditorState): DecorationSet => {
    const out: Range<Decoration>[] = [];
    const fmEnd = frontmatterEnd(state);
    syntaxTree(state).iterate({
      enter: (node) => {
        if (node.name !== 'Table' && node.name !== 'FencedCode') return node.name === 'Document';
        const from = state.doc.lineAt(node.from).from;
        const to = state.doc.lineAt(node.to).to;
        // A selection counts even without focus here: a state field can't see focus.
        if (from < fmEnd || state.selection.ranges.some((r) => r.from <= to && r.to >= from)) return false;
        out.push(Decoration.replace({ widget: new HtmlWidget(render(state.sliceDoc(from, to)), true), block: true }).range(from, to));
        return false;
      },
    });
    return Decoration.set(out);
  };
  return StateField.define<DecorationSet>({
    create: build,
    update: (value, tr) => (tr.docChanged || tr.selection || syntaxTree(tr.startState) !== syntaxTree(tr.state) ? build(tr.state) : value),
    provide: (f) => EditorView.decorations.from(f),
  });
}

// ---- keys and events ------------------------------------------------------------------------------

/** Wrap the selection in `mark` (`**` for bold), or unwrap it when it already is. */
function toggleMark(mark: string): StateCommand {
  return ({ state, dispatch }) => {
    const n = mark.length;
    const change = state.changeByRange((range) => {
      if (state.sliceDoc(range.from - n, range.from) === mark && state.sliceDoc(range.to, range.to + n) === mark) {
        return {
          changes: [
            { from: range.from - n, to: range.from },
            { from: range.to, to: range.to + n },
          ],
          range: EditorSelection.range(range.from - n, range.to - n),
        };
      }
      return {
        changes: [
          { from: range.from, insert: mark },
          { from: range.to, insert: mark },
        ],
        range: EditorSelection.range(range.from + n, range.to + n),
      };
    });
    dispatch(state.update(change, { scrollIntoView: true, userEvent: 'input' }));
    return true;
  };
}

function events(o: EditorOptions): Extension {
  return EditorView.domEventHandlers({
    mousedown(ev, view) {
      const target = ev.target as HTMLElement;
      if (target.classList.contains('lp-check')) {
        ev.preventDefault();
        const pos = view.posAtDOM(target);
        const box = view.state.sliceDoc(pos, pos + 3);
        if (/^\[[ xX]\]$/.test(box)) view.dispatch({ changes: { from: pos + 1, to: pos + 2, insert: box[1] === ' ' ? 'x' : ' ' }, userEvent: 'input' });
        return true;
      }
      const link = target.closest<HTMLElement>('.lp-link');
      if (ev.button !== 0 || !link || !view.contentDOM.contains(link)) return false;
      ev.preventDefault();
      o.onOpenLink(link.dataset['href'] ?? '', ev.ctrlKey || ev.metaKey);
      return true;
    },
    paste(ev, view) {
      if (!ev.clipboardData) return false;
      // In a code block, code is pasted exactly as it is.
      const at = syntaxTree(view.state).resolveInner(view.state.selection.main.from, -1);
      for (let n: typeof at | null = at; n; n = n.parent) if (n.name === 'FencedCode' || n.name === 'CodeBlock') return false;
      const text = o.onPaste(ev.clipboardData);
      if (text === null) return false;
      ev.preventDefault();
      view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true });
      return true;
    },
  });
}

export function createNoteEditor(o: EditorOptions): NoteEditor {
  const live = o.mode === 'live';
  const view = new EditorView({
    parent: o.parent,
    state: EditorState.create({
      doc: o.text,
      extensions: [
        o.text.includes('\r\n') ? EditorState.lineSeparator.of('\r\n') : [],
        history(),
        drawSelection(),
        // Several cursors (Ctrl+click, Cmd+click on a Mac), as in the original.
        EditorState.allowMultipleSelections.of(true),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ spellcheck: live ? 'true' : 'false', 'aria-label': live ? 'Note' : 'Markdown source' }),
        EditorView.editorAttributes.of({ class: live ? 'mn-live' : 'mn-source' }),
        markdown({ base: markdownLanguage }),
        keymap.of([
          { key: 'Mod-s', preventDefault: true, run: () => (o.onSave(), true) },
          { key: 'Mod-b', run: toggleMark('**') },
          { key: 'Mod-i', run: toggleMark('*') },
          ...defaultKeymap,
          ...historyKeymap,
          indentWithTab,
        ]),
        live ? [blocks(o.render), drawing, fileEmbeds(o.render)] : [],
        fileDrops(o.onFiles),
        wikilinks({ notes: o.notes, notePath: o.notePath, open: o.onOpenWikilink }, live),
        events(o),
        EditorView.updateListener.of((u) => {
          if (u.docChanged && !u.transactions.some((t) => t.annotation(FromFile))) o.onChange(u.state.sliceDoc());
        }),
      ],
    }),
  });

  // In Live mode the cursor starts below the frontmatter, at the note's own text.
  if (live) view.dispatch({ selection: { anchor: firstEditable(view.state) } });

  return {
    setText(text) {
      const old = view.state.sliceDoc();
      if (old === text) return;
      // Replace only the part that differs, so the cursor and scroll stay put.
      const sep = view.state.lineBreak;
      const [a, b] = [old.split(sep).join('\n'), text.replace(/\r\n/g, '\n')];
      let from = 0;
      while (from < a.length && from < b.length && a[from] === b[from]) from++;
      let end = 0;
      while (end < a.length - from && end < b.length - from && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
      view.dispatch({
        changes: { from, to: a.length - end, insert: view.state.toText(b.slice(from, b.length - end).split('\n').join(sep)) },
        annotations: [FromFile.of(true), Transaction.addToHistory.of(false)],
      });
    },
    insert(text) {
      // On a line of its own, so that pictures one after another don't run together.
      const { from } = view.state.selection.main;
      const sep = view.state.lineBreak;
      const start = from > view.state.doc.lineAt(from).from ? sep : '';
      view.dispatch(view.state.replaceSelection(start + text.split('\n').join(sep)), { userEvent: 'input', scrollIntoView: true });
    },
    redraw: () => view.dispatch({ effects: redrawFiles.of(null) }),
    goTo(pos) {
      const at = Math.min(Math.max(pos, 0), view.state.doc.length);
      view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: 'start', yMargin: 40 }) });
    },
    focus: () => view.focus(),
    destroy: () => view.destroy(),
  };
}
