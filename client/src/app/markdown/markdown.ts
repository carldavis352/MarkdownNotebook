import DOMPurify from 'dompurify';
import { Marked, type Tokens } from 'marked';
import { highlightCode } from './highlight';
import { splitFrontmatter } from './tasks';

/**
 * Markdown to HTML for the preview, and for the pieces the live editor draws (tables, code
 * blocks). Everything goes through DOMPurify: a note may hold HTML copied from anywhere, and none
 * of it may run script in the app's page.
 */

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Fenced code, coloured when its language is one we have, and labelled with it. */
function code({ text, lang, escaped }: Tokens.Code): string {
  const name = (lang ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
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

const marked = new Marked({ gfm: true, breaks: true, renderer: { code, checkbox } });

/** Number the checkboxes in order, so the Nth box on screen is the Nth task `toggleTask` finds. */
function numberTasks(html: string): string {
  let i = 0;
  return html.replace(/ data-task="([^"]*)"/g, (_all, value: string) => (value === stamp ? ` data-task="${i++}"` : ''));
}

/**
 * A bar above each code block with its language and a Copy button. Added after sanitizing: a note
 * itself must never be able to make a button. The bar sits beside the `<pre>`, not inside it, so
 * selecting the code by hand doesn't pick up the word "Copy".
 */
function decorateCodeBlocks(html: string): string {
  return html.replace(/<pre\b([^>]*)>([\s\S]*?)<\/pre>/g, (block, attrs: string) => {
    const lang = /\bdata-lang="([^"]*)"/.exec(attrs)?.[1] ?? '';
    return (
      '<div class="code-block"><div class="code-bar">' +
      (lang ? `<span class="code-lang">${lang}</span>` : '<span></span>') +
      '<button type="button" class="code-copy" data-code-copy>Copy</button></div>' +
      `${block}</div>`
    );
  });
}

/** Links to other sites open in a new tab, without telling them which page they came from. */
function externalLinks(html: string): string {
  return html.replace(/<a href="(https?:[^"]*)"/g, '<a href="$1" target="_blank" rel="noopener noreferrer"');
}

/** Markdown (no frontmatter) as safe HTML. */
export function renderMarkdown(markdown: string): string {
  stamp = `t${Math.random().toString(36).slice(2)}`;
  const raw = marked.parse(markdown, { async: false });
  const clean = DOMPurify.sanitize(raw, {
    // `data-task` is a checkbox's number and `data-lang` a code block's language; the app writes
    // both, and reads them back only as a number and a label.
    ADD_ATTR: ['data-task', 'data-lang'],
    ADD_TAGS: ['mark', 'u'],
    FORBID_TAGS: ['style', 'form', 'textarea', 'select', 'button'],
  });
  return decorateCodeBlocks(externalLinks(numberTasks(clean)));
}

/** A whole note for the preview: its frontmatter shown as written, in a box, then the rest. */
export function renderNote(text: string): string {
  const { frontmatter, body } = splitFrontmatter(text);
  const props = frontmatter
    ? `<pre class="frontmatter" aria-label="Properties">${escapeHtml(frontmatter.replace(/^---[ \t]*\r?\n|\r?\n---[ \t]*(?:\r?\n)?$/g, '').replace(/\r/g, ''))}</pre>`
    : '';
  return props + renderMarkdown(body);
}
