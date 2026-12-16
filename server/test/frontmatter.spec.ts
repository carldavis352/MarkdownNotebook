import { describe, expect, it } from 'vitest';
import { bodyOf, hasFrontmatter, isPropertyKey, MAX_LINE, readProperties, removeProperty, renameProperty, setProperty, tagsOf, unreadLines, yamlValue } from '../src/notes/frontmatter.js';
import { bestTime, timeLimit } from './timing.js';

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

const body = (text: string) => text.slice(text.indexOf('\n---\n', 4) + 5);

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

describe('changing properties', () => {
  it('changes only the line of the key it is asked to', () => {
    const next = setProperty(NOTE, 'title', 'Summer planting');
    expect(next).toBe(NOTE.replace('title: Spring planting', 'title: Summer planting'));
  });

  it('keeps a list in the style it was written in', () => {
    expect(setProperty(NOTE, 'tags', ['garden', 'plans', 'beds'])).toBe(NOTE.replace('tags: [garden, plans]', 'tags: [garden, plans, beds]'));
    const blocks = setProperty(NOTE, 'aliases', ['Plan']);
    expect(blocks).toBe(NOTE.replace('aliases:\n  - Planting plan\n  - "Beds: spring"', 'aliases:\n  - Plan'));
  });

  it('adds a new key at the end of the frontmatter, and leaves the body alone', () => {
    const next = setProperty(NOTE, 'status', 'sown');
    expect(next).toContain('rating: 4\nstatus: sown\n---\n');
    expect(body(next)).toBe(body(NOTE));
    expect(readProperties(next).map((p) => p.key)).toContain('weather');
  });

  it('adds frontmatter to a note without any, keeping the note byte for byte', () => {
    const plain = '# Soup\r\n\r\nServes 4.\r\n';
    expect(setProperty(plain, 'tags', ['recipe'])).toBe(`---\r\ntags: [recipe]\r\n---\r\n${plain}`);
  });

  it('keeps Windows line endings, and every other line, as they were', () => {
    const crlf = NOTE.replace(/\n/g, '\r\n');
    const next = setProperty(crlf, 'date', '2026-03-09');
    expect(next).toBe(crlf.replace('date: 2026-03-02', 'date: 2026-03-09'));
  });

  it('removes and renames keys, touching nothing else', () => {
    expect(removeProperty(NOTE, 'aliases')).toBe(NOTE.replace('aliases:\n  - Planting plan\n  - "Beds: spring"\n', ''));
    expect(removeProperty(NOTE, 'missing')).toBe(NOTE);
    expect(renameProperty(NOTE, 'rating', 'stars')).toBe(NOTE.replace('rating: 4', 'stars: 4'));
    // Not onto a key that is already there.
    expect(renameProperty(NOTE, 'rating', 'title')).toBe(NOTE);
  });

  it('writes back what it reads, quoting only where YAML needs it', () => {
    for (const value of ['plain words', 'Beds: spring', '#not-a-comment', ' padded ', 'a "quote"', 'it\'s', '[not a list]', '2026-03-02', 'true']) {
      const text = setProperty('---\n---\n', 'k', value);
      expect(readProperties(text)[0]?.value).toBe(value);
    }
    expect(yamlValue('plain words')).toBe('plain words');
    expect(yamlValue('Beds: spring')).toBe('"Beds: spring"');
    const list = setProperty('', 'tags', ['a, b', 'c']);
    expect(readProperties(list)[0]?.items).toEqual(['a, b', 'c']);
  });

  it('refuses keys it could not read back', () => {
    expect(isPropertyKey('due date')).toBe(true);
    expect(isPropertyKey('a: b')).toBe(false);
    expect(isPropertyKey('-x')).toBe(false);
    expect(() => setProperty(NOTE, 'bad: key', 'x')).toThrow();
  });
});

// Search reads every note's properties, so text built to make patterns backtrack must still be
// quick: a 40 KB line took seconds before. (The bound is generous for CI.)
describe('frontmatter written to be slow to read', () => {
  const spaces = ' '.repeat(200_000);
  const timed = (text: string): number => bestTime(() => readProperties(text));

  it('reads long runs of spaces quickly', () => {
    for (const line of [`a${spaces}x`, `a${spaces}`, `a:${spaces}x`, `a b${spaces}:x`, `${spaces}-${spaces}x`]) {
      expect(timed(`---\n${line}\n---\n`)).toBeLessThan(timeLimit());
      expect(timed(`---\nlist:\n  -${line}\n---\n`)).toBeLessThan(timeLimit());
    }
    expect(timed(`---\n${`k${spaces}\n`.repeat(20)}---\n`)).toBeLessThan(timeLimit());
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

describe('nothing in the frontmatter is out of sight', () => {
  it('quotes line separators, which some YAML readers take for line breaks', () => {
    for (const c of ['\u0085', '\u2028', '\u2029']) {
      const value = `first${c}second`;
      expect(yamlValue(value)).toBe(`"first\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}second"`);
      const text = setProperty('---\n---\n', 'k', value);
      expect(text.split('\n')).toHaveLength(4);
      expect(readProperties(text)[0]?.value).toBe(value);
      expect(readProperties(setProperty('', 'tags', [value]))[0]?.items).toEqual([value]);
    }
  });

  it('lists the lines that are not a property shown, as written', () => {
    const long = `x${'y'.repeat(MAX_LINE)}: z`;
    const text = `---\ntitle: Shown\n# a comment\n\nhidden text with no key\ntitle: written twice\n  indented under it\n${long}\n---\nBody\n`;
    expect(unreadLines(text)).toEqual(['# a comment', 'hidden text with no key', 'title: written twice', '  indented under it', long]);
    expect(unreadLines(NOTE)).toEqual(['# a comment the app must keep']);
    expect(unreadLines('No frontmatter\nhere: x\n')).toEqual([]);
  });

  it('refuses a value too long to read back, and puts a long list one item a line', () => {
    expect(() => setProperty('', 'notes', 'x'.repeat(MAX_LINE))).toThrow(/too long/);
    const items = Array.from({ length: 600 }, (_, i) => `tag-${i}`);
    const text = setProperty('---\ntags: [a]\n---\n', 'tags', items);
    expect(text).toContain('tags:\n  - tag-0\n');
    expect(readProperties(text)[0]?.items).toEqual(items);
  });
});

describe('a note that starts with a byte order mark (as some Windows programs write it)', () => {
  const BOM = String.fromCharCode(0xfeff);
  const note = `${BOM}---\r\ntitle: Seeds\r\ntags: [garden]\r\n---\r\n# Seeds\r\n`;

  it('reads its frontmatter, and changes a property in place, keeping the mark first', () => {
    expect(readProperties(note).map((p) => p.key)).toEqual(['title', 'tags']);
    expect(bodyOf(note)).toBe('# Seeds\r\n');
    expect(setProperty(note, 'status', 'sown')).toBe(`${BOM}---\r\ntitle: Seeds\r\ntags: [garden]\r\nstatus: sown\r\n---\r\n# Seeds\r\n`);
  });

  it('gets new frontmatter below the mark', () => {
    expect(setProperty(`${BOM}# Seeds\n`, 'status', 'sown')).toBe(`${BOM}---\nstatus: sown\n---\n# Seeds\n`);
  });
});
