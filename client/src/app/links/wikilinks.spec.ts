import { describe, expect, it } from 'vitest';
import { findWikilinks, newNotePath, NoteIndex, splitLink, typedLink } from './wikilinks';

const index = new NoteIndex(['Soup.md', 'Recipes/Soup.md', 'Old/Recipes/Soup.md', 'Recipes/Basil pesto.md', 'Garden Journal/Seed swap.md']);

describe('wikilinks', () => {
  it('finds notes like Obsidian (the same cases as the server)', () => {
    expect(index.resolve('soup')).toBe('Soup.md');
    expect(index.resolve('Recipes/Soup')).toBe('Recipes/Soup.md');
    expect(index.resolve('recipes/soup.md')).toBe('Recipes/Soup.md');
    expect(index.resolve('Old/Recipes/Soup')).toBe('Old/Recipes/Soup.md');
    expect(index.resolve('Journal/Seed swap')).toBeNull();
    expect(index.resolve('Garden Journal/Seed swap')).toBe('Garden Journal/Seed swap.md');
    expect(index.resolve('Basil pesto')).toBe('Recipes/Basil pesto.md');
    expect(index.resolve('Nothing')).toBeNull();
  });

  it('splits a link into its parts', () => {
    expect(splitLink(' Recipes/Soup.md#Method|see #3 ')).toEqual({ target: 'Recipes/Soup', heading: 'Method', label: 'see #3' });
    expect(findWikilinks('a [[x]] b ![[y|z]] [[ ]] [[p\nq]] [[r[s]]').map((l) => [l.target, l.label, l.embed])).toEqual([
      ['x', '', false],
      ['y', 'z', true],
    ]);
  });

  it('suggests notes for a half-typed link, writing a path where the name would find another note', () => {
    expect(index.suggest('sou').map((s) => s.insert)).toEqual(['Soup', 'Recipes/Soup', 'Old/Recipes/Soup']);
    expect(index.suggest('pesto')[0]).toEqual({ name: 'Basil pesto', path: 'Recipes/Basil pesto.md', insert: 'Basil pesto' });
    expect(index.suggest('garden').map((s) => s.path)).toEqual(['Garden Journal/Seed swap.md']);
    expect(typedLink('See [[Tom')).toEqual({ from: 6, query: 'Tom' });
    expect(typedLink('See [[Tom]] and')).toBeNull();
    expect(typedLink('See [[Tom|x')).toBeNull();
    expect(typedLink('no link')).toBeNull();
  });

  it('makes a new note beside the note the link is in, or at the path written', () => {
    expect(newNotePath('Kit Harlow', 'Meetings/Acme Co kickoff.md')).toBe('Meetings/Kit Harlow.md');
    expect(newNotePath('People/Kit Harlow', 'Meetings/Acme Co kickoff.md')).toBe('People/Kit Harlow.md');
    expect(newNotePath('Kit Harlow.md', 'Welcome.md')).toBe('Kit Harlow.md');
  });

  it('reads long, broken links in linear time', () => {
    for (const text of ['[['.repeat(60_000), '[[a'.repeat(40_000), `[[${'a'.repeat(120_000)}`, `[[${'|#'.repeat(60_000)}]]`]) {
      const started = performance.now();
      findWikilinks(text);
      expect(performance.now() - started).toBeLessThan(1500);
    }
  });
});
