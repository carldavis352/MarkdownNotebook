/**
 * Smart paste: rich text copied from a web page, Word or Google Docs arrives as Markdown (headings,
 * lists, bold, underline, links, tables, code) instead of losing its shape. Plain text gets a light
 * tidy: bullet characters (and Word's `o` sub-bullet) become `- `, and `1)` or `1.  ` becomes `1. `.
 */
import DOMPurify from 'dompurify';

const BLOCKS = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'BLOCKQUOTE', 'PRE', 'TABLE', 'HR']);

const squash = (s: string): string => s.replace(/[ \t\r\n]+/g, ' ');

/** Wrap the text but not the spaces around it, so `a <b>b </b>c` stays `a **b** c`. */
function wrapCore(text: string, wrap: (core: string) => string): string {
  const core = text.trim();
  if (!core) return text;
  return (text.match(/^\s*/)?.[0] ?? '') + wrap(core) + (text.match(/\s*$/)?.[0] ?? '');
}

function inline(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const el = node as Element;
  const inner = (): string => Array.from(el.childNodes).map(inline).join('');
  switch (el.tagName) {
    case 'BR':
      return '\n';
    case 'STRONG':
    case 'B':
      return wrapCore(inner(), (t) => `**${t}**`);
    case 'EM':
    case 'I':
      return wrapCore(inner(), (t) => `*${t}*`);
    case 'U':
      // Markdown has no underline; the note view shows `<u>`, as it did in the original app.
      return wrapCore(inner(), (t) => `<u>${t}</u>`);
    case 'S':
    case 'STRIKE':
    case 'DEL':
      return wrapCore(inner(), (t) => `~~${t}~~`);
    case 'CODE': {
      const t = inner();
      return t ? `\`${t.replace(/`/g, '')}\`` : '';
    }
    case 'A': {
      const href = el.getAttribute('href') ?? '';
      const t = inner().trim() || href;
      return /^(https?:|mailto:)/i.test(href) ? `[${t}](${href})` : t;
    }
    case 'IMG': {
      const src = el.getAttribute('src') ?? '';
      const alt = el.getAttribute('alt') ?? '';
      // A pasted picture's data: URL would be megabytes of text in the note; keep its description.
      return /^https?:/i.test(src) ? `![${alt}](${src})` : alt;
    }
    case 'SPAN':
    case 'FONT': {
      // Google Docs marks bold and italic with styles rather than tags.
      const style = (el.getAttribute('style') ?? '').toLowerCase();
      let t = inner();
      if (/font-weight\s*:\s*(bold|[6-9]00)/.test(style)) t = wrapCore(t, (c) => `**${c}**`);
      if (/font-style\s*:\s*italic/.test(style)) t = wrapCore(t, (c) => `*${c}*`);
      return t;
    }
    default:
      return inner();
  }
}

const inlineText = (el: Element): string => squash(inline(el)).trim();

function list(el: Element, ordered: boolean, depth: number): string {
  const lines: string[] = [];
  let n = 1;
  for (const li of Array.from(el.children)) {
    if (li.tagName !== 'LI') continue;
    let text = '';
    let box = '';
    const nested: string[] = [];
    for (const child of Array.from(li.childNodes)) {
      const tag = child.nodeType === Node.ELEMENT_NODE ? (child as Element).tagName : '';
      if (tag === 'UL' || tag === 'OL') nested.push(list(child as Element, tag === 'OL', depth + 1));
      else if (tag === 'INPUT' && (child as Element).getAttribute('type') === 'checkbox') box = (child as Element).hasAttribute('checked') ? '[x] ' : '[ ] ';
      else text += inline(child);
    }
    lines.push(`${'  '.repeat(depth)}${ordered ? `${n++}.` : '-'} ${box}${squash(text).trim()}`, ...nested);
  }
  return lines.join('\n');
}

function table(el: Element): string {
  const rows = Array.from(el.querySelectorAll('tr'))
    .map((tr) => Array.from(tr.children).filter((c) => c.tagName === 'TD' || c.tagName === 'TH').map((c) => inlineText(c).replace(/\|/g, '\\|') || ' '))
    .filter((r) => r.length);
  if (!rows.length) return '';
  const width = Math.max(...rows.map((r) => r.length));
  const pad = (r: string[]): string[] => [...r, ...Array<string>(width - r.length).fill(' ')];
  const head = pad(rows[0]!);
  return [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.slice(1).map((r) => `| ${pad(r).join(' | ')} |`)].join('\n');
}

function block(el: Element): string {
  const tag = el.tagName;
  if (/^H[1-6]$/.test(tag)) return `${'#'.repeat(Number(tag[1]))} ${inlineText(el)}`;
  switch (tag) {
    case 'UL':
    case 'OL':
      return list(el, tag === 'OL', 0);
    case 'BLOCKQUOTE':
      return container(el)
        .split('\n')
        .map((l) => (l ? `> ${l}` : '>'))
        .join('\n');
    case 'PRE':
      return `\`\`\`\n${(el.textContent ?? '').replace(/\n$/, '')}\n\`\`\``;
    case 'TABLE':
      return table(el);
    case 'HR':
      return '---';
    case 'DIV':
    case 'SECTION':
    case 'ARTICLE':
      return container(el);
    default:
      return inlineText(el);
  }
}

/**
 * Word puts a list on the clipboard as paragraphs, not `<ul>`/`<ol>`: each is styled
 * `mso-list:l0 level2 …`, and its bullet or number is text in a span styled `mso-list:Ignore`.
 * Such a paragraph's level, or null for any other element.
 */
