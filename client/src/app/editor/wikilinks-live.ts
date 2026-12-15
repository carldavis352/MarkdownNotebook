import { autocompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import type { EditorState, Extension, Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { findWikilinks, markdownLinkTo, NOT_IN_WIKILINK, typedLink, type NoteIndex } from '../links/wikilinks';
import { frontmatterEnd } from './hidden-frontmatter';

/**
 * `[[Wikilinks]]` in the editor. In Live mode a link reads as a link (its brackets, and the target
 * when it has words of its own, hidden) until the cursor comes onto its line; a link to a note not
 * made yet looks different. In both modes, typing `[[` offers the notebook's notes.
 */

export interface WikilinkOptions {
  notes(): NoteIndex;
  /** The note being edited, for links that have to be written as Markdown. */
  notePath(): string;
  /** A link was clicked: what was written between the brackets. */
  open(target: string, newTab: boolean): void;
}

function inCode(state: EditorState, pos: number): boolean {
  for (let n: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent) {
    if (n.name === 'InlineCode' || n.name === 'FencedCode' || n.name === 'CodeBlock') return true;
  }
  return false;
}

const hidden = Decoration.replace({});
const FILE = /\.(?!md$)[a-z0-9]{1,8}$/i;

function draw(view: EditorView, o: WikilinkOptions): DecorationSet {
  const { state } = view;
  const out: Range<Decoration>[] = [];
  const fmEnd = frontmatterEnd(state);
  const notes = o.notes();
  for (const { from, to } of view.visibleRanges) {
    for (let pos = Math.max(from, fmEnd); pos <= to; ) {
      const line = state.doc.lineAt(pos);
      pos = line.to + 1;
      const touched = view.hasFocus && state.selection.ranges.some((r) => r.from <= line.to && r.to >= line.from);
      if (touched || !line.text.includes('[[')) continue;
      for (const link of findWikilinks(line.text)) {
        // A picture or other file embedded is drawn elsewhere.
        if (link.embed && FILE.test(link.target)) continue;
        const start = line.from + link.from - (link.embed ? 1 : 0);
        const end = line.from + link.to;
        if (inCode(state, line.from + link.from)) continue;
        const inner = line.text.slice(link.from + 2, link.to - 2);
        const pipe = inner.indexOf('|');
        const shownFrom = line.from + link.from + 2 + (pipe < 0 ? 0 : pipe + 1);
        const resolved = notes.resolve(link.target) !== null;
        out.push(hidden.range(start, shownFrom));
        out.push(
          Decoration.mark({
            class: resolved ? 'lp-wikilink' : 'lp-wikilink unresolved',
            attributes: { 'data-wiki': pipe < 0 ? inner : inner.slice(0, pipe), ...(resolved ? {} : { title: 'No such note yet: click to make it' }) },
          }).range(shownFrom, end - 2),
        );
        out.push(hidden.range(end - 2, end));
      }
    }
  }
  return Decoration.set(out, true);
}

function completions(o: WikilinkOptions) {
  return (ctx: CompletionContext): CompletionResult | null => {
    const line = ctx.state.doc.lineAt(ctx.pos);
    const startAt = Math.max(line.from, ctx.pos - 200);
    const typed = typedLink(ctx.state.sliceDoc(startAt, ctx.pos));
    if (!typed || inCode(ctx.state, ctx.pos)) return null;
    const from = startAt + typed.from;
    const options: Completion[] = o.notes().suggest(typed.query).map((s) => ({
      label: s.name,
      detail: s.path.includes('/') ? s.path.slice(0, s.path.lastIndexOf('/')) : '',
      apply: (view, _c, a, b) => {
        const closed = view.state.sliceDoc(b, b + 2) === ']]';
        if (NOT_IN_WIKILINK.test(s.insert)) {
          // A name a wikilink can't hold: the `[[` typed so far becomes a Markdown link.
          const link = markdownLinkTo(o.notePath(), s.path, s.name);
          view.dispatch({ changes: { from: a - 2, to: closed ? b + 2 : b, insert: link }, selection: { anchor: a - 2 + link.length }, userEvent: 'input.complete' });
          return;
        }
        view.dispatch({
          changes: { from: a, to: b, insert: closed ? s.insert : `${s.insert}]]` },
          selection: { anchor: a + s.insert.length + 2 },
          userEvent: 'input.complete',
        });
      },
    }));
    return { from, to: ctx.pos, options, filter: false };
  };
}

/** Links drawn as links (Live mode only), clicks on them, and completing `[[`. */
export function wikilinks(o: WikilinkOptions, live: boolean): Extension {
  const drawing = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = draw(view, o);
      }
      update(u: ViewUpdate): void {
        this.decorations = draw(u.view, o);
      }
    },
    { decorations: (p) => p.decorations },
  );
  return [
    live ? drawing : [],
    autocompletion({ override: [completions(o)], icons: false }),
    EditorView.domEventHandlers({
      mousedown(ev, view) {
        const link = (ev.target as HTMLElement).closest<HTMLElement>('.lp-wikilink');
        if (ev.button !== 0 || !link || !view.contentDOM.contains(link)) return false;
        ev.preventDefault();
        o.open(link.dataset['wiki'] ?? '', ev.ctrlKey || ev.metaKey);
        return true;
      },
    }),
  ];
}
