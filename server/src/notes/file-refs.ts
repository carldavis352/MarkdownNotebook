/**
 * The files a note's links point at, read the way a Markdown reader reads them: link and picture
 * destinations (`![](../attachments/photo%20%281%29.png)`, `[x]: dest`), `src="…"` in HTML, and
 * Obsidian's `[[…]]` / `![[…]]`. Each destination is percent-decoded (a broken `%` sequence stays
 * as written) and found from the note's folder and from the top of the notebook.
 *
 * One pass along the text: each place is looked at a bounded number of times, so a long or
 * hostile note takes time in proportion to its length. Links in code count too: keeping a file
 * that isn't used is the harmless mistake.
 */

const MAX_TARGET = 2000;

/** `%xx` sequences decoded, character by character; one that isn't valid UTF-8 stays as written. */
export function percentDecoded(text: string): string {
  return text.replace(/(?:%[0-9a-fA-F]{2})+/g, (run) => {
    const bytes = run.match(/%[0-9a-fA-F]{2}/g)!;
    let out = '';
    for (let i = 0; i < bytes.length; ) {
      const lead = parseInt(bytes[i]!.slice(1), 16);
      const len = lead < 0x80 ? 1 : lead >= 0xf0 && lead < 0xf8 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
      try {
        out += decodeURIComponent(bytes.slice(i, i + len).join(''));
        i += len;
      } catch {
        out += bytes[i];
        i++;
      }
    }
    return out;
  });
}

/** The raw destinations and wikilink targets in a note, in no particular order. */
export function rawReferences(text: string): { target: string; wiki: boolean }[] {
  const out: { target: string; wiki: boolean }[] = [];
  const until = (start: number, stop: (c: string) => boolean): number => {
    let q = start;
    while (q < text.length && q - start < MAX_TARGET && !stop(text[q]!)) q++;
    return q;
  };
  /** A Markdown destination starting at `start`: `<dest with spaces>`, or up to a space or unbalanced `)`. */
  const dest = (start: number): number => {
    if (text[start] === '<') {
      const end = until(start + 1, (c) => c === '>' || c === '<' || c === '\n');
      if (text[end] === '>') out.push({ target: text.slice(start + 1, end), wiki: false });
      return end;
    }
    let depth = 0;
    const end = until(start, (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || (c === ')' && depth-- === 0) || (c === '(' && (depth++, false)));
    if (end > start) out.push({ target: text.slice(start, end), wiki: false });
    return end;
  };
  for (let p = text.indexOf(']('); p >= 0; p = text.indexOf('](', Math.max(p + 2, dest(p + 2))));
  // src="…": the next one is looked for after this value, so no text is read twice.
  for (let p = text.indexOf('src='); p >= 0; ) {
    const q = text[p + 4];
    const quotedValue = q === '"' || q === "'";
    const from = quotedValue ? p + 5 : p + 4;
    const end = until(from, quotedValue ? (c) => c === q || c === '\n' : (c) => c === ' ' || c === '>' || c === '\n' || c === '\t');
    out.push({ target: text.slice(from, end), wiki: false });
    p = text.indexOf('src=', Math.max(end, p + 4));
  }
  // Reference definitions, `[name]: dest`, at the start of a line.
  for (let start = 0; start < text.length; ) {
    let end = text.indexOf('\n', start);
    if (end < 0) end = text.length;
    const m = /^ {0,3}\[[^\]\n]{1,999}\]:[ \t]*/.exec(text.slice(start, Math.min(end, start + 1100)));
    if (m) dest(start + m[0].length);
    start = end + 1;
  }
  // [[target#heading|words]] and ![[…]]: the target is what comes before # or |.
  for (let p = text.indexOf('[['); p >= 0; p = text.indexOf('[[', p)) {
    const end = until(p + 2, (c) => c === ']' || c === '[' || c === '\n');
    if (text[end] === ']' && text[end + 1] === ']') {
      const inner = text.slice(p + 2, end);
      const cut = inner.search(/[#|]/);
      out.push({ target: cut < 0 ? inner : inner.slice(0, cut), wiki: true });
      p = end + 2;
    } else p = Math.max(end, p + 2);
  }
  return out;
}

/** `base` and `ref` joined, `.` and `..` worked out; null when it climbs out of the notebook. */
function joined(base: string, ref: string): string | null {
  const parts = base ? base.split('/') : [];
  for (const part of ref.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.length ? parts.join('/') : null;
}

/**
 * What a note's links could mean, in lower case: notebook paths (from the note's folder and from
 * the top) and bare file names (Obsidian also finds a file by its name alone).
 */
export function referencedPaths(text: string, notePath: string): { paths: Set<string>; names: Set<string> } {
  const folder = notePath.slice(0, Math.max(0, notePath.lastIndexOf('/')));
  const paths = new Set<string>();
  const names = new Set<string>();
  for (const { target, wiki } of rawReferences(text)) {
    let ref = target.trim();
    if (!wiki) ref = ref.split('#')[0]!.split('?')[0]!;
    ref = percentDecoded(ref).replace(/\\/g, '/').trim();
    if (!ref || /^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith('//')) continue;
    for (const p of [joined(folder, ref), joined('', ref)]) if (p) paths.add(p.toLowerCase());
    names.add(ref.slice(ref.lastIndexOf('/') + 1).toLowerCase());
  }
  return { paths, names };
}

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', lpar: '(', rpar: ')', lsqb: '[', rsqb: ']',
  lbrack: '[', rbrack: ']', num: '#', percnt: '%', sol: '/', bsol: '\\', excl: '!', plus: '+', equals: '=', comma: ',',
};

/**
 * A note's text the way a reader of it might see a file name in it: HTML character references
 * decoded (`&#40;`, `&lpar;`), backslash escapes removed (`\(`), `%xx` decoded, `\` read as `/`,
 * in lower case. One pass per step.
 */
export function normalisedText(text: string): string {
  return percentDecoded(
    text
      .replace(/&(#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z]{2,8});/g, (all, ref: string) => {
        if (ref[0] !== '#') return ENTITIES[ref.toLowerCase()] ?? all;
        const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
      })
      .replace(/\\([!-/:-@[-`{-~])/g, '$1'),
  )
    .replace(/\\/g, '/')
    .toLowerCase();
}

