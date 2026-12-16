import type { NextFunction, Request, Response } from 'express';
import { isIP } from 'node:net';

/**
 * The app has no sign-in: it trusts whoever can reach its port, which is this computer unless the
 * settings say otherwise. A web page open in the same browser must not count as "this computer",
 * so every request is checked for where it came from.
 *
 *   - Host: an IP address, localhost, or a name in `allowedHosts`. A site that points its own
 *     domain name at 127.0.0.1 (DNS rebinding) is refused.
 *   - Origin and Sec-Fetch-Site: the API answers only the app's own pages, and programs that are
 *     not browsers (curl, scripts). Anything that could change something (any method but GET,
 *     HEAD or OPTIONS) is refused from another site on every path, not only under /api, and /api
 *     is matched whatever its case. A future exception (an OAuth redirect that arrives as a GET
 *     from Google's page, say) must be listed here by its exact path, with the reason.
 *   - Content-Security-Policy: the app's pages run only the app's own scripts and load nothing
 *     from other sites. Pictures in notes from other servers are not shown, so opening a note
 *     never tells a stranger's server that, or when, it was read. The one exception is a frame of
 *     YouTube's privacy-enhanced player, made only when someone clicks ▶ on a video in a note
 *     (client/src/app/markdown/youtube.ts).
 */

/** The Content-Security-Policy for every response. Styles may be inline: Angular adds them. */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "frame-src 'self' https://www.youtube-nocookie.com",
  "object-src 'none'",
  "base-uri 'self'", // not 'none': index.html sets <base href="/"> for deep links
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ');

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Whether a request must come from the app's own pages (or a program) when a browser sends it. */
export function needsSameOrigin(req: Pick<Request, 'method' | 'path'>): boolean {
  if (!SAFE_METHODS.has(req.method.toUpperCase())) return true;
  const path = req.path.toLowerCase();
  return path === '/api' || path.startsWith('/api/');
}

/** The name in a Host header, without the port or IPv6 brackets. */
export function hostName(host: string | undefined): string {
  if (!host) return '';
  const v6 = /^\[([^\]]+)\](?::\d+)?$/.exec(host);
  return (v6 ? v6[1]! : host.replace(/:\d+$/, '')).toLowerCase();
}

export function hostAllowed(host: string | undefined, allowed: string[]): boolean {
  const name = hostName(host);
  return name === 'localhost' || isIP(name) !== 0 || allowed.some((a) => a.toLowerCase() === name);
}

/** Whether a browser says the request comes from another site's page (or another port's). */
export function isForeign(req: Pick<Request, 'headers'>): boolean {
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return true;
  const origin = req.headers.origin;
  if (origin === undefined) return false;
  try {
    return new URL(origin).host !== req.headers.host;
  } catch {
    return true; // "null": a sandboxed page or a local file
  }
}

export function guard(allowedHosts: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!hostAllowed(req.headers.host, allowedHosts)) {
      res.status(403).json({ error: 'Unknown host name. Add it to "allowedHosts" in config.json to use it.', code: 'HOST' });
      return;
    }
    if (needsSameOrigin(req) && isForeign(req)) {
      res.status(403).json({ error: 'Requests from other websites are refused.', code: 'ORIGIN' });
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    next();
  };
}