function wordListLevel(el: Element): number | null {
  if (el.tagName !== 'P') return null;
  const level = /mso-list:\s*l\d+ level(\d+)/i.exec(el.getAttribute('style') ?? '');
  return level ? Math.max(1, Math.min(Number(level[1]), 9)) : null;
}

/** A paragraph of a Word list as a Markdown list item: its bullet or number becomes `- ` or `1. `. */
function wordListItem(el: Element, level: number): string {
  const item = el.cloneNode(true) as Element;
  let mark = '';
  for (const span of Array.from(item.querySelectorAll('span'))) {
    if (!item.contains(span) || !/mso-list:\s*ignore/i.test(span.getAttribute('style') ?? '')) continue;
    mark ||= (span.textContent ?? '').trim();
    span.remove();
  }
  const number = /^(\d+)[.)]$/.exec(mark);
  return `${'  '.repeat(level - 1)}${number ? `${number[1]}.` : '-'} ${inlineText(item)}`;
}

/** Block elements become paragraphs of their own; loose inline text between them is grouped. */
function container(el: Node): string {
  const out: string[] = [];
  let run = '';
  let inWordList = false;
  const flush = (): void => {
    const t = squash(run).trim();
    if (t) out.push(t);
    if (t) inWordList = false;
    run = '';
  };
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === Node.ELEMENT_NODE && BLOCKS.has((node as Element).tagName)) {
      flush();
      const level = wordListLevel(node as Element);
      const b = level === null ? block(node as Element) : wordListItem(node as Element, level);
      if (!b.trim()) continue;
      // The items of one Word list stay together, one to a line.
      if (level !== null && inWordList) out[out.length - 1] += `\n${b}`;
      else out.push(b);
      inWordList = level !== null;
    } else run += inline(node);
  }
  flush();
  return out.join('\n\n');
}

export function htmlToMarkdown(html: string): string {
  // Only read, never shown, but sanitized first all the same: the clipboard is anyone's HTML.
  const body = DOMPurify(window).sanitize(html, { RETURN_DOM: true, FORBID_TAGS: ['style'] }) as HTMLElement | null;
  if (!body) return ''; // DOMPurify can't run here
  body.querySelectorAll('style, script, meta, title, head').forEach((n) => n.remove());
  return container(body).replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * `fromWord`: the clipboard's HTML is Word's (its lists are marked `MsoList`, its styles `mso-`).
 * Word writes a sub-item's bullet as the letter `o`, so a line starting `o ` is one only when it is
 * indented under another item, or came from Word: anywhere else it is a word ("o dear").
 */
export function tidyPlainText(text: string, fromWord = false): string {
  return text
    .split(/\r?\n/)
    .map((line) => {
      const bullet = /^(\s*)[•◦▪▫‣·∙]\s+(.*)$/s.exec(line);
      if (bullet) return `${bullet[1]}- ${bullet[2]}`;
      const sub = /^(\s*)o[ \t]+(.*)$/s.exec(line);
      if (sub && (fromWord || sub[1]!.length > 0)) return `${sub[1]}- ${sub[2]}`;
      const numbered = /^(\s*)(\d+)[.)]\s+(.*)$/s.exec(line);
      return numbered ? `${numbered[1]}${numbered[2]}. ${numbered[3]}` : line;
    })
    .join('\n');
}

/** HTML with some shape worth keeping. */
const STRUCTURE = /<(h[1-6]|ul|ol|table|strong|b|em|i|u|a|blockquote|s|del|strike)[\s>]|font-weight\s*:\s*(bold|[6-9]00)|font-style\s*:\s*italic/i;

/**
 * What to paste for clipboard contents, or null to let the editor paste the plain text as usual.
 * HTML with no shape of its own, or copied from a code editor (which colours code with HTML but
 * relies on exact spaces), is pasted as its plain text.
 */
export function pasteAsMarkdown(html: string, text: string): string | null {
  const rich = html.trim() && STRUCTURE.test(html) && !/white-space\s*:\s*pre/i.test(html);
  const md = rich ? htmlToMarkdown(html) : '';
  const result = md || tidyPlainText(text, /MsoList|mso-/i.test(html));
  return result && result !== text ? result : null;
}

/** Pasted Markdown that only works at the start of a line: a list, heading, quote, table or code. */
const LINE_START = /^(?:[-*+] |\d+[.)] |#{1,6} |> |\||```)/;

/**
 * Pasted Markdown as it goes in after `before` (the text up to the cursor): anything that has to
 * start a line, or runs over several, starts a new one, or a list pasted mid-sentence would not be
 * a list.
 */
export function onItsOwnLine(md: string, before: string): string {
  const atLineStart = before === '' || before.endsWith('\n');
  return !atLineStart && (md.includes('\n') || LINE_START.test(md)) ? `\n${md}` : md;
}

/**
 * The files on a clipboard: `files`, or, from some sources (a photo copied on a phone), only its
 * items. When there is one it is what gets pasted, even with text beside it: that text is often a
 * placeholder such as `<img src="blob:…">`, a link that dies with the tab.
 */
export function clipboardFiles(data: DataTransfer): File[] {
  const direct = Array.from(data.files ?? []);
  if (direct.length) return direct;
  return Array.from(data.items ?? [])
    .filter((item) => item.kind === 'file')
    .map((item) => item.getAsFile())
    .filter((f): f is File => f !== null);
}
