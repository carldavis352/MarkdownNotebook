import { describe, expect, it } from 'vitest';
import { frontmatterText, headerProperty, lineCount, textProperty } from './header-text';

describe('the note header', () => {
  it('shows the frontmatter exactly as written, fences, comments and empty keys included', () => {
    const note = '---\ntitle: Spring planting\n# kept for later\nstatus:\ntags: [garden]\n---\n\n# Spring planting\n';
    expect(frontmatterText(note)).toBe('---\ntitle: Spring planting\n# kept for later\nstatus:\ntags: [garden]\n---');
    expect(lineCount(frontmatterText(note))).toBe(6);
  });

  it('reads Windows line breaks as plain ones, and shows nothing for a note without frontmatter', () => {
    expect(frontmatterText('---\r\ntitle: A\r\n---\r\nBody\r\n')).toBe('---\ntitle: A\n---');
    expect(frontmatterText('# Just a note\n')).toBe('');
    // An opening fence that is never closed is a rule on the first line, not frontmatter.
    expect(frontmatterText('---\nNot frontmatter\n')).toBe('');
    expect(lineCount('')).toBe(0);
  });

  it('takes the title and theme from the frontmatter, and only plain text values', () => {
    const note = '---\ntitle: "Robin\'s plans"\ntheme: Planting out\ntags: [a, b]\n---\nBody\n';
    expect(textProperty(note, 'title')).toBe("Robin's plans");
    expect(textProperty(note, 'theme')).toBe('Planting out');
    expect(textProperty(note, 'tags')).toBe('');
    expect(textProperty(note, 'status')).toBe('');
    expect(textProperty('# No frontmatter\ntheme: not a property\n', 'theme')).toBe('');
  });

  it('shows the title the notebook keeps (an older install’s) when the note has none of its own', () => {
    expect(headerProperty('# Seed swap\n', 'title', 'Seed swap with Kit')).toBe('Seed swap with Kit');
    expect(headerProperty('---\ntitle: Robin’s swap\n---\n', 'title', 'Seed swap with Kit')).toBe('Robin’s swap');
    // The note's own property wins even when empty: it was cleared on purpose.
    expect(headerProperty('---\ntitle:\n---\n', 'title', 'Seed swap with Kit')).toBe('');
    expect(headerProperty('# Seed swap\n', 'theme', undefined)).toBe('');
  });
});
