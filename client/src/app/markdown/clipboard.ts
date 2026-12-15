/**
 * Copy text to the clipboard. `navigator.clipboard` only exists on secure pages (https, or
 * localhost); the app may be opened at http://127.0.0.1 or another computer's address, so the old
 * `execCommand('copy')` on a hidden text box is the fallback. Resolves to whether it worked.
 */
export async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Denied (the page isn't focused, say): try the other way.
  }
  const box = document.createElement('textarea');
  box.value = text;
  box.setAttribute('readonly', '');
  box.style.cssText = 'position:fixed;top:0;left:-9999px';
  document.body.appendChild(box);
  const selection = document.getSelection();
  const kept = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
  let ok = false;
  try {
    box.select();
    box.setSelectionRange(0, text.length);
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  box.remove();
  if (selection && kept) {
    selection.removeAllRanges();
    selection.addRange(kept);
  }
  return ok;
}

/** Handle a click on a code block's Copy button, wherever the block is drawn. */
export function copyCodeBlock(target: EventTarget | null): boolean {
  const button = (target as HTMLElement | null)?.closest?.<HTMLButtonElement>('[data-code-copy]');
  if (!button) return false;
  const code = button.closest('.code-block')?.querySelector('pre code')?.textContent ?? '';
  void copyText(code).then((ok) => {
    button.textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => (button.textContent = 'Copy'), 1500);
  });
  return true;
}
