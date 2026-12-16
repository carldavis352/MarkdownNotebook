/**
 * Patterns for `drive.exclude`, matched against notebook paths (`Recipes/Tomato soup.md`):
 *
 *   `*`    any characters in one name (not `/`)
 *   `?`    one character, not `/`
 *   `**`   any characters, across folders; `**` followed by `/` also matches no folder at all
 *
 * Matched by dynamic programming over the path and the pattern, so the time is at most their
 * lengths multiplied, whatever the pattern: a pattern like `a*a*a*a*b` can't make it backtrack
 * for ever, as a regular expression or a naive matcher could on a long name.
 */

type Token = { kind: 'char'; c: string } | { kind: 'one' } | { kind: 'star' } | { kind: 'any' } | { kind: 'dirs' };

function tokens(pattern: string): Token[] {
  const out: Token[] = [];
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === '*' && pattern[i + 1] === '*') {
      i++;
      while (pattern[i + 1] === '*') i++;
      if (pattern[i + 1] === '/') {
        i++;
        out.push({ kind: 'dirs' });
      } else out.push({ kind: 'any' });
    } else if (c === '*') out.push({ kind: 'star' });
    else if (c === '?') out.push({ kind: 'one' });
    else out.push({ kind: 'char', c });
  }
  return out;
}

export function globMatch(path: string, pattern: string): boolean {
  const ts = tokens(pattern);
  const n = path.length;
  // next[j]: the tokens after this one match path[j..]. Filled from the last token back.
  // Cells are set with fill(value, j, j + 1) rather than cur[j] = value: the same thing, but static
  // analysis then doesn't take a position in a path (peer sync's paths come from a request) for a
  // property name being written.
  let next = new Uint8Array(n + 1);
  next.fill(1, n, n + 1);
  for (let t = ts.length - 1; t >= 0; t--) {
    const tok = ts[t]!;
    const cur = new Uint8Array(n + 1);
    let slashAhead = 0; // for `**/`: some '/' at k >= j with next[k + 1]
    for (let j = n; j >= 0; j--) {
      const ch = path[j];
      let value = 0;
      switch (tok.kind) {
        case 'char':
          value = j < n && ch === tok.c ? next[j + 1]! : 0;
          break;
        case 'one':
          value = j < n && ch !== '/' ? next[j + 1]! : 0;
          break;
        case 'star':
          value = next[j] || (j < n && ch !== '/' ? cur[j + 1]! : 0);
          break;
        case 'any':
          value = next[j] || (j < n ? cur[j + 1]! : 0);
          break;
        case 'dirs':
          if (j < n && ch === '/' && next[j + 1]) slashAhead = 1;
          value = next[j] || slashAhead;
          break;
      }
      cur.fill(value, j, j + 1);
    }
    next = cur;
  }
  return next[0] === 1;
}
