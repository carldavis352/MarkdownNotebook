import { describe, expect, it } from 'vitest';
import type { TreeFolder, TreeNode } from '../api/notebook-api';
import { describeContents, devicePathOf, findNode, folderContents, folderPaths, isPrivate, movedPath, nameProblem, nodeLabel, noteTitle, sortTree, TREE_SORTS, withFiles, type DisplayFolder, type TreeFile } from './tree-model';

const note = (path: string, modifiedMs = 0, createdMs = 0): TreeNode => ({ type: 'note', path, name: noteTitle(path), modifiedMs, createdMs });
const folder = (path: string, children: TreeNode[], otherFiles = 0): TreeFolder => ({ type: 'folder', path, name: path.split('/').pop()!, children, otherFiles });

const tree = folder('', [
  folder('Recipes', [note('Recipes/Tomato soup.md', 30, 10), note('Recipes/Apple cake.md', 10, 30)], 2),
  folder('Daily', [note('Daily/2026-03-02.md'), note('Daily/2026-03-14.md')]),
  note('Welcome.md', 20, 20),
]);
const names = (nodes: TreeNode[]): string[] => nodes.map((n) => n.name);

describe('sorting the tree', () => {
  it('has the original seven orders, journal first by default', () => {
    expect(TREE_SORTS.map((s) => s.label)).toEqual([
      'Journal first, then name',
      'File name (A to Z)',
      'File name (Z to A)',
      'Modified time (new to old)',
      'Modified time (old to new)',
      'Created time (new to old)',
      'Created time (old to new)',
    ]);
  });

  it('keeps folders first, by name, and by default puts dated notes first, newest first', () => {
    const mixed = [note('Zinnia.md'), note('2026-03-02.md'), note('Apple.md'), note('2026-03-14.md'), folder('Daily', [])];
    expect(names(sortTree(mixed, 'default'))).toEqual(['Daily', '2026-03-14', '2026-03-02', 'Apple', 'Zinnia']);
    expect(names(sortTree(mixed, 'name-asc'))).toEqual(['Daily', '2026-03-02', '2026-03-14', 'Apple', 'Zinnia']);
    const sorted = sortTree(tree.children, 'default');
    expect(names(sorted)).toEqual(['Daily', 'Recipes', 'Welcome']);
    expect(names((sorted[0] as TreeFolder).children)).toEqual(['2026-03-14', '2026-03-02']);
    expect(names((sorted[1] as TreeFolder).children)).toEqual(['Apple cake', 'Tomato soup']);
  });

  it('shows a note by its title when it has one', () => {
    expect(nodeLabel({ ...(note('Soup.md') as object), title: 'Tomato soup' } as TreeNode)).toBe('Tomato soup');
    expect(nodeLabel(note('Soup.md'))).toBe('Soup');
  });

  it('sorts by name backwards, and by modified or created time', () => {
    expect(names(sortTree(tree.children, 'name-desc'))).toEqual(['Recipes', 'Daily', 'Welcome']);
    expect(names((sortTree(tree.children, 'name-desc')[0] as TreeFolder).children)).toEqual(['Tomato soup', 'Apple cake']);
    expect(names((sortTree(tree.children, 'modified-new')[1] as TreeFolder).children)).toEqual(['Tomato soup', 'Apple cake']);
    expect(names((sortTree(tree.children, 'created-new')[1] as TreeFolder).children)).toEqual(['Apple cake', 'Tomato soup']);
    expect(names(sortTree(tree.children, 'modified-old')).slice(0, 2)).toEqual(['Daily', 'Recipes']);
  });
});

