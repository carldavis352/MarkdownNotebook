/**
 * YouTube links in notes, drawn as a player that loads only when it is clicked.
 *
 * The note keeps a plain link: nothing here is written back to the file, and no `<iframe>` in a
 * note is ever kept (DOMPurify removes them). After sanitizing, a link to a video becomes a
 * placeholder the app draws itself, built from the video's id alone. The placeholder is local: no
 * thumbnail is fetched, so opening a note tells nobody anything. Only a click on ▶ makes an
 * `<iframe>` of `https://www.youtube-nocookie.com/embed/<id>`, the one frame the app's
 * Content-Security-Policy allows; from then on YouTube's player is talking to YouTube.
 */

/** A video id: exactly 11 letters, digits, `-` or `_`. Checked again before it goes in a frame. */
export const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

const HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com']);
/** The paths that name one video: /shorts/<id>, /embed/<id>, /live/<id>, /v/<id>. */
const PATH_KINDS = new Set(['shorts', 'embed', 'live', 'v']);

/** The video a link names, or null: `watch?v=`, youtu.be, shorts, embed and live links. */
export function youTubeId(href: string): string | null {
  const text = href.trim();
  if (text.length > 2000) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);
  let id: string | null = null;
  if (host === 'youtu.be') id = parts.length === 1 ? parts[0]! : null;
  else if (HOSTS.has(host)) {
    if (parts.length === 1 && parts[0] === 'watch') id = url.searchParams.get('v');
    else if (parts.length === 2 && PATH_KINDS.has(parts[0]!)) id = parts[1]!;
  }
  return id && VIDEO_ID.test(id) ? id : null;
}

/** The player's address for a checked id. */
export function embedUrl(id: string): string {
  if (!VIDEO_ID.test(id)) throw new Error('Not a YouTube video id.');
  return `https://www.youtube-nocookie.com/embed/${id}?autoplay=1`;
}

/**
 * Turn each link to a YouTube video in sanitized HTML into a placeholder: ▶ over a plain frame, and
 * the link itself underneath, to open it on YouTube instead. Built with DOM calls, the caption as
 * text; the id is the only thing taken from the link, and only once it passed `VIDEO_ID`.
 */
export function showVideos(root: DocumentFragment | Element): void {
  const doc = document;
  let found = false;
  // Only links that could be to YouTube: a note full of other links costs next to nothing.
  for (const a of Array.from(root.querySelectorAll('a[href*="youtu" i]'))) {
    const href = a.getAttribute('href') ?? '';
    if (a.closest('.yt-embed, pre, code')) continue;
    const id = youTubeId(href);
    if (!id) continue;
    const caption = (a.textContent ?? '').trim();
    const label = caption && caption !== href.trim() ? caption : '';

    const embed = doc.createElement('span');
    embed.className = 'yt-embed';
    embed.setAttribute('data-yt', id);

    const play = doc.createElement('button');
    play.type = 'button';
    play.className = 'yt-play';
    play.setAttribute('data-yt-play', '');
    play.setAttribute('aria-label', label ? `Play video: ${label}` : 'Play video');
    play.title = 'Play here. Nothing is loaded from YouTube until you click.';
    const icon = doc.createElement('span');
    icon.className = 'yt-play-icon';
    icon.setAttribute('aria-hidden', 'true');
    const note = doc.createElement('span');
    note.className = 'yt-note';
    note.textContent = 'YouTube video: click to play';
    play.append(icon, note);

    const open = doc.createElement('a');
    open.className = 'yt-open';
    open.href = href;
    open.target = '_blank';
    open.rel = 'noopener noreferrer';
    open.textContent = label || 'Watch on YouTube';

    embed.append(play, open);
    a.replaceWith(embed);
    found = true;
  }
  if (found) installVideoPlayer();
}

/**
 * Load a video, on the click that asked for it. True when the click was on a placeholder's ▶.
 * The only place an `<iframe>` is made for a note; its address comes from the checked id alone.
 */
export function playVideo(target: EventTarget | null): boolean {
  const play = (target as Element | null)?.closest?.('[data-yt-play]');
  if (!play) return false;
  const embed = play.closest('.yt-embed');
  const id = embed?.getAttribute('data-yt') ?? '';
  if (!embed || !VIDEO_ID.test(id)) return true;
  const frame = document.createElement('iframe');
  frame.src = embedUrl(id);
  frame.title = 'YouTube video';
  // The player's own scripts, on its own origin; it may open YouTube in a new tab
  // (which stays sandboxed like the frame). Full screen comes from allowFullscreen, not the sandbox.
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups');
  frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
  frame.allowFullscreen = true;
  // YouTube's player refuses to play without knowing which site it is on: it is told the app's
  // address (its origin only), never which note.
  frame.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
  embed.replaceChildren(frame);
  return true;
}

const installed = new WeakSet<Document>();

/** Plays videos wherever a note is drawn: Preview, the block cards and Live. Installed once per page. */
export function installVideoPlayer(doc: Document = document): void {
  if (installed.has(doc)) return;
  installed.add(doc);
  doc.addEventListener('click', (ev) => {
    if (playVideo(ev.target)) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  }, true);
}
