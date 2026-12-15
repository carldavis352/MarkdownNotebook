// Adapted for Markdown Notebook: also refuses Google OAuth secrets, tokens and client IDs.
// Refuses personal details in what would be published. Two layers:
//
//   1. General patterns, always on (here and in CI): home folders, private network addresses (10/8,
//      172.16/12, 192.168/16, Tailscale's 100.64/10 and its IPv6 range) and names, and email
//      addresses that are not examples or known noreply ones.
//      Text is first normalised (NFKC, so full-width letters and the full-width at sign match, and
//      invisible format characters are removed) so it cannot be slipped past by spelling. UTF-16
//      files are decoded. A file whose NAME is the hit is shown by a short hash, never by name.
//   2. Your own denylist (names, hosts, private project names), which is never committed: the lines
//      between `<!-- denylist:start -->` and `<!-- denylist:end -->` in CLAUDE.local.md (gitignored).
//      A line starting with `!` is allowed even where an entry would match it (a public user name).
//
// Usage:
//   node scripts/check-private.ts             every tracked file
//   node scripts/check-private.ts --staged    the staged version of each staged file (pre-commit)
//   node scripts/check-private.ts --message F the commit message in file F (commit-msg)
//   node scripts/check-private.ts --stdin     text on stdin (a PR body, release notes)
//   node scripts/check-private.ts --range A..B commit messages and file names in a range
//   node scripts/check-private.ts --identity  the email address the next commit would carry
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

export interface Denylist {
  deny: string[];
  allow: string[];
}

export interface Hit {
  where: string;
  line: number;
  /** What kind of detail it is. The text itself is never printed: logs are public too. */
  what: string;
}

export function parseDenylist(markdown: string): Denylist {
  const block = /<!--\s*denylist:start\s*-->([\s\S]*?)<!--\s*denylist:end\s*-->/.exec(markdown)?.[1] ?? '';
  const lines = block.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  return {
    deny: [...new Set(lines.filter((l) => !l.startsWith('!')))],
    allow: lines.filter((l) => l.startsWith('!')).map((l) => l.slice(1).trim()).filter(Boolean),
  };
}

export function loadDenylist(dir = root): Denylist {
  const local = join(dir, 'CLAUDE.local.md');
  return existsSync(local) ? parseDenylist(readFileSync(local, 'utf8')) : { deny: [], allow: [] };
}

/** Invented names that may stand where a user name would. */
const SAMPLE_USER = /^(me|you|user|name|example|public|runner|runneradmin|ubuntu|<[^>]*>|%\w+%|\$\w+|\{[^}]*\}|…|\.\.\.)$/i;

const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const PRIVATE_V4 = new RegExp(
  `(?<![\\d.])(?:10\\.${OCTET}|100\\.(?:6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])|172\\.(?:1[6-9]|2\\d|3[01])|192\\.168)\\.${OCTET}\\.${OCTET}(\\/\\d{1,2})?(?![\\d])`,
  'g',
);

/**
 * Addresses that are allowed: the documentation address, and the private ranges themselves written
 * with their masks (`10.0.0.0/8`). Any other network with a mask, a home network say, is someone's own.
 */
