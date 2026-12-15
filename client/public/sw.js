/*
 * The service worker that lets a browser install Markdown Notebook as an app.
 *
 * It keeps the app itself (the page, its scripts and styles, the icons), never the notes: nothing
 * under /api is touched, so notes, attachments, search, history and live changes always come
 * from the server. A note kept in a cache would be an old copy that a save could write over.
 *
 *  - The page (any address the app opens at) comes from the server. Only when the server can't be
 *    reached is the last copy used, so the app opens and says the server is not answering.
 *  - Built files with a hash in their names (main-AB12CD34.js) never change: the cached copy is
 *    used. When a page from a new release arrives, the last release's files are deleted.
 *  - Other files (icons, the manifest) come from the server, and from the cache only offline.
 *
 * CACHE names this file's way of caching: when that changes, the name changes and the old cache is
 * deleted. A new release needs no change here: its page arrives from the server, and with it the
 * names of its files.
 */
const CACHE = 'markdown-notebook-app-v1';
const PAGE = '/index.html';
const HASHED = /-[A-Z0-9]{8,}\.(js|css|woff2?)$/;
const STATIC = /\.(js|css|png|svg|ico|webmanifest|woff2?)$/;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.add(new Request(PAGE, { cache: 'reload' })))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function isType(response, prefix) {
  return (response.headers.get('Content-Type') || '').toLowerCase().startsWith(prefix);
}

/** Keep a copy of a good answer; a built file only if it is one (script or style), not a page. */
function keep(request, response) {
  if (!response.ok || response.type !== 'basic') return;
  const path = new URL(request.url).pathname;
  if (HASHED.test(path) && !['text/javascript', 'application/javascript', 'text/css', 'font/'].some((t) => isType(response, t))) return;
  if (!HASHED.test(path) && isType(response, 'text/html')) return;
  const copy = response.clone();
  caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => undefined);
}

/**
 * A new page has arrived. If it is a new release (its main script is not cached yet), forget the
 * built files it doesn't name: the last release's. (Files loaded later, such as the editor, are
 * fetched and kept again as they are used.)
 */
async function prune(page) {
  const text = await page.text();
  const main = /main-[A-Z0-9]{8,}\.js/.exec(text);
  const cache = await caches.open(CACHE);
  if (!main || (await cache.match('/' + main[0]))) return;
  for (const request of await cache.keys()) {
    const path = new URL(request.url).pathname;
    if (HASHED.test(path) && !text.includes(path.slice(1))) await cache.delete(request);
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Notes, attachments, search, history and live changes: never touched.
  if (url.pathname === '/api' || url.pathname.toLowerCase().startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          // Only a page: a file opened by its address (sw.js, say) must not become the offline page.
          if (response.ok && response.type === 'basic' && isType(response, 'text/html')) {
            const copy = response.clone();
            const read = response.clone();
            caches.open(CACHE).then((cache) => cache.put(PAGE, copy)).catch(() => undefined);
            prune(read).catch(() => undefined);
          }
          return response;
        })
        .catch(() => caches.match(PAGE).then((hit) => hit || Response.error())),
    );
    return;
  }

  if (HASHED.test(url.pathname)) {
    event.respondWith(
      caches.match(request).then(
        (hit) =>
          hit ||
          fetch(request).then((response) => {
            keep(request, response);
            return response;
          }),
      ),
    );
    return;
  }

  if (!STATIC.test(url.pathname)) return;
  event.respondWith(
    fetch(request)
      .then((response) => {
        keep(request, response);
        return response;
      })
      .catch(() => caches.match(request).then((hit) => hit || Response.error())),
  );
});
