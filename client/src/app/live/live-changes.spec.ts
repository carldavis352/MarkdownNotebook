import { describe, expect, it } from 'vitest';
import { movedTo, touches, type Change } from './live-changes';

const change = (paths: string[], moves?: Change['moves']): Change => ({ paths, moves, origin: null });

describe('which changes matter to the open note', () => {
  it('is touched by its own path, or a folder it is in', () => {
    expect(touches(change(['Recipes/Soup.md']), 'Recipes/Soup.md')).toBe(true);
    expect(touches(change(['Recipes']), 'Recipes/Soup.md')).toBe(true);
    expect(touches(change(['Recipe']), 'Recipes/Soup.md')).toBe(false);
    expect(touches(change(['Recipes/Soup.md.bak']), 'Recipes/Soup.md')).toBe(false);
  });

  it('follows a move of the note or its folder', () => {
    expect(movedTo(change([], [{ from: 'Recipes/Soup.md', to: 'Soup.md' }]), 'Recipes/Soup.md')).toBe('Soup.md');
    expect(movedTo(change([], [{ from: 'Recipes', to: 'Kitchen/Recipes' }]), 'Recipes/Soup.md')).toBe('Kitchen/Recipes/Soup.md');
    expect(movedTo(change([], [{ from: 'Recipe', to: 'X' }]), 'Recipes/Soup.md')).toBeNull();
    expect(movedTo(change(['Recipes/Soup.md']), 'Recipes/Soup.md')).toBeNull();
  });
});
