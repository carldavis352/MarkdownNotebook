import { syntaxTree } from '@codemirror/language';
import { StateEffect, type EditorState, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { WIDTH_SUFFIX } from '../markdown/picture-size';
import { youTubeId } from '../markdown/youtube';
import { frontmatterEnd } from './frontmatter';

/**
 * Files in Live mode: a picture link (`![](…)`, with any `{width=N}` after it) or an embed
 * (`![[photo.png|300]]`) is drawn as the picture or player it stands for. With the cursor on its
 * line, its Markdown shows to be edited and the picture stays drawn after it, as in the original.
 * A link to a YouTube video alone on its line (`https://youtu.be/…` or `[Pruning](https://youtu.be/…)`)
 * is a player that loads when clicked (see markdown/youtube.ts), until the cursor comes onto its
 * line. And files dropped or pasted into the editor are handed on, to be attached.
 */

/** Tells the editor that the notebook's files changed, so pictures are looked up again. */
export const redrawFiles = StateEffect.define<null>();

class FileWidget extends WidgetType {
  constructor(private readonly html: string) {
    super();
  }
  override eq(other: FileWidget): boolean {
    return other.html === this.html;
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'lp-rendered lp-embed markdown-body';
    // From render(), which sanitizes it.
    el.innerHTML = this.html;
    return el;
  }
  /** Players and links take their own clicks; a click on a picture puts the cursor there. */
  override ignoreEvent(ev: Event): boolean {
    return !!(ev.target as HTMLElement | null)?.closest?.('a, audio, video, button, iframe');
  }
}

/** An embed of a file on one line. The class stops at brackets, so a scan is linear. */
const EMBED = /!\[\[([^[\]\n|#]{1,500})(?:[|#][^[\]\n]{0,400})?\]\]/g;
const FILE_TARGET = /\.(?!md$)[a-z0-9]{1,8}$/i;
/** A Markdown link alone on a line, `[text](address)`; the classes stop at brackets, so it is linear. */
const LINK_LINE = /^\[[^[\]\n]{0,500}\]\([^()\s]{1,2000}\)$/;

/** Whether a line, spaces aside, is only a link to a YouTube video. */
export function isVideoLine(text: string): boolean {
  if (text.length > 2600) return false;
  if (youTubeId(text) && !/\s/.test(text)) return true;
  return LINK_LINE.test(text) && youTubeId(text.slice(text.indexOf('](') + 2, -1)) !== null;
}

function inCode(state: EditorState, pos: number): boolean {
  for (let n: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent) {
    if (n.name === 'InlineCode' || n.name === 'FencedCode' || n.name === 'CodeBlock') return true;
  }
  return false;
}

function draw(view: EditorView, render: (markdown: string) => string, cache: Map<string, string>): DecorationSet {
  const { state } = view;
  const out: Range<Decoration>[] = [];
  const fmEnd = frontmatterEnd(state);
  const lineTouched = (from: number, to: number): boolean => {
    const [a, b] = [state.doc.lineAt(from).from, state.doc.lineAt(to).to];
    return view.hasFocus && state.selection.ranges.some((r) => r.from <= b && r.to >= a);
  };
  const widget = (from: number, to: number, after: boolean): void => {
    const markdown = state.sliceDoc(from, to);
    let html = cache.get(markdown);
    if (html === undefined) {
      html = render(markdown);
      cache.set(markdown, html);
    }
    // Being edited: the Markdown shows, and the picture after it.
    if (after) out.push(Decoration.widget({ widget: new FileWidget(html), side: 1 }).range(to));
    else out.push(Decoration.replace({ widget: new FileWidget(html) }).range(from, to));
  };

  for (const { from, to } of view.visibleRanges) {
    /** Where each one is, and whether it stays drawn while its line is being edited (pictures do). */
    const found: [number, number, boolean][] = [];
    syntaxTree(state).iterate({
      from,
      to,
      enter: (node) => {
        if (node.from < fmEnd && node.name !== 'Document') return false;
        if (node.name === 'FencedCode' || node.name === 'CodeBlock' || node.name === 'InlineCode' || node.name === 'Table') return false;
        if (node.name !== 'Image') return;
        // `{width=320}` after it is its size, and part of it.
        const size = WIDTH_SUFFIX.exec(state.sliceDoc(node.to, node.to + 16))?.[0] ?? '';
        found.push([node.from, node.to + size.length, true]);
        return false;
      },
    });
    for (let pos = Math.max(from, fmEnd); pos <= to; ) {
      const line = state.doc.lineAt(pos);
      for (const m of line.text.matchAll(EMBED)) {
        const at = line.from + m.index;
        if (FILE_TARGET.test(m[1]!.trim()) && !inCode(state, at)) found.push([at, at + m[0].length, true]);
      }
      const text = line.text.trim();
      if (text && !text.startsWith('!') && isVideoLine(text)) {
        const at = line.from + line.text.indexOf(text);
        if (!inCode(state, at)) found.push([at, at + text.length, false]);
      }
      pos = line.to + 1;
    }
    for (const [a, b, keep] of found.sort((x, y) => x[0] - y[0])) {
      if (state.doc.lineAt(a).number !== state.doc.lineAt(b).number) continue;
      const touched = lineTouched(a, b);
      if (!touched || keep) widget(a, b, touched);
    }
  }
  return Decoration.set(out, true);
}

/** Pictures and players in place of their Markdown, drawn by `render` (the preview's renderer). */
export function fileEmbeds(render: (markdown: string) => string): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private cache = new Map<string, string>();
      constructor(view: EditorView) {
        this.decorations = draw(view, render, this.cache);
      }
      update(u: ViewUpdate): void {
        if (u.transactions.some((t) => t.effects.some((e) => e.is(redrawFiles)))) this.cache.clear();
        // Only what is on screen is kept.
        if (this.cache.size > 200) this.cache.clear();
        this.decorations = draw(u.view, render, this.cache);
      }
    },
    { decorations: (p) => p.decorations },
  );
}

/** The files on a clipboard: `files`, or, from some sources, only its items. */
export function clipboardFiles(data: DataTransfer): File[] {
  const direct = Array.from(data.files ?? []);
  if (direct.length) return direct;
  return Array.from(data.items ?? [])
    .filter((item) => item.kind === 'file')
    .map((item) => item.getAsFile())
    .filter((f): f is File => f !== null);
}

/**
 * Files dropped on the editor (the cursor follows the pointer, to show where they will go), or a
 * picture pasted on its own (a screenshot, not text that brings a picture of itself along).
 */
export function fileDrops(onFiles: (files: File[]) => void): Extension {
  return EditorView.domEventHandlers({
    dragover(ev, view) {
      if (!ev.dataTransfer?.types.includes('Files')) return false;
      ev.preventDefault();
      const pos = view.posAtCoords({ x: ev.clientX, y: ev.clientY });
      if (pos !== null && pos !== view.state.selection.main.head) view.dispatch({ selection: { anchor: pos } });
      return true;
    },
    drop(ev) {
      const files = Array.from(ev.dataTransfer?.files ?? []);
      if (!files.length) return false;
      ev.preventDefault();
      onFiles(files);
      return true;
    },
    paste(ev) {
      if (!ev.clipboardData) return false;
      const files = clipboardFiles(ev.clipboardData);
      if (!files.length || ev.clipboardData.getData('text/plain')) return false;
      ev.preventDefault();
      onFiles(files);
      return true;
    },
  });
}
