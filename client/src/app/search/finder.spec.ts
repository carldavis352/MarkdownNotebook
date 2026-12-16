import { describe, expect, it } from 'vitest';
import { allFiles, createPath, rank, score, type Findable } from './finder';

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

describe('finding by title, and files', () => {
  it('finds a note by its title as well as its file name', () => {
    const titled: Findable = { path: 'Recipes/soup-1.md', name: 'soup-1', title: 'Roast tomato soup', modifiedMs: 0 };
    expect(score(titled, 'roast tomato soup')).toBe(100);
    expect(score(titled, 'soup-1')).toBe(100);
    expect(score(titled, 'beans')).toBe(0);
  });

  it('lists files by their whole name, with their kind for the icon', () => {
    const files = allFiles([{ path: 'attachments/Seed list.pdf', size: 1, kind: 'pdf', modifiedMs: 5 }]);
    expect(files).toEqual([{ path: 'attachments/Seed list.pdf', name: 'Seed list.pdf', modifiedMs: 5, file: 'pdf' }]);
    expect(rank([...notes, ...files], 'seed list', 5).map((x) => x.path)).toEqual(['attachments/Seed list.pdf']);
  });
});
