import { bringInOlderSettings, rewriteOldLink } from './older-browser';

/**
 * Run before the rest of the app (the first import in main.ts): an older install's note link
 * becomes this app's address, and its settings in this browser are brought over (older-browser.ts),
 * before anything reads either.
 */
if (typeof window !== 'undefined') {
  const next = rewriteOldLink(window.location);
  if (next !== null) window.history.replaceState(window.history.state, '', next);
  try {
    bringInOlderSettings(window.localStorage);
  } catch {
    // Storage turned off or full: the defaults, as before.
  }
}
