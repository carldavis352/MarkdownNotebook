import { notebookQuery } from './api/notebooks';

/**
 * The address of a note in this app (`?note=Folder/Note.md`), with the path encoded so that
 * characters such as `&`, `#`, `%` or `?` in a note's name can't change what the link opens.
 * Slashes and spaces stay readable (`/` and `+`); `new URLSearchParams(...).get('note')` reads it back.
 * Any other file in the notebook (a PDF, a picture) is `?file=attachments/Seed+list.pdf`. In a
 * notebook other than config.json's, the address starts with it: `?notebook=acme-co&note=…`.
 */
export function noteHref(path: string): string {
  const key = /\.md$/i.test(path) ? 'note' : 'file';
  return `${notebookQuery()}${key}=${encodeURIComponent(path).replace(/%2F/g, '/').replace(/%20/g, '+')}`;
}

/** What the address says is open: `?note=` or `?file=`. */
export function openFromSearch(search: string): string | null {
  const params = new URLSearchParams(search);
  return params.get('note') ?? params.get('file');
}

/**
 * `?find=1` (the installed app's "Find" shortcut) asks for the find-or-create box. The address
 * without it, so a reload doesn't ask again; null when it doesn't ask.
 */
export function takeFind(href: string): string | null {
  const url = new URL(href);
  if (!url.searchParams.has('find')) return null;
  url.searchParams.delete('find');
  return url.pathname + url.search + url.hash;
}
