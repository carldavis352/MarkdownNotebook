import { describe, expect, it } from 'vitest';
import { excludeLines } from './notebook-settings';

describe('the not-synced list', () => {
  it('is one path or pattern a line, blank lines dropped', () => {
    expect(excludeLines('Private/**\r\n\n  *.tmp  \n')).toEqual(['Private/**', '*.tmp']);
    expect(excludeLines('')).toEqual([]);
  });
});
