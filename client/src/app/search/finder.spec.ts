import { describe, expect, it } from 'vitest';
import { createPath, rank, score, type Findable } from './finder';

const n = (path: string, modifiedMs = 0): Findable => ({ path, name: path.slice(path.lastIndexOf('/') + 1, -3), modifiedMs });
const notes = [
  n('Recipes/Tomato soup.md', 1),
  n('Garden Journal/Tomatoes.md', 2),
  n('Garden Journal/Sowing tomato seeds.md', 3),
  n('Recipes/Soup stock.md', 4),
  n('Tomato.md', 0),
];

describe('find or create', () => {
  it('puts the exact name first, then names starting with it, then names containing it', () => {
    expect(rank(notes, 'tomato', 10).map((x) => x.path)).toEqual([
      'Tomato.md',
      'Garden Journal/Tomatoes.md',
      'Recipes/Tomato soup.md',
      'Garden Journal/Sowing tomato seeds.md',
    ]);
  });

  it('matches every word, the folder, or letters in order', () => {
    expect(score(n('Recipes/Tomato soup.md'), 'soup tom')).toBe(60);
    expect(score(n('Recipes/Tomato soup.md'), 'recipes tomato')).toBe(50);
    expect(score(n('Recipes/Tomato soup.md'), 'tmsp')).toBe(20);
    expect(score(n('Recipes/Tomato soup.md'), 'zzz')).toBe(0);
  });

  it('lists the most recently changed notes when nothing is typed', () => {
    expect(rank(notes, '', 2).map((x) => x.path)).toEqual(['Recipes/Soup stock.md', 'Garden Journal/Sowing tomato seeds.md']);
  });

  it('makes a bare name beside the open note, and a path from the top', () => {
    expect(createPath('Bread', 'Recipes')).toBe('Recipes/Bread.md');
    expect(createPath('Bread', '')).toBe('Bread.md');
    expect(createPath('/Meetings/Seed swap.md ', 'Recipes')).toBe('Meetings/Seed swap.md');
    expect(createPath('Meetings\\Seed swap', '')).toBe('Meetings/Seed swap.md');
    expect(createPath('   ', 'Recipes')).toBeNull();
    expect(createPath('a//b', '')).toBeNull();
  });
});
