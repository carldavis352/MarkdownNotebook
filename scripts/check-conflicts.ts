// Refuses leftover merge-conflict markers, which git itself lets through once a file is staged.
//
//   node scripts/check-conflicts.ts           every tracked text file (CI)
//   node scripts/check-conflicts.ts --staged  the staged version of each staged file (pre-commit)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

/** Lines that are conflict markers: `<<<<<<< `, a lone `=======`, `>>>>>>> `, or `||||||| `. */
const MARKER = /^(?:<{7}(?: |$)|={7}$|>{7}(?: |$)|\|{7}(?: |$))/;

/** 1-based line numbers of conflict markers in a text. */
export function conflictLines(text: string): number[] {
  const found: number[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (MARKER.test(line)) found.push(i + 1);
  });
  return found;
}

const git = (...args: string[]) => execFileSync('git', args, { cwd: root, maxBuffer: 256 * 1024 * 1024 });
const list0 = (out: Buffer) => out.toString('utf8').split('\0').filter(Boolean);

/** Markdown files may show a marker on purpose inside a fenced example; the docs have none today. */
function main(argv: string[]): number {
  const staged = argv[0] === '--staged';
  const paths = staged ? list0(git('diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z')) : list0(git('ls-files', '-z'));
  const hits: string[] = [];
  for (const path of paths) {
    let content: Buffer;
    try {
      content = staged ? git('show', `:${path}`) : readFileSync(join(root, path));
    } catch {
      continue; // deleted in the working tree
    }
    if (content.subarray(0, 8000).includes(0)) continue; // binary
    for (const line of conflictLines(content.toString('utf8'))) hits.push(`  ${path}:${line}`);
  }
  if (hits.length > 0) {
    console.error('check-conflicts: merge-conflict markers found. Resolve them before committing:');
    for (const h of hits) console.error(h);
    return 1;
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main(process.argv.slice(2));
