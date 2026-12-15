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
 * The permission the app asks for unless the person chooses more: the files and folders it created
 * itself. It can't see the rest of the person's Drive, and Google needs no review of an app that
 * asks only for this.
 */
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

/**
 * Full access, only when the person turns it on (`drive.scope: "full"`, or the Google Drive panel):
 * every file in their Drive, so a notebook can sync with a folder that is already there. Google
 * calls it a restricted scope.
 */
export const DRIVE_FULL_SCOPE = 'https://www.googleapis.com/auth/drive';

/** The OAuth scope for the app's setting. */
export const scopeUrl = (scope: 'file' | 'full'): string => (scope === 'full' ? DRIVE_FULL_SCOPE : DRIVE_SCOPE);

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
