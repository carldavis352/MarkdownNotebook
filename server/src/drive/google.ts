/**
 * Where the app talks to Google, and how. Everything goes through one `fetch`-shaped function, so
 * the tests can put a fake Google in its place and nothing reaches the network.
 */

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface GoogleEndpoints {
  /** The consent page the person's browser opens. */
  auth: string;
  token: string;
  revoke: string;
  /** Drive API v3. */
  api: string;
  /** Drive's upload endpoint. */
  upload: string;
}

export const GOOGLE: GoogleEndpoints = {
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
  api: 'https://www.googleapis.com/drive/v3',
  upload: 'https://www.googleapis.com/upload/drive/v3',
};

/**
 * The only permission the app asks for: the files and folders it created itself. It can't see the
 * rest of the person's Drive, and Google needs no review of an app that asks only for this.
 */
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

/** The whole Drive: asked for only when the person opts in (`drive.scope: "full"`). */
export const FULL_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';

/** The scope Google is asked for, from the `drive.scope` setting. */
export const scopeFor = (setting: 'file' | 'full'): string => (setting === 'full' ? FULL_DRIVE_SCOPE : DRIVE_SCOPE);

/**
 * Something about Google Drive went wrong, in words the person can act on. The message never holds
 * a token, a code, the client secret or a full path: it may be shown in the app. A file is named
 * by its name and its folder's (the settings folder, the state folder); `forLog` has the full path.
 */
export class DriveProblem extends Error {
  constructor(
    message: string,
    /** The HTTP status the app's own API answers with. */
    readonly status = 400,
    /** Google's HTTP status, when the problem came from Google. */
    readonly googleStatus?: number,
    /** Google's machine-readable reason (`rateLimitExceeded`, `notFound`), when it sent one. */
    readonly reason?: string,
    /** The same, with full paths: for the server's log only, never for the browser. */
    readonly forLog?: string,
  ) {
    super(message);
    this.name = 'DriveProblem';
  }
}

/** A log line for the server's log. Never pass a token, a code or a secret. */
export type Log = (message: string) => void;

export const defaultLog: Log = (message) => console.log(`[drive] ${message}`);
