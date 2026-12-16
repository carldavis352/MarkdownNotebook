import { describe, expect, it } from 'vitest';
import { bestTime, timeLimit } from '../../testing/timing';
import { appendTemplate, applyTemplate, keysOf, missingProperties } from './apply-template';

const MEETING = '---\ntitle: Seed group\ndate: 2026-03-14\nattendees:\n  - Robin Vale\n  - Kit Harlow\n---\n\n# Seed group\n\n## Notes\n';

describe('applying a template to a note', () => {
  it('replace: the note becomes the template exactly', () => {
    expect(applyTemplate('# Old\n', MEETING, 'replace')).toBe(MEETING);
  });

  it('append: adds the properties the note lacks, keeps its own values, and puts the text below', () => {
    const note = '---\ntitle: My own title\n# a comment\ntags: [garden]\n---\n\nWhat we said.\n\n\n';
    expect(appendTemplate(note, MEETING)).toBe(
      '---\ntitle: My own title\n# a comment\ntags: [garden]\ndate: 2026-03-14\nattendees:\n  - Robin Vale\n  - Kit Harlow\n---\n\nWhat we said.\n\n# Seed group\n\n## Notes\n',
    );
  });

  it('append: a note without frontmatter gets the template’s', () => {
    expect(appendTemplate('Just text.\n', '---\nstatus: open\n---\n# Heading\n')).toBe('---\nstatus: open\n---\n\nJust text.\n\n# Heading\n');
  });

  it('append: an empty note becomes the template’s text', () => {
    expect(appendTemplate('', '# Heading\n\nBody\n')).toBe('# Heading\n\nBody\n');
  });

  it('append: properties only leave the note’s text exactly as it was', () => {
    const note = '---\ntitle: A\n---\n\n\nText with a gap.\n\n';
    expect(appendTemplate(note, '---\nstatus: open\n---\n')).toBe('---\ntitle: A\nstatus: open\n---\n\n\nText with a gap.\n');
    // Nothing new at all: the same text, so nothing needs saving.
    expect(appendTemplate('---\ntitle: A\n---\nText\n', '---\ntitle: B\n---\n')).toBe('---\ntitle: A\n---\nText\n');
  });

  it('keeps Windows line endings', () => {
    expect(appendTemplate('---\r\ntitle: A\r\n---\r\nText\r\n', '---\nstatus: open\n---\nMore\n')).toBe('---\r\ntitle: A\r\nstatus: open\r\n---\r\n\r\nText\r\n\r\nMore\r\n');
  });

  it('reads an unclosed --- as a rule, not frontmatter', () => {
    expect(appendTemplate('---\nNot frontmatter\n', '---\nstatus: open\n---\nMore\n')).toBe('---\nstatus: open\n---\n\n---\nNot frontmatter\n\nMore\n');
  });

  it('finds property names, and the lines that belong to each', () => {
    expect(keysOf(['title: A', '  nested: no', 'my key: b', 'http://not-a-key', '- item'])).toEqual(['title', 'my key']);
    expect(missingProperties(['title: A', 'list:', '  - x', '- y', '', 'other: z'], new Set(['title']))).toEqual(['list:', '  - x', '- y', 'other: z']);
    // Names are compared in any case, as the properties panel does.
    expect(missingProperties(['Title: A'], new Set(['title']))).toEqual([]);
  });

  it('takes linear time on frontmatter built to be slow', () => {
    const limit = timeLimit();
    const long = `---\n${'a'.repeat(100_000)}\n${'a '.repeat(50_000)}:\n${'k: v\n'.repeat(20_000)}---\n`;
    expect(bestTime(() => appendTemplate(long, long))).toBeLessThan(limit);
    expect(bestTime(() => appendTemplate(`---\n${'x'.repeat(199)}${' '.repeat(100_000)}\n---\n`, '---\na: b\n---\n'))).toBeLessThan(limit);
  });
});
