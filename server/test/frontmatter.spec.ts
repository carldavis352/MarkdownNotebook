import { describe, expect, it } from 'vitest';
import { bodyOf, hasFrontmatter, readProperties, tagsOf } from '../src/notes/frontmatter.js';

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
