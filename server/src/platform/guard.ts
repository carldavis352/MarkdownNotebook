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
 *     not browsers (curl, scripts).
 */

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
    if (req.path.startsWith('/api') && isForeign(req)) {
      res.status(403).json({ error: 'Requests from other websites are refused.', code: 'ORIGIN' });
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    next();
  };
}
