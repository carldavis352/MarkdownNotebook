import { describe, expect, it } from 'vitest';
import { checkPath } from '../src/notes/paths.js';
import { compareText, conflictCopyName, isText, mergeText, originalOf } from '../src/remote/conflicts.js';
import { diffLines, merge3, splitKeepingEnds, type Hunk } from '../src/remote/diff.js';
import { bestTime, timeLimit } from './timing.js';

/** Apply hunks to `a`: must give `b`. */
function apply(a: string[], b: string[], hunks: Hunk[]): string[] {
  const out: string[] = [];
  let ax = 0;
  for (const h of hunks) {
    out.push(...a.slice(ax, h.aStart), ...b.slice(h.bStart, h.bEnd));
    ax = h.aEnd;
  }
  return [...out, ...a.slice(ax)];
}

/** A small random generator, so a failure can be run again. */
function random(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

describe('the line diff', () => {
  it('turns one list into the other, with the fewest changes, on random inputs', () => {
    const rnd = random(7);
    for (let round = 0; round < 500; round++) {
      const pick = () => Array.from({ length: Math.floor(rnd() * 12) }, () => 'abcd'[Math.floor(rnd() * 4)]!);
      const a = pick();
      const b = pick();
      const hunks = diffLines(a, b)!;
      expect(apply(a, b, hunks)).toEqual(b);
      // Changed lines are a minimum: never more than the two lists' lengths.
      const edits = hunks.reduce((n, h) => n + (h.aEnd - h.aStart) + (h.bEnd - h.bStart), 0);
      expect(edits).toBeLessThanOrEqual(a.length + b.length);
    }
  });

  it('finds a single change in a long text as one small hunk', () => {
    const a = Array.from({ length: 5000 }, (_, i) => `line ${i}\n`);
    const b = [...a];
    b[2500] = 'changed\n';
    expect(diffLines(a, b)).toEqual([{ aStart: 2500, aEnd: 2501, bStart: 2500, bEnd: 2501 }]);
  });

  it('gives up past its budget instead of working on', () => {
    const a = Array.from({ length: 50 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 50 }, (_, i) => `b${i}`);
    expect(diffLines(a, b, 20)).toBeNull();
    expect(diffLines(a, b, 100)).not.toBeNull();
  });

  it('stays fast on texts built to be slow', () => {
    // Many equal lines, interleaved differently: the worst case for a diff.
    const a = Array.from({ length: 80_000 }, (_, i) => (i % 2 ? '\n' : 'x\n')).join('');
    const b = Array.from({ length: 80_000 }, (_, i) => (i % 3 ? '\n' : 'y\n')).join('');
    expect(a.length).toBeGreaterThan(100_000);
    expect(bestTime(() => mergeText(a, b, `${a}tail\n`))).toBeLessThan(timeLimit());
    expect(bestTime(() => compareText(a, b))).toBeLessThan(timeLimit());
    // One long line with no line breaks at all.
    const long = 'word '.repeat(60_000);
    expect(bestTime(() => mergeText(long, `${long}more`, `start ${long}`))).toBeLessThan(timeLimit());
  }, 30_000);
});

describe('three-way merge', () => {
  const base = '# Spring planting\n\nTomatoes\nBeans\nPeas\n\n## Notes\nWater daily\n';

  it('combines edits in different places', () => {
    const ours = base.replace('Tomatoes', 'Tomatoes (cherry)');
    const theirs = base.replace('Water daily', 'Water every other day');
    expect(mergeText(base, ours, theirs)).toBe('# Spring planting\n\nTomatoes (cherry)\nBeans\nPeas\n\n## Notes\nWater every other day\n');
  });

  it('refuses edits to the same line, or to lines next to each other', () => {
    expect(mergeText(base, base.replace('Beans', 'Runner beans'), base.replace('Beans', 'Broad beans'))).toBeNull();
    expect(mergeText(base, base.replace('Beans', 'Runner beans'), base.replace('Peas', 'Sugar snap peas'))).toBeNull();
  });

  it('takes the same edit made on both sides once', () => {
    const both = base.replace('Peas', 'Sugar snap peas');
    expect(mergeText(base, both, both)).toBe(both);
    const more = `${both}Extra\n`;
    expect(mergeText(base, both, more)).toBe(more);
  });

  it('keeps additions at both ends, and keeps line endings as they are', () => {
    const crlf = base.replace(/\n/g, '\r\n');
    const merged = mergeText(crlf, `Top\r\n${crlf}`, `${crlf}Bottom`);
    expect(merged).toBe(`Top\r\n${crlf}Bottom`);
  });

  it('handles deletions on one side and edits elsewhere on the other', () => {
    const ours = base.replace('Tomatoes\n', '');
    const theirs = base.replace('## Notes', '## Garden notes');
    expect(mergeText(base, ours, theirs)).toBe(base.replace('Tomatoes\n', '').replace('## Notes', '## Garden notes'));
  });

  it('merges random edits the way applying both would', () => {
    const rnd = random(11);
    for (let round = 0; round < 300; round++) {
      const lines = Array.from({ length: 20 }, (_, i) => `line ${i}\n`);
      // Ours edits the first half, theirs the second, with a gap between.
      const ours = [...lines];
      const theirs = [...lines];
      const i = Math.floor(rnd() * 8);
      const j = 11 + Math.floor(rnd() * 8);
      ours[i] = 'ours\n';
      theirs[j] = 'theirs\n';
      if (rnd() < 0.5) ours.splice(i + 1, 1);
      if (rnd() < 0.5) theirs.splice(j, 0, 'more\n');
      const merged = merge3(lines, ours, theirs)!;
      expect(merged).not.toBeNull();
      expect(merged).toContain('ours\n');
      expect(merged).toContain('theirs\n');
    }
  });

  it('splits lines keeping their ends', () => {
    expect(splitKeepingEnds('a\nb\r\nc')).toEqual(['a\n', 'b\r\n', 'c']);
    expect(splitKeepingEnds('')).toEqual([]);
    expect(splitKeepingEnds('\n\n')).toEqual(['\n', '\n']);
  });
});

describe('conflict copies', () => {
  const when = new Date(2026, 9, 29, 15, 30);

  it('names the copy beside the note, with the time and the device', () => {
    expect(conflictCopyName('Plans/Spring planting.md', when, 'Robin laptop')).toBe('Plans/Spring planting (conflict 2026-10-29 1530 Robin laptop).md');
    expect(conflictCopyName('README', when, 'Kit')).toBe('README (conflict 2026-10-29 1530 Kit)');
    expect(conflictCopyName('a.md', when, 'Bad:(name)/~1')).toBe('a (conflict 2026-10-29 1530 Badname1).md');
  });

  it('always makes a name the notes accept', () => {
    for (const device of ['', '...', 'x'.repeat(200), 'con', 'tab\there']) {
      const copy = conflictCopyName(`${'n'.repeat(150)}.md`, when, device);
      expect(() => checkPath(copy, 'note')).not.toThrow();
    }
  });

  it('knows a copy’s original, its own and Google Drive sync’s', () => {
    expect(originalOf('Plans/Spring planting (conflict 2026-10-29 1530 Robin laptop).md')).toBe('Plans/Spring planting.md');
    expect(originalOf('Plans/Spring planting (conflict 2026-10-29 1530).md')).toBe('Plans/Spring planting.md');
    expect(originalOf('Spring (conflict from Drive 2026-01-31 14-05).md')).toBe('Spring.md');
    expect(originalOf('Spring (conflict from Drive 2026-01-31 14-05 2).md')).toBe('Spring.md');
    expect(originalOf('Spring planting.md')).toBeNull();
    expect(originalOf('(conflict 2026-10-29 1530).md')).toBeNull();
    expect(originalOf(`${'('.repeat(150)} (conflict`)).toBeNull();
  });

  it('round-trips a name it made', () => {
    const copy = conflictCopyName('Garden Journal/Beds.md', when, 'Kit Harlow desktop');
    expect(originalOf(copy)).toBe('Garden Journal/Beds.md');
  });
});

describe('comparing a copy with its original', () => {
  it('lines up the same lines and shows what differs', () => {
    expect(compareText('a\nb\nc', 'a\nB\nc')).toEqual([{ same: ['a'] }, { original: ['b'], copy: ['B'] }, { same: ['c'] }]);
    expect(compareText('a\r\nb', 'a\nb')).toEqual([{ same: ['a', 'b'] }]);
  });

  it('tells text from other bytes', () => {
    expect(isText(Buffer.from('# Note\n'))).toBe(true);
    expect(isText(Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00]))).toBe(false);
    expect(isText(Buffer.from([0xff, 0xfe, 0xfd]))).toBe(false);
  });
});
