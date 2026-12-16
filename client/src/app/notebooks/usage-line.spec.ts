import { describe, expect, it } from 'vitest';
import { usageLine } from './notebook-switcher';

describe('a notebook size line', () => {
  const u = { files: 34, bytes: 1_250_000, historyBytes: 0, elsewhere: [], partial: false, measuredAt: '' };
  it('says the room it takes, and its history apart', () => {
    expect(usageLine(u)).toBe('1.2 MB in 34 files');
    expect(usageLine({ ...u, files: 1, historyBytes: 400 * 1024 })).toBe('1.2 MB in 1 file, plus 400 KB of version history');
    expect(usageLine({ ...u, partial: true })).toBe('1.2 MB in over 34 files');
  });
  it('and what only other computers keep', () => {
    expect(usageLine({ ...u, elsewhere: [{ device: 'Kit laptop', files: 2, bytes: 3 * 1024 * 1024 }, { device: 'Desk', files: 0, bytes: 0 }] })).toBe('1.2 MB in 34 files · 3.0 MB only on Kit laptop');
  });
});
