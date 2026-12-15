import { describe, expect, it } from 'vitest';
import { describeVersion, diffLines } from './diff-lines';
import { bestTime, timeLimit } from '../../testing/timing';

describe('diff lines', () => {
  it('reads a git diff as added, removed, unchanged and gaps, without git headers', () => {
    const diff = [
      'diff --git a/x b/x',
      'index 1..2 100644',
      '--- a/Welcome.md',
      '+++ b/Welcome.md',
      '@@ -1,3 +1,3 @@',
      ' # Welcome',
      '-old line',
      '+new line',
      '@@ -10,2 +10,2 @@',
      ' --- not a header here',
      '+++ added text that starts with pluses',
      '\\ No newline at end of file',
      '',
    ].join('\n');
    expect(diffLines(diff)).toEqual([
      { kind: 'same', text: '# Welcome' },
      { kind: 'del', text: 'old line' },
      { kind: 'add', text: 'new line' },
      { kind: 'gap', text: '' },
      { kind: 'same', text: '--- not a header here' },
      { kind: 'add', text: '++ added text that starts with pluses' },
    ]);
  });

  it('shows a first version as all added', () => {
    expect(diffLines('+# Spring\n+\n+Sow peas.\n+')).toEqual([
      { kind: 'add', text: '# Spring' },
      { kind: 'add', text: '' },
      { kind: 'add', text: 'Sow peas.' },
    ]);
  });

  it('is quick on a very large diff', () => {
    const big = `@@ -1 +1 @@\n${'-a\n+b\n'.repeat(60_000)}`;
    expect(
      bestTime(() => {
        expect(diffLines(big)).toHaveLength(120_000);
      }),
    ).toBeLessThan(timeLimit());
  });

  it('describes versions', () => {
    expect(describeVersion('A', 'a.md', 'a.md')).toBe('Created');
    expect(describeVersion('M', 'old.md', 'a.md')).toBe('Changed (as old.md)');
  });
});
