/** A click that asks for a new tab: with Ctrl (Cmd on a Mac), or with the middle button. */
export function wantsNewTab(ev: MouseEvent | KeyboardEvent): boolean {
  return ev.ctrlKey || ev.metaKey || ('button' in ev && ev.button === 1);
}
