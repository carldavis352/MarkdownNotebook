/**
 * The address of a note in this app (`?note=Folder/Note.md`), with the path encoded so that
 * characters such as `&`, `#`, `%` or `?` in a note's name can't change what the link opens.
 * Slashes and spaces stay readable (`/` and `+`); `new URLSearchParams(...).get('note')` reads it back.
 */
export function noteHref(path: string): string {
  return `?note=${encodeURIComponent(path).replace(/%2F/g, '/').replace(/%20/g, '+')}`;
}
