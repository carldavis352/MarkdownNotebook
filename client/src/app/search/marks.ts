/**
 * Splitting a search result's text into plain and matching parts, so the template can draw the
 * matches in bold without any HTML coming from the note.
 */

export interface Part {
  text: string;
  hit: boolean;
}

/** The words and "phrases" of a query that are looked for in text (not `tag:` filters). */
export function queryTerms(query: string): string[] {
  const out: string[] = [];
  for (const m of query.toLowerCase().matchAll(/(?:tag:|#)"([^"]*)"?|"([^"]*)"?|(\S+)/g)) {
    if (m[1] !== undefined) continue; // tag:"a tag with spaces"
    const t = (m[2] ?? m[3] ?? '').trim().replace(/\s+/g, ' ');
    if (t && !/^(?:tag:|#)/.test(t) && t !== 'is:starred') out.push(t);
  }
  return out;
}

/** `text` in parts, each match of a term (in any case) a part of its own. */
export function markTerms(text: string, terms: readonly string[]): Part[] {
  const wanted = terms.filter(Boolean).sort((a, b) => b.length - a.length);
  if (wanted.length === 0 || !text) return text ? [{ text, hit: false }] : [];
  const lower = text.toLowerCase();
  const parts: Part[] = [];
  let plainFrom = 0;
  for (let at = 0; at < text.length; ) {
    const term = wanted.find((t) => lower.startsWith(t, at));
    if (!term) {
      at++;
      continue;
    }
    if (at > plainFrom) parts.push({ text: text.slice(plainFrom, at), hit: false });
    parts.push({ text: text.slice(at, at + term.length), hit: true });
    at += term.length;
    plainFrom = at;
  }
  if (plainFrom < text.length) parts.push({ text: text.slice(plainFrom), hit: false });
  return parts;
}
