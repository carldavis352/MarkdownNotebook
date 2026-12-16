import { timingSafeEqual } from 'node:crypto';
import { DriveProblem } from './google.js';

/**
 * The address Google sent the browser back to, after the person allowed access:
 * `http://127.0.0.1:<port>/?state=…&code=…`. On the computer the app runs on, the app's own
 * one-shot listener receives it. On a server, that address is the person's own device, so their
 * browser shows "This site can't be reached" and they paste the address into the app instead.
 *
 * Either way it is checked the same: it must be a loopback `http` address on the port this sign-in
 * asked for, its `state` must be the one this sign-in made, and it must hold a code.
 */

export interface Expected {
  /** The redirect URI sent to Google: `http://127.0.0.1:<port>/`. */
  redirectUri: string;
  state: string;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost']);
const MAX_LENGTH = 4096;

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** The authorization code in a redirect URL, or a refusal that says what is wrong with it. */
export function codeFromRedirect(input: unknown, expected: Expected): string {
  if (typeof input !== 'string' || input.trim() === '') throw new DriveProblem('Paste the whole address from the browser’s address bar.');
  const text = input.trim();
  if (text.length > MAX_LENGTH) throw new DriveProblem('That is too long to be the address Google sent you to.');
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new DriveProblem('That is not a web address. Copy the whole address from the address bar, starting with http://127.0.0.1');
  }
  const want = new URL(expected.redirectUri);
  if (url.protocol !== 'http:' || !LOOPBACK.has(url.hostname) || url.username || url.password) {
    throw new DriveProblem('That is not the address Google sent you back to. It starts with http://127.0.0.1');
  }
  if (url.port !== want.port || url.pathname !== '/') {
    throw new DriveProblem('That address is from another attempt to connect. Use the one from the sign-in you just finished.');
  }
  const params = url.searchParams;
  const state = params.get('state');
  if (!state || !sameSecret(state, expected.state)) {
    throw new DriveProblem('That address is from another attempt to connect. Choose Connect again, and use the new one.');
  }
  const error = params.get('error');
  if (error) {
    throw new DriveProblem(
      error === 'access_denied'
        ? 'Access was not allowed. If the app is still "Testing" in Google Cloud, add your account as a test user, or publish it.'
        : `Google did not allow access (${error.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '').slice(0, 60)}).`,
    );
  }
  const code = params.get('code');
  if (!code) throw new DriveProblem('That address has no code in it. Copy the whole address, after you allowed access.');
  if (code.length > 2048 || !/^[\w./~-]+$/.test(code)) throw new DriveProblem('The code in that address is not one Google makes.');
  return code;
}
