import { describe, expect, it } from 'vitest';
import { noteHref } from './note-link';

describe('a link to a note', () => {
  it('encodes the path, so the link opens that note and nothing else', () => {
    const path = 'Garden Journal/Beans & peas #2?x=1%.md';
    const href = noteHref(path);
    expect(href).toBe('?note=Garden+Journal/Beans+%26+peas+%232%3Fx%3D1%25.md');
    expect(new URLSearchParams(href).get('note')).toBe(path);
    expect(new URLSearchParams(noteHref('a+b.md')).get('note')).toBe('a+b.md');
  });
});
