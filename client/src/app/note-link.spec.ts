import { describe, expect, it } from 'vitest';
import { noteHref, openFromSearch, takeFind } from './note-link';

describe('a link to a note', () => {
  it('encodes the path, so the link opens that note and nothing else', () => {
    const path = 'Garden Journal/Beans & peas #2?x=1%.md';
    const href = noteHref(path);
    expect(href).toBe('?note=Garden+Journal/Beans+%26+peas+%232%3Fx%3D1%25.md');
    expect(new URLSearchParams(href).get('note')).toBe(path);
    expect(new URLSearchParams(noteHref('a+b.md')).get('note')).toBe('a+b.md');
  });

  it('links other files with ?file=, and reads either back', () => {
    expect(noteHref('attachments/Seed list.pdf')).toBe('?file=attachments/Seed+list.pdf');
    expect(openFromSearch(noteHref('attachments/Seed list.pdf'))).toBe('attachments/Seed list.pdf');
    expect(openFromSearch(noteHref('Garden Journal/Seed swap.md'))).toBe('Garden Journal/Seed swap.md');
    expect(openFromSearch('')).toBeNull();
  });
});

describe('the Find shortcut', () => {
  it('asks for the finder with ?find=1, and is taken out of the address', () => {
    expect(takeFind('http://127.0.0.1:8870/?find=1')).toBe('/');
    expect(takeFind('http://127.0.0.1:8870/?notebook=acme-co&find=1')).toBe('/?notebook=acme-co');
    expect(takeFind('http://127.0.0.1:8870/?note=Welcome.md')).toBeNull();
  });
});