describe('tree helpers', () => {
  it('finds nodes and lists folders', () => {
    expect(findNode(tree, 'Recipes/Apple cake.md')?.name).toBe('Apple cake');
    expect(findNode(tree, 'Recipes/Nothing.md')).toBeNull();
    expect(folderPaths(tree)).toEqual(['', 'Recipes', 'Daily']);
  });

  it('says what a folder holds', () => {
    expect(describeContents(folderContents(tree.children[0] as TreeFolder))).toBe('It holds 2 notes and 2 other files.');
    expect(describeContents(folderContents(tree))).toBe('It holds 5 notes, 2 folders and 2 other files.');
    expect(describeContents(folderContents(folder('Empty', [])))).toBe('It is empty.');
  });

  it('checks names before they are sent', () => {
    expect(nameProblem('Spring planting')).toBeNull();
    expect(nameProblem('  ')).toMatch(/Type a name/);
    expect(nameProblem('a/b')).toMatch(/cannot contain/);
    expect(nameProblem('.hidden')).toMatch(/dot/);
    expect(nameProblem('Plans.')).toMatch(/end/);
  });

  it('follows a folder move', () => {
    expect(movedPath('Recipes/Soup.md', 'Recipes', 'Kitchen/Recipes')).toBe('Kitchen/Recipes/Soup.md');
    expect(movedPath('Recipes 2/Soup.md', 'Recipes', 'Kitchen')).toBe('Recipes 2/Soup.md');
  });
});

describe('the private folder', () => {
  it('is the top folder named private, in any case', () => {
    expect(isPrivate('private/Recipes/Tomato soup.md')).toBe(true);
    expect(isPrivate('Private')).toBe(true);
    expect(isPrivate('Recipes/private/x.md')).toBe(false);
    expect(isPrivate('private.md')).toBe(false);
  });
});

describe('files in the tree', () => {
  const files = [
    { path: 'Recipes/soup.png', size: 1, kind: 'image' as const, modifiedMs: 40, createdMs: 40 },
    { path: 'attachments/Seed list.pdf', size: 1, kind: 'pdf' as const, modifiedMs: 5, createdMs: 5 },
    { path: 'notes.txt', size: 1, kind: 'text' as const, modifiedMs: 1, createdMs: 1 },
  ];

  it('places each file in its folder, after its notes, by default', () => {
    const shown = sortTree(withFiles(tree, files), 'default');
    expect(shown.map((n) => n.name)).toEqual(['attachments', 'Daily', 'Recipes', 'Welcome', 'notes.txt']);
    const recipes = shown[2] as DisplayFolder;
    expect(recipes.children.map((n) => `${n.type}:${n.name}`)).toEqual(['note:Apple cake', 'note:Tomato soup', 'file:soup.png']);
    // A folder the tree doesn't have, holding only files, is brought along (marked: only elsewhere).
    expect(shown[0]).toMatchObject({ type: 'folder', path: 'attachments', virtual: true });
  });

  it('mixes notes and files in every other order', () => {
    const recipes = sortTree(withFiles(tree, files), 'modified-new')[2] as DisplayFolder;
    expect(recipes.children.map((n) => n.name)).toEqual(['soup.png', 'Tomato soup', 'Apple cake']);
  });

  it('lists files another device has, dimmed, unless this computer has them too', () => {
    const away: TreeFile = { type: 'file', path: 'Scans/receipt.pdf', name: 'receipt.pdf', size: 9, kind: 'pdf', onServer: false, device: 'Laptop' };
    const again: TreeFile = { ...away, path: 'notes.txt', name: 'notes.txt' };
    const shown = withFiles(tree, files, [away, again]);
    expect(shown.find((n) => n.path === 'Scans')).toMatchObject({ virtual: true, children: [{ path: 'Scans/receipt.pdf', onServer: false }] });
    expect(shown.filter((n) => n.path === 'notes.txt')).toEqual([expect.not.objectContaining({ onServer: false })]);
  });
});

describe('devicePathOf', () => {
  it("writes a path the way the other device's folder is written", () => {
    expect(devicePathOf('C:\\Users\\you\\Notes\\', 'Scans/receipt.pdf')).toBe('C:\\Users\\you\\Notes\\Scans\\receipt.pdf');
    expect(devicePathOf('/home/you/Notes/', 'Scans/receipt.pdf')).toBe('/home/you/Notes/Scans/receipt.pdf');
    expect(devicePathOf('/', 'a.pdf')).toBe('/a.pdf');
    expect(devicePathOf('', 'a.pdf')).toBe('');
  });
});
