/**
 * This page's own id, sent with every API request (`X-Client-Id`). The server puts it on the
 * change events it sends every page, so a page can tell its own changes from another tab's.
 */
export const CLIENT_ID: string = (() => {
  try {
    return crypto.randomUUID();
  } catch {
    // crypto.randomUUID needs a secure context: http://100.64.0.10 over Tailscale is not one.
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
})();
