import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A one-shot listener on `127.0.0.1` and a random port, for Google to send the browser back to
 * when the browser is on the same computer as the app. It answers only `GET /`, hands the full
 * address to `onRedirect`, shows a short page (no scripts, nothing loaded), and is closed as soon as
 * the sign-in is done or abandoned. On a server it simply never hears from a browser, and the
 * person pastes the address instead.
 */

export interface Loopback {
  /** `http://127.0.0.1:<port>/`, the redirect URI to give Google. */
  readonly redirectUri: string;
  close(): void;
}

/** What to tell the browser: whether connecting worked, and a sentence. */
export type RedirectHandler = (url: string) => Promise<{ ok: boolean; message: string }>;

const page = (title: string, message: string): string =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
  `<meta name="color-scheme" content="light dark"><h1>${title}</h1><p>${message}</p>`;

const escape = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function listenOnce(onRedirect: RedirectHandler): Promise<Loopback> {
  return new Promise((resolve, reject) => {
    let done = false;
    const server: Server = createServer((req, res) => {
      const send = (status: number, title: string, message: string) => {
        res.writeHead(status, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy': "default-src 'none'",
          'X-Content-Type-Options': 'nosniff',
          Connection: 'close',
        });
        res.end(page(title, escape(message)));
      };
      const path = (req.url ?? '').split('?')[0];
      if (req.method !== 'GET' || path !== '/' || done) {
        send(404, 'Not found', 'Nothing here.');
        return;
      }
      const { port } = server.address() as AddressInfo;
      onRedirect(`http://127.0.0.1:${port}${req.url ?? '/'}`).then(
        ({ ok, message }) => {
          send(ok ? 200 : 400, ok ? 'Connected to Google Drive' : 'Not connected', message);
          if (ok) close();
        },
        () => send(500, 'Not connected', 'Something went wrong. Go back to Markdown Notebook and try again.'),
      );
    });
    const close = () => {
      done = true;
      // A response being sent still finishes; nothing new is accepted.
      server.close();
      server.closeIdleConnections();
    };
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.unref();
      resolve({ redirectUri: `http://127.0.0.1:${port}/`, close });
    });
  });
}
