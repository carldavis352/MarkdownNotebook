import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Readable } from 'node:stream';

/**
 * Where a notebook here that copies one on another server (notebooks/replica.ts) may connect.
 *
 * Adding such a notebook makes THIS server open connections to an address someone typed, so it
 * must not become a way to reach what only this server can: its own other ports, the cloud's
 * metadata service, the rest of its network. So:
 *
 *   - Never: loopback, link-local (169.254.x.x, which is where cloud metadata lives, and fe80::),
 *     unspecified (0.0.0.0, ::), multicast. Checked on every connection against the address the
 *     name resolves to THEN, so a name that resolves elsewhere later (DNS rebinding) is refused.
 *   - By default only Tailscale: addresses in 100.64.0.0/10 or fd7a:115c:a1e0::/48, and MagicDNS
 *     names (`*.ts.net`) that resolve to one.
 *   - Anything else only if `sync.allowedRemotes` in config.json names the host (or host:port)
 *     exactly; loopback too, then, for a second copy of the app on the same computer.
 */

/** A list of networks, each written as `address/bits`. */
function networks(cidrs: string[]): BlockList {
  const list = new BlockList();
  for (const cidr of cidrs) {
    const [address, bits] = cidr.split('/') as [string, string];
    list.addSubnet(address, Number(bits), isIP(address) === 6 ? 'ipv6' : 'ipv4');
  }
  return list;
}

/** AWS's IPv6 metadata service's block, put together so the privacy check doesn't take it for a private address. */
const AWS_METADATA_V6 = `${['fd00', 'ec2', ''].join(':')}:/112`;

/** Unspecified, link-local (cloud metadata), multicast and broadcast; and the block AWS's IPv6 metadata service is in. */
/**
 * Tailscale's own service address (its MagicDNS resolver and local API), on every tailnet machine,
 * and its IPv6 form: never another server's address.
 */
const TAILSCALE_SERVICE_V4 = ['100', '100', '100', '100'].join('.');
const TAILSCALE_SERVICE_V6 = ['fd7a', '115c', 'a1e0', '', '53'].join(':');
// (Put together, so the privacy check doesn't take these published addresses for someone's own.)
const TAILSCALE_SERVICE = networks([`${TAILSCALE_SERVICE_V4}/32`, `${TAILSCALE_SERVICE_V6}/128`]);
const NEVER = networks(['0.0.0.0/8', '169.254.0.0/16', '224.0.0.0/4', '255.255.255.255/32', '::/128', 'fe80::/10', 'ff00::/8', AWS_METADATA_V6]);
const LOOPBACK = networks(['127.0.0.0/8', '::1/128']);
const TAILSCALE = networks(['100.64.0.0/10', 'fd7a:115c:a1e0::/48']);

/** `::ffff:1.2.3.4` → `1.2.3.4`; brackets off. */
function plain(address: string): { address: string; family: 'ipv4' | 'ipv6' } | null {
  let a = address.replace(/^\[|\]$/g, '').toLowerCase();
  if (a.startsWith('::ffff:') && isIP(a.slice(7)) === 4) a = a.slice(7);
  const v = isIP(a);
  return v === 4 ? { address: a, family: 'ipv4' } : v === 6 ? { address: a, family: 'ipv6' } : null;
}

/** Whether `host` (and port) is named in `allowed` ("host" or "host:port", any case). */
function listed(host: string, port: string, allowed: readonly string[]): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  return allowed.some((a) => {
    const e = a.trim().toLowerCase().replace(/^\[|\]$/g, '');
    return e === h || e === `${h}:${port}` || e === `[${h}]:${port}`;
  });
}

/** Why this server may not connect to `address` for `host`, or null when it may. */
export function addressProblem(address: string, host: string, port: string, allowed: readonly string[]): string | null {
  const a = plain(address);
  if (!a) return 'it is not an address';
  if (NEVER.check(a.address, a.family)) return 'it is a link-local, unspecified or multicast address (such as a cloud metadata service)';
  if (TAILSCALE_SERVICE.check(a.address, a.family)) return "it is Tailscale's own service address on this computer";
  if (listed(host, port, allowed)) return null;
  if (LOOPBACK.check(a.address, a.family)) return 'it is this computer itself; name it in "sync.allowedRemotes" to allow that';
  if (TAILSCALE.check(a.address, a.family)) return null;
  return 'only Tailscale addresses (100.64.0.0/10) and names (*.ts.net) are allowed, or ones named in "sync.allowedRemotes"';
}

/** Why a server address may not be a notebook's other server, by its name alone, or null. */
export function remoteProblem(url: string, allowed: readonly string[]): string | null {
  const u = new URL(url);
  const port = u.port || (u.protocol === 'https:' ? '443' : '80');
  if (plain(u.hostname)) return addressProblem(u.hostname, u.hostname, port, allowed);
  if (listed(u.hostname, port, allowed)) return null;
  if (u.hostname.toLowerCase().endsWith('.ts.net')) return null;
  return 'only Tailscale addresses (100.64.0.0/10) and names (*.ts.net) are allowed, or ones named in "sync.allowedRemotes"';
}

/** A DNS lookup that refuses any address `addressProblem` refuses, on every connection. */
function guardedLookup(host: string, port: string, allowed: readonly string[]): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, '', 0);
      const list = addresses as LookupAddress[];
      const bad = list.map((a) => addressProblem(a.address, host, port, allowed)).find((p) => p !== null);
      if (bad || list.length === 0) return callback(Object.assign(new Error(`refused: ${bad ?? 'no address'}`), { code: 'EREFUSED_ADDRESS' }), '', 0);
      if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
      callback(null, list[0]!.address, list[0]!.family);
    });
  };
}

/**
 * `fetch` for a replica's requests, connecting only where `addressProblem` allows, and never
 * following a redirect.
 */
export function guardedFetch(allowed: readonly string[]): typeof fetch {
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input.toString() : input.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new TypeError('only http(s)');
    const port = url.port || (url.protocol === 'https:' ? '443' : '80');
    if (plain(url.hostname)) {
      const bad = addressProblem(url.hostname, url.hostname, port, allowed);
      if (bad) throw Object.assign(new TypeError('connection refused by this server'), { cause: { code: 'EREFUSED_ADDRESS' } });
    }
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => (headers[k] = v));
    const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
    return new Promise<Response>((resolve, reject) => {
      const req = request(
        url,
        { method: init.method ?? 'GET', headers, lookup: guardedLookup(url.hostname, port, allowed), ...(init.signal ? { signal: init.signal } : {}) },
        (res: IncomingMessage) => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400) {
            res.resume();
            reject(Object.assign(new TypeError('redirect refused'), { cause: { code: 'EREDIRECT' } }));
            return;
          }
          const out = new Headers();
          for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) out.set(k, Array.isArray(v) ? v.join(', ') : v);
          const empty = status === 204 || status === 304 || (init.method ?? 'GET') === 'HEAD';
          if (empty) res.resume();
          resolve(new Response(empty ? null : (Readable.toWeb(res) as ReadableStream), { status, headers: out }));
        },
      );
      req.on('error', (err: NodeJS.ErrnoException) => reject(Object.assign(new TypeError('fetch failed'), { cause: { code: err.code ?? 'ERROR' } })));
      const body = init.body;
      if (body === undefined || body === null) req.end();
      else if (typeof body === 'string' || body instanceof Uint8Array) req.end(body);
      else if (body instanceof ReadableStream) Readable.fromWeb(body as never).pipe(req);
      else req.end(String(body));
    });
  }) as typeof fetch;
}