const SAMPLE_ADDRESS = new Set(['100.64.0.10', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10']);
/** The private IPv6 range, and Tailscale's own published prefix, which is the same for everyone. */
const SAMPLE_V6 = new Set(['fc00::/7', 'fd00::/8', 'fd7a:115c:a1e0::/48']);

const PATTERNS: { what: string; find: RegExp; ok?: (m: RegExpExecArray) => boolean }[] = [
  { what: 'a home folder path', find: /(?:[a-z]:(?:\\{1,2}|\/)users(?:\\{1,2}|\/)|\/(?:home|users)\/)([^\\/\s"'`)]+)/gi, ok: (m) => SAMPLE_USER.test(m[1]!) },
  { what: 'a private network address', find: PRIVATE_V4, ok: (m) => SAMPLE_ADDRESS.has(m[0]) },
  { what: 'a private IPv6 address', find: /(?<![\da-f:])f[cd][\da-f]{2}(?::[\da-f]{0,4}){2,}(\/\d{1,3})?/gi, ok: (m) => SAMPLE_V6.has(m[0].toLowerCase()) },
  { what: 'a Google OAuth client secret', find: /\bGOCSPX-[\w-]{10,}/g },
  { what: 'a Google OAuth token', find: /\b(?:ya29\.[\w-]{20,}|1\/\/0[\w-]{20,})/g },
  { what: 'a Google OAuth client ID', find: /\b\d{6,}-[a-z0-9]{20,}\.apps\.googleusercontent\.com\b/g },
  { what: 'a tailnet name', find: /(?<![\w.-])[\w-]+(?:\.[\w-]+)*\.ts\.net\b/gi, ok: (m) => /(^|\.)example\.ts\.net$/i.test(m[0]) },
  {
    what: 'an email address',
    // The lookbehind starts a match only at the beginning of a run, so a long line costs linear time.
    find: /(?<![\p{L}\p{N}_.+-])[\p{L}\p{N}_.+-]+@(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}/giu,
    ok: (m) => /@(?:[\w-]+\.)*example\.(?:com|org|net)$/i.test(m[0]) || isNoreply(m[0]) || /^git@github\.com$/i.test(m[0]),
  },
];

/**
 * What matching sees: NFKD (full-width letters, the full-width at sign and ligatures become the plain
 * characters, accents come apart) with every invisible character removed: format characters
 * (zero-width spaces and joiners, soft hyphens, byte order marks, bidirectional controls), combining
 * marks, variation selectors and blank fillers. So a word cannot be hidden by writing it differently.
 * Look-alike letters from other scripts (Cyrillic а for Latin a) are not folded.
 */
const INVISIBLE = /[\p{Cf}\p{Mn}\p{Me}\u034F\u115F\u1160\u17B4\u17B5\u180B-\u180F\u2800\u3164\uFE00-\uFE0F\uFFA0]/gu;
export function normalise(text: string): string {
  return text.normalize('NFKD').replace(INVISIBLE, '');
}

export function findHits(text: string, list: Denylist, where: string): Hit[] {
  const hits: Hit[] = [];
  const allow = list.allow.map((a) => normalise(a).toLowerCase());
  const deny = list.deny.map((d) => normalise(d).toLowerCase());
  normalise(text).split(/\r\n|[\n\r\u2028\u2029]/).forEach((raw, i) => {
    let lowered = raw.toLowerCase();
    for (const a of allow) lowered = lowered.replaceAll(a, '\u0000');
    deny.forEach((entry, j) => {
      if (lowered.includes(entry)) hits.push({ where, line: i + 1, what: `denylist entry #${j + 1}` });
    });
    for (const p of PATTERNS) {
      for (const m of raw.matchAll(p.find)) if (!p.ok?.(m as RegExpExecArray)) hits.push({ where, line: i + 1, what: p.what });
    }
  });
  return hits;
}

/**
 * Whether an address is safe to publish in a commit: GitHub's noreply addresses, and the two
 * well-known noreply senders (Anthropic's, for the co-author line, and GitHub's). Any other
 * noreply@ address belongs to somebody's own domain.
 */
export function isNoreply(email: string): boolean {
  return /@users\.noreply\.github\.com$|^noreply@(?:anthropic|github)\.com$/i.test(normalise(email).trim());
}

const git = (...args: string[]) => execFileSync('git', args, { cwd: root, maxBuffer: 256 * 1024 * 1024 });

/** Contents that are really binary: pictures, archives, fonts. Anything else is scanned as text. */
const BINARY = [[0x89, 0x50, 0x4e, 0x47], [0xff, 0xd8, 0xff], [0x47, 0x49, 0x46, 0x38], [0x50, 0x4b, 0x03, 0x04], [0x25, 0x50, 0x44, 0x46], [0x77, 0x4f, 0x46], [0x00, 0x00, 0x01, 0x00], [0x1f, 0x8b]];

/** The text of a file: UTF-16 is decoded (by byte order mark, or by where its zero bytes fall), a stray zero byte is dropped, real binary files give null. */
export function decode(content: Buffer): string | null {
  if (BINARY.some((magic) => magic.every((b, i) => content[i] === b))) return null;
  const head = content.subarray(0, 8000);
  const utf16 = (be: boolean, from: number) => {
    const body = content.subarray(from, from + ((content.length - from) & ~1));
    return (be ? Buffer.from(body).swap16() : body).toString('utf16le');
  };
  if (content[0] === 0xff && content[1] === 0xfe) return utf16(false, 2);
  if (content[0] === 0xfe && content[1] === 0xff) return utf16(true, 2);
  if (head.includes(0)) {
    let odd = 0;
    let even = 0;
    head.forEach((b, i) => {
      if (b === 0) (i % 2 ? odd++ : even++);
    });
    const half = head.length / 2;
    if (odd > half * 0.3 && even < half * 0.05) return utf16(false, 0);
    if (even > half * 0.3 && odd < half * 0.05) return utf16(true, 0);
  }
  return content.toString('utf8').replaceAll('\u0000', '');
}

/** A file name that is itself the hit is shown as a short hash, so a public log never carries it. */
export const fileId = (path: string) => `file #${createHash('sha256').update(path).digest('hex').slice(0, 8)}`;

export function scanFiles(paths: string[], read: (path: string) => Buffer, list: Denylist): Hit[] {
  const hits: Hit[] = [];
  for (const path of paths) {
    const named = findHits(path, list, '');
    const label = named.length > 0 ? fileId(path) : path;
    hits.push(...named.map((h) => ({ ...h, where: `${label} (file name)` })));
    let content: Buffer;
    try {
      content = read(path);
    } catch {
      continue; // deleted in the working tree
    }
    const text = decode(content);
    if (text !== null) hits.push(...findHits(text, list, label));
  }
  return hits;
}

const list0 = (out: Buffer) => out.toString('utf8').split('\0').filter(Boolean);

function checkIdentity(): number {
  const optedIn = (() => {
    try {
      return git('config', '--get', 'notebook.allowEmail').toString().trim() === 'true';
    } catch {
      return false;
    }
  })();
  if (optedIn) return 0;
  const idents = ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'].map((v) => /<([^>]*)>/.exec(git('var', v).toString())?.[1] ?? '');
  if (idents.every(isNoreply)) return 0;
  console.error(
    [
      'check-private: this commit would publish your real email address. Use GitHub\'s noreply address for this repository:',
      '  git config user.email "<id>+<you>@users.noreply.github.com"   (see github.com/settings/emails)',
      'or, if you are happy to publish it: git config notebook.allowEmail true',
    ].join('\n'),
  );
  return 1;
}

function main(argv: string[]): number {
  const [mode, arg = ''] = argv;
  if (mode === '--identity') return checkIdentity();
  if ((mode === '--message' || mode === '--range') && !arg) {
    console.error(`check-private: ${mode} needs an argument.`);
    return 2;
  }
  const list = loadDenylist();
  let hits: Hit[];
  if (mode === '--staged') {
    hits = scanFiles(list0(git('diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z')), (p) => git('show', `:${p}`), list);
  } else if (mode === '--message') {
    hits = findHits(readFileSync(arg, 'utf8'), list, 'commit message');
  } else if (mode === '--stdin') {
    hits = findHits(readFileSync(0, 'utf8'), list, 'stdin');
  } else if (mode === '--range') {
    hits = findHits(git('log', '--format=%B', arg).toString(), list, `commit messages in ${arg}`);
    hits.push(...findHits(git('log', '--format=', '--name-only', arg).toString(), list, `file names in ${arg}`));
  } else if (mode) {
    console.error(`check-private: unknown option ${mode}`);
    return 2;
  } else {
    hits = scanFiles(list0(git('ls-files', '-z')), (p) => readFileSync(join(root, p)), list);
  }
  if (hits.length > 0) {
    console.error('check-private: personal details found. Remove them before committing or publishing:');
    for (const h of hits) console.error(`  ${h.where}:${h.line}  ${h.what}`);
    return 1;
  }
  const own = list.deny.length ? `${list.deny.length} denylist entries` : 'NO personal denylist (see CONTRIBUTING.md)';
  console.log(`check-private: clean (general patterns, ${own}).`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main(process.argv.slice(2));
