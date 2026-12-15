/**
 * Where a link in a note leads: a web page (opened in a new tab), another note in the notebook
 * (opened here), or nowhere the app can follow. Note links are Markdown links to a `.md` file,
 * relative to the note they are in: `[Soup](../Recipes/Tomato%20soup.md)`.
 */
export type LinkTarget = { kind: 'web'; url: string } | { kind: 'note'; path: string } | { kind: 'none' };

export function linkTarget(href: string, fromNote: string): LinkTarget {
  const raw = href.trim().replace(/^<|>$/g, '');
  if (/^(https?:|mailto:)/i.test(raw)) return { kind: 'web', url: raw };
  if (/^www\./i.test(raw)) return { kind: 'web', url: `https://${raw}` };
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('#')) return { kind: 'none' };
  const file = raw.split('#')[0]!.split('?')[0]!;
  let decoded: string;
  try {
    decoded = decodeURIComponent(file);
  } catch {
    decoded = file;
  }
  if (!/\.md$/i.test(decoded)) return { kind: 'none' };
  // From the notebook's top when it starts with /, otherwise from the note's own folder.
  const parts = decoded.startsWith('/') ? [] : fromNote.split('/').slice(0, -1);
  for (const part of decoded.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return { kind: 'none' };
      parts.pop();
    } else parts.push(part);
  }
  return parts.length ? { kind: 'note', path: parts.join('/') } : { kind: 'none' };
}
