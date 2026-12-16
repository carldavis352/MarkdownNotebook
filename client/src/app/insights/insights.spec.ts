import { describe, expect, it } from 'vitest';
import { tagChips, tagQuery } from './insights';

describe('tag chips', () => {
  it('searches for a tag, in quotes when it has spaces, and not at all with a quote mark', () => {
    expect(tagQuery('garden')).toBe('tag:garden');
    expect(tagQuery('seed swap')).toBe('tag:"seed swap"');
    expect(tagQuery('say "hi"')).toBeNull();
  });

  it('shows the most used tags, A to Z, and every tag when asked', () => {
    const tags = [
      { tag: 'zinnia', count: 9 },
      { tag: 'apple', count: 1 },
      { tag: 'Basil', count: 5 },
      { tag: 'bad "one"', count: 50 },
    ];
    expect(tagChips(tags, false, 2).map((t) => t.tag)).toEqual(['Basil', 'zinnia']);
    expect(tagChips(tags, true, 2).map((t) => t.tag)).toEqual(['apple', 'Basil', 'zinnia']);
  });
});
