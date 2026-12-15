import { describe, expect, it } from 'vitest';
import { readProperties, setProperty, unreadLines } from './frontmatter';

// The module itself is tested with the server (server/test/frontmatter.spec.ts); this checks the
// web app gets the same one, and that the panel's kind of change keeps the note's body.
describe('properties in the web app', () => {
  it('changes a tag list and nothing else', () => {
    const note = '---\r\ntitle: Soup\r\ntags: [recipe]\r\n---\r\n\r\n# Soup\r\n\r\n- [ ] Buy basil\r\n';
    const next = setProperty(note, 'tags', ['recipe', 'soup']);
    expect(next).toBe(note.replace('tags: [recipe]', 'tags: [recipe, soup]'));
    expect(readProperties(next).find((p) => p.key === 'tags')?.items).toEqual(['recipe', 'soup']);
  });

  it('has the lines the panel shows as written, so none are hidden', () => {
    const note = '---\ntitle: Soup\nsecret line with no key\ntitle: again\n---\nBody\n';
    expect(readProperties(note).map((p) => p.key)).toEqual(['title']);
    expect(unreadLines(note)).toEqual(['secret line with no key', 'title: again']);
  });
});
