/**
 * Whether Ctrl+Z / Ctrl+Y (with nothing typed in) is for this note's versions: only when the key
 * went to the note itself or to nothing in particular (the page), never to a field, a button, a
 * menu, or while a dialog, menu or the History panel is open.
 */
export function stepKeyFor(target: EventTarget | null, notePage: Element | null, doc: Document, panelOpen: boolean): boolean {
  if (panelOpen) return false;
  // Open ones only: some lists stay in the page, hidden, while closed (the find box's, say).
  const open = Array.from(doc.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'));
  if (open.some((e) => !e.closest('[hidden]') && (typeof e.checkVisibility !== 'function' || e.checkVisibility()))) return false;
  const el = target as Element | null;
  if (!el || el === doc.body || el === doc.documentElement) return true;
  if (el.closest?.('input, textarea, select, button, a, [contenteditable="true"], .cm-editor, [role="menu"], [role="menuitem"]')) return false;
  return !!notePage && notePage.contains(el);
}
