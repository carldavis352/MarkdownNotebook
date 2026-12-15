import { describe, expect, it } from 'vitest';
import { bodyOf, hasFrontmatter, MAX_LINE, readProperties, tagsOf } from '../src/notes/frontmatter.js';

const NOTE = [
  '---',
  'title: Spring planting',
  '# a comment the app must keep',
  'tags: [garden, plans]',
  'date: 2026-03-02',
  'aliases:',
  '  - Planting plan',
  '  - "Beds: spring"',
  'weather:',
  '  rain: light',
  '  wind: none',
  'summary: |',
  '  Two lines',
  '  of text',
  '',
  'rating: 4',
  '---',
  '',
  '# Spring planting',
  '',
  'title: this is body text, not a property',
  '---',
  '',
].join('\n');

describe('reading properties', () => {
  it('reads text, inline lists, block lists and leaves anything else as written', () => {
    expect(readProperties(NOTE)).toEqual([
      { key: 'title', kind: 'text', value: 'Spring planting', items: [], inline: false },
      { key: 'tags', kind: 'list', value: '', items: ['garden', 'plans'], inline: true },
      { key: 'date', kind: 'text', value: '2026-03-02', items: [], inline: false },
      { key: 'aliases', kind: 'list', value: '', items: ['Planting plan', 'Beds: spring'], inline: false },
      { key: 'weather', kind: 'complex', value: '  rain: light\n  wind: none', items: [], inline: false },
      { key: 'summary', kind: 'complex', value: '|\n  Two lines\n  of text', items: [], inline: false },
      { key: 'rating', kind: 'text', value: '4', items: [], inline: false },
    ]);
    expect(tagsOf(readProperties(NOTE))).toEqual(['garden', 'plans']);
  });

  it('finds no properties without a closed frontmatter block at the very top', () => {
    expect(readProperties('# Note\n---\ntitle: x\n---\n')).toEqual([]);
    expect(readProperties('---\ntitle: never closed\n')).toEqual([]);
    expect(hasFrontmatter('---\r\ntitle: x\r\n---\r\nBody')).toBe(true);
  });

  it('takes tags written in other ways', () => {
    expect(tagsOf(readProperties('---\ntags: garden\n---\n'))).toEqual(['garden']);
    expect(tagsOf(readProperties('---\ntags: "#garden, #veg/peas"\n---\n'))).toEqual(['garden', 'veg/peas']);
    expect(tagsOf(readProperties('---\ntag:\n- one\n- two\n---\n'))).toEqual(['one', 'two']);
  });

  it('gives the text below the frontmatter', () => {
    expect(bodyOf('---\na: 1\n---\nBody\n')).toBe('Body\n');
    expect(bodyOf('No frontmatter')).toBe('No frontmatter');
  });
});

// Search reads every note's properties, so text built to make patterns backtrack must still be
// quick: a 40 KB line took seconds before. (The bound is generous for CI.)
describe('frontmatter written to be slow to read', () => {
  const SLOW = 1500;
  const spaces = ' '.repeat(200_000);
  const timed = (text: string): number => {
    const started = performance.now();
    readProperties(text);
    return performance.now() - started;
  };

  it('reads long runs of spaces quickly', () => {
    for (const line of [`a${spaces}x`, `a${spaces}`, `a:${spaces}x`, `a b${spaces}:x`, `${spaces}-${spaces}x`]) {
      expect(timed(`---\n${line}\n---\n`)).toBeLessThan(SLOW);
      expect(timed(`---\nlist:\n  -${line}\n---\n`)).toBeLessThan(SLOW);
    }
    expect(timed(`---\n${`k${spaces}\n`.repeat(20)}---\n`)).toBeLessThan(SLOW);
  });

  it('leaves lines over the limit unread, and still reads the rest', () => {
    const long = `notes: ${'x'.repeat(MAX_LINE)}`;
    expect(readProperties(`---\ntitle: Kept\n${long}\nlist:\n  - ${'y'.repeat(MAX_LINE)}\n---\n`)).toEqual([
      { key: 'title', kind: 'text', value: 'Kept', items: [], inline: false },
      { key: 'list', kind: 'complex', value: `  - ${'y'.repeat(MAX_LINE)}`, items: [], inline: false },
    ]);
  });

  it('still reads keys with spaces and values with trailing spaces', () => {
    expect(readProperties('---\ndue date \t:   2026-03-02  \nnot:a key\n:\n---\n')).toEqual([
      { key: 'due date', kind: 'text', value: '2026-03-02', items: [], inline: false },
    ]);
  });
});
