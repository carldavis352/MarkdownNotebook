import DOMPurify, { type DOMPurify as DOMPurifyInstance } from 'dompurify';
import { Marked, type Renderer, type Tokens } from 'marked';
import type { FileIndex } from '../files/files';
import type { NoteIndex } from '../links/wikilinks';
import { embedExtension, showFiles } from './embeds';
import { highlightCode } from './highlight';
import { highlightExtension } from './highlight-mark';
import { PictureMarks, pictureSizeExtension, sizedImage } from './picture-size';
import { showWikilinks, wikilinkExtension } from './wikilinks-render';
import { showVideos, youTubeId } from './youtube';

/** Where a note is, and the notebook's files and notes, for what its links and embeds name. */
export interface RenderContext {
  note: string;
  files?: FileIndex;
  notes?: NoteIndex;
}
import { splitFrontmatter } from './tasks';

/**
 * Markdown to HTML for the preview, and for the pieces the live editor draws (tables, code
 * blocks). Everything goes through DOMPurify: a note may hold HTML copied from anywhere, and none
 * of it may run script in the app's page, restyle the page, or load anything from another site.
 *
 * Once sanitized, the HTML is changed only as DOM nodes (never by editing the text with regular
 * expressions), and anything the app adds takes text through `textContent`. Edited markup can
 * turn into new elements when the browser reads it back.
 */

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** A language name after a code fence (`ts`, `c++`, `objective-c`). Anything else is ignored. */
const LANGUAGE = /^[\w+#.-]{1,30}$/;
/** A code block's label: a language name, or highlight.js's own name for it ("HTML, XML"). */
const LABEL = /^[\w+#., -]{1,30}$/;

/** Fenced code, coloured when its language is one we have, and labelled with it. */
function code({ text, lang, escaped }: Tokens.Code): string {
  const first = (lang ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  const name = LANGUAGE.test(first) ? first : '';
  const hit = escaped ? null : highlightCode(text, name);
  const label = hit?.label ?? name;
  const body = hit ? hit.html : escaped ? text : escapeHtml(text);
  return `<pre${label ? ` data-lang="${escapeHtml(label)}"` : ''}><code class="hljs${name ? ` language-${escapeHtml(name)}` : ''}">${body}</code></pre>\n`;
}

/**
 * A task's checkbox. marked's own is `disabled`, which fires no click events; this one is live,
 * and stamped so its position can be filled in once the whole note is rendered. The stamp changes
 * with every render, so HTML written in a note can't pass itself off as a task.
 */
let stamp = '';
const checkbox = ({ checked }: Tokens.Checkbox): string => `<input type="checkbox" data-task="${stamp}"${checked ? ' checked' : ''}> `;

/**
 * `![](a YouTube link)` is not a picture: it is written as a link, which becomes a player below,
 * captioned "Watch on YouTube" as a bare link is (its alt text is not a caption). A picture with a
 * size (`{width=320}`, see picture-size.ts) gets it as its width; any other is drawn the usual way
 * (`false`).
 */
function image(this: Renderer, token: Tokens.Image): string | false {
  const mark = pictures.mark(token.raw);
  return youTubeId(token.href) ? `<a href="${escapeHtml(token.href)}"></a>` : sizedImage(this, token, mark);
}

/** Where each picture is written in the Markdown being drawn (see picture-size.ts). */
const pictures = new PictureMarks();

const marked = new Marked({
  gfm: true,
  breaks: true,
  renderer: { code, checkbox, image },
  extensions: [embedExtension(() => stamp, (raw) => pictures.mark(raw)), pictureSizeExtension, wikilinkExtension(() => stamp), highlightExtension()],
});

/**
 * Whether a picture or media address stays on this page's own server: a path in the notebook
 * (`attachments/seed-tray.svg`) or a `data:` URL. Anything with a scheme (`https:`) or a host
 * (`//example.com`) would tell another server that, and when, the note was opened.
 */
export function isLocalSource(value: string): boolean {
  // As a browser reads a URL: leading spaces and controls go, and tabs and newlines anywhere.
  const url = value.replace(/^[\u0000-\u0020]+/, '').replace(/[\t\n\r]/g, '');
  if (/^data:/i.test(url)) return true;
  if (/^[\\/]{2}/.test(url)) return false;
  return !/^[a-z][a-z0-9+.-]*:/i.test(url);
}

/** Attributes that make the browser fetch something; `href` counts except on a link. */
function fetches(element: Element, attribute: string): boolean {
  if (attribute === 'src' || attribute === 'poster' || attribute === 'srcset') return true;
  const tag = element.nodeName.toLowerCase();
  return (attribute === 'href' || attribute === 'xlink:href') && tag !== 'a' && tag !== 'area';
}

/**
 * A value as CSS reads it: escapes decoded (`\\75 rl(` is `url(`) and comments removed, so a
 * function name can't be hidden from the check below.
 */
export function cssText(value: string): string {
  return value
    // CSS reads CR LF, CR and form feed as one newline before anything else.
    .replace(/\r\n?|\f/g, '\n')
    .replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '')
    .replace(/\\([0-9a-f]{1,6})[ \t\n\r\f]?/gi, (_m, hex: string) => {
      const code = parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
    })
    .replace(/\\(.)/g, '$1');
}

/** Whether a value names something to fetch with url(…) or image-set(…); only url(#id) in the page may stay. */
export function fetchesUrl(value: string): boolean {
  const css = cssText(value);
  if (!/url\s*\(|image(?:-set)?\s*\(|src\s*\(/i.test(css)) return false;
  return !/^\s*url\s*\(\s*['"]?#[^)'"]*['"]?\s*\)\s*$/i.test(css);
}

/** Attributes that make a browser fetch whatever their element, and that notes never need. */
const FETCHING_EXTRA = new Set(['background', 'lowsrc', 'dynsrc', 'longdesc', 'ping', 'action', 'formaction', 'codebase', 'archive', 'manifest', 'profile']);

let purifier: DOMPurifyInstance | null = null;

/** A DOMPurify of our own, so its rules don't change anyone else's. Made on first use. */
function sanitizer(): DOMPurifyInstance {
  if (purifier) return purifier;
  purifier = DOMPurify(window);
  purifier.addHook('uponSanitizeAttribute', (node, data) => {
    // srcset lists several addresses; pictures in notes don't need it.
    if (fetches(node, data.attrName) && (data.attrName === 'srcset' || !isLocalSource(data.attrValue))) data.keepAttr = false;
    // Old attributes that still fetch (`<table background>`), and SVG paint and filter values like
    // fill="url(https://…)": only a reference inside the page itself, url(#id), may stay.
    if (FETCHING_EXTRA.has(data.attrName)) data.keepAttr = false;
    else if (fetchesUrl(data.attrValue)) data.keepAttr = false;
  });
  return purifier;
}

/** Number the checkboxes in order, so the Nth box on screen is the Nth task `toggleTask` finds. */
function numberTasks(root: DocumentFragment): void {
  let i = 0;
  for (const el of Array.from(root.querySelectorAll('[data-task]'))) {
    if (el.nodeName === 'INPUT' && el.getAttribute('data-task') === stamp) el.setAttribute('data-task', String(i++));
    else el.removeAttribute('data-task');
  }
}

/**
 * Each picture marked drew gets `data-src-at`, where its Markdown starts in the text, when that is
 * certain (see `PictureMarks`); a block card sizes it there. A mark the note wrote itself, or one
 * without a place, is dropped.
 */
function placePictures(root: DocumentFragment, places: Map<string, number>): void {
  for (const el of Array.from(root.querySelectorAll('[data-pic]'))) {
    const at = el.nodeName === 'IMG' ? places.get(el.getAttribute('data-pic') ?? '') : undefined;
    el.removeAttribute('data-pic');
    if (at !== undefined) el.setAttribute('data-src-at', String(at));
  }
}

/** Links to other sites open in a new tab, without telling them which page they came from. */
function externalLinks(root: DocumentFragment): void {
  for (const a of Array.from(root.querySelectorAll('a'))) {
    if (/^https?:/i.test((a.getAttribute('href') ?? '').trim())) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    } else {
      a.removeAttribute('target');
    }
  }
}

/**
 * A bar above each code block with its language and a Copy button. Added after sanitizing: a note
 * itself must never be able to make a button. The bar sits beside the `<pre>`, not inside it, so
 * selecting the code by hand doesn't pick up the word "Copy".
 */
function decorateCodeBlocks(root: DocumentFragment): void {
  const doc = document;
  for (const pre of Array.from(root.querySelectorAll('pre'))) {
    const lang = pre.getAttribute('data-lang') ?? '';
    const label = LABEL.test(lang) ? lang : '';
    if (!label) pre.removeAttribute('data-lang');
    const block = doc.createElement('div');
    block.className = 'code-block';
    const bar = doc.createElement('div');
    bar.className = 'code-bar';
    const name = doc.createElement('span');
    if (label) {
      name.className = 'code-lang';
      name.textContent = label;
    }
    const copy = doc.createElement('button');
    copy.type = 'button';
    copy.className = 'code-copy';
    copy.setAttribute('data-code-copy', '');
    copy.textContent = 'Copy';
    bar.append(name, copy);
    pre.before(block);
    block.append(bar, pre);
  }
}

/**
 * Markdown (no frontmatter) as safe HTML. With a context (the note's path, the notebook's files and
 * notes), pictures, recordings and embeds point at the files the note means (see embeds.ts), and
 * `[[wikilinks]]` lead to the notes they name (see wikilinks-render.ts).
 */
export function renderMarkdown(markdown: string, ctx?: RenderContext): string {
  stamp = `t${Math.random().toString(36).slice(2)}`;
  pictures.start(stamp);
  const raw = marked.parse(markdown, { async: false });
  const clean = sanitizer().sanitize(raw, {
    // `data-task` is a checkbox's number and `data-lang` a code block's language; the app writes
    // both, and reads them back only as a number and a label. No other data-* attribute is kept,
    // so a note can't pose as one of the app's own controls (`data-code-copy`).
    // `data-embed` marks an `![[embed]]` and `data-wikilink` a [[wikilink]], with the same stamp as a task.
    // `data-fs` sizes text (`<span data-fs="1.3em">`, written by a block card's A+ and A-): only
    // the stylesheet reads it, for the values it lists.
    // `data-pic` marks a picture marked drew, with the same stamp, for where it is written (`placePictures`).
    ADD_ATTR: ['data-task', 'data-lang', 'data-embed', 'data-wikilink', 'data-fs', 'data-pic'],
    ALLOW_DATA_ATTR: false,
    ADD_TAGS: ['mark', 'u'],
    FORBID_TAGS: ['style', 'form', 'textarea', 'select', 'button'],
    // A note's own styles could cover the page with a look-alike of the app.
    FORBID_ATTR: ['style'],
    RETURN_DOM_FRAGMENT: true,
  });
  if (!clean) return ''; // DOMPurify can't run here: show nothing rather than unsanitized HTML
  numberTasks(clean);
  placePictures(clean, pictures.places(markdown));
  showFiles(clean, stamp, ctx?.files ? { note: ctx.note, files: ctx.files } : undefined);
  showWikilinks(clean, stamp, ctx?.notes ? { note: ctx.note, notes: ctx.notes } : undefined);
  externalLinks(clean);
  showVideos(clean);
  decorateCodeBlocks(clean);
  const out = document.createElement('div');
  out.append(clean);
  return out.innerHTML;
}

/** A whole note for the preview, without its frontmatter: the properties panel above it shows that. */
export function renderNote(text: string, ctx?: RenderContext): string {
  return renderMarkdown(splitFrontmatter(text).body, ctx);
}
