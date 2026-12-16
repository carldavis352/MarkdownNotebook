import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { restrictToOwner } from '../drive/auth.js';
import { writeFileAtomic } from '../notes/atomicWrite.js';

/**
 * How a program on this computer (the MCP server, mcp/app-api.ts) knows that what answers on the
 * app's port is really this app, and not another program that took the port while the app was
 * not running.
 *
 * Each time it starts, the app makes a random key and writes it to `local-key` in its state
 * folder, readable only by the person running it. A program that can read the file sends a random
 * challenge to `POST /api/local-proof`; the app answers with an HMAC of it, and of the address and
 * port the request arrived on, under the key. The key itself never crosses the port, so a program impersonating the app learns nothing from being
 * asked, and can't answer.
 */

export const LOCAL_KEY_FILE = 'local-key';
const CONTEXT = 'markdown-notebook local proof v2';
/** A challenge: random, base64url. */
export const NONCE = /^[A-Za-z0-9_-]{22,128}$/;

/** A new key, written for this run. */
export function writeLocalKey(stateFolder: string): string {
  const key = randomBytes(32).toString('base64url');
  const path = join(stateFolder, LOCAL_KEY_FILE);
  mkdirSync(stateFolder, { recursive: true, mode: 0o700 });
  writeFileAtomic(path, `${key}\n`, { mode: 0o600 });
  if (process.platform === 'win32') restrictToOwner(path);
  return key;
}

/** The running app's key, or null when there is none to read. */
export function readLocalKey(stateFolder: string): string | null {
  try {
    const key = readFileSync(join(stateFolder, LOCAL_KEY_FILE), 'utf8').trim();
    return /^[A-Za-z0-9_-]{43}$/.test(key) ? key : null;
  } catch {
    return null;
  }
}

/** An address as the proof names it: IPv4 without the `::ffff:` that dual-stack sockets add. */
export const proofAddress = (address: string): string => {
  const a = address.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return a.startsWith('::ffff:') && a.includes('.') ? a.slice(7) : a;
};

/**
 * The answer to a challenge. It names the address and port the request arrived on, so a program
 * that relays the challenge from another address to the app gets an answer for the app's address,
 * which the asker (who dialled the relay) refuses.
 */
export const proofOf = (key: string, nonce: string, address: string, port: number): string =>
  createHmac('sha256', key).update(`${CONTEXT}\n${proofAddress(address)}\n${port}\n${nonce}`).digest('base64url');

export function sameProof(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
