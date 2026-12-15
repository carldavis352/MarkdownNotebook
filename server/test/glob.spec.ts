import { describe, expect, it } from 'vitest';
import { globMatch } from '../src/drive/glob.js';

describe('exclude patterns', () => {
  it('match like globs', () => {
    const yes: [string, string][] = [
      ['Private', 'Private'],
      ['Private/a.md', 'Private/**'],
      ['Private/x/y.md', 'Private/**'],
      ['a.tmp', '*.tmp'],
      ['Recipes/old.bak', '**/*.bak'],
      ['old.bak', '**/*.bak'],
      ['Daily/2026-03-14.md', 'Daily/2026-??-??.md'],
      ['a/b/c/d.md', 'a/**/d.md'],
      ['a/d.md', 'a/**/d.md'],
    ];
    const no: [string, string][] = [
      ['Private2/a.md', 'Private/**'],
      ['Recipes/a.tmp', '*.tmp'],
      ['Daily/2026-03-1.md', 'Daily/2026-??-??.md'],
      ['a/b', 'a?b'],
      ['ab/d.md', 'a/**/d.md'],
    ];
    for (const [path, p] of yes) expect(globMatch(path, p), `${path} ~ ${p}`).toBe(true);
    for (const [path, p] of no) expect(globMatch(path, p), `${path} !~ ${p}`).toBe(false);
  });

  it('take time in proportion to the path and pattern, never backtracking', () => {
    const started = performance.now();
    expect(globMatch('a'.repeat(200_000), '*a*a*a*a*a*a*a*a*b')).toBe(false);
    expect(globMatch(`${'a/'.repeat(50_000)}c`, '**/a**a**a**/b')).toBe(false);
    expect(performance.now() - started).toBeLessThan(1500);
  });
});
