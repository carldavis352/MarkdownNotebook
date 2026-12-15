import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkPath, locate, nameOf, nameProblem, NotebookError, parentOf } from '../src/notes/paths.js';

const refused = (path: unknown, kind: 'note' | 'folder' = 'note'): string => {
  try {
    checkPath(path, kind);
  } catch (err) {
    expect(err).toBeInstanceOf(NotebookError);
    expect((err as NotebookError).code).toBe('BAD_PATH');
    return (err as Error).message;
  }
  throw new Error(`accepted ${String(path)}`);
};

describe('note and folder paths', () => {
  it('accepts ordinary names, spaces, accents and apostrophes', () => {
    expect(checkPath('Garden Journal/Spring planting.md', 'note')).toEqual(['Garden Journal', 'Spring planting.md']);
    expect(checkPath("Recipes/Kit's crème brûlée (2).md", 'note')).toHaveLength(2);
    expect(checkPath('Garden Journal/2026', 'folder')).toHaveLength(2);
  });

  it('refuses anything that could leave the notebook', () => {
    refused('../outside.md');
    refused('Garden Journal/../../outside.md');
    refused('/etc/notes.md');
    refused('C:/Users/you/notes.md');
    refused('c:notes.md');
    refused('Garden Journal\\Spring planting.md');
    refused('Garden\0Journal/x.md');
  });

  it('refuses tool folders, odd names and names Windows treats specially', () => {
    expect(refused('.git/config.md')).toContain('dot');
    refused('.obsidian/workspace.md');
    refused('Garden Journal/.hidden.md');
    refused('Garden Journal//Spring.md');
    refused('Garden Journal /x.md');
    refused('Notes./x.md');
    refused('CON.md');
    refused('lpt1/x.md');
    refused('What?.md');
    refused('a|b.md');
    refused('', 'folder');
    refused(42);
  });

  it('only takes .md files as notes', () => {
    expect(refused('Garden Journal/seed-tray.svg')).toContain('.md');
    refused('Garden Journal');
    expect(checkPath('Recipes/Soup.MD', 'note')).toHaveLength(2);
  });

  it('says why a name is refused', () => {
    expect(nameProblem('Soup')).toBeNull();
    expect(nameProblem('a/b')).toMatch(/cannot contain/);
    expect(nameProblem(' Soup')).toMatch(/space/);
    expect(nameProblem('x'.repeat(201))).toMatch(/longer/);
  });

  it('splits paths', () => {
    expect(parentOf('Garden Journal/Spring planting.md')).toBe('Garden Journal');
    expect(parentOf('Welcome.md')).toBe('');
    expect(nameOf('Garden Journal/Spring planting.md')).toBe('Spring planting.md');
  });
});

describe('locate', () => {
  it('finds paths inside the notebook, and the notebook itself only when asked', () => {
    const root = mkdtempSync(join(tmpdir(), 'notebook-paths-'));
    expect(locate(root, 'Garden Journal/New.md', 'note')).toBe(join(root, 'Garden Journal', 'New.md'));
    expect(locate(root, '', 'folder', { allowRoot: true })).toBe(root);
    expect(() => locate(root, '', 'folder')).toThrow(NotebookError);
  });

  it('refuses a folder that is a link to somewhere outside the notebook', () => {
    const base = mkdtempSync(join(tmpdir(), 'notebook-links-'));
    const root = join(base, 'Garden Journal');
    const elsewhere = join(base, 'Elsewhere');
    mkdirSync(root);
    mkdirSync(elsewhere);
    try {
      symlinkSync(elsewhere, join(root, 'Shortcut'), 'junction');
    } catch {
      return; // links need a permission this machine does not give
    }
    expect(() => locate(root, 'Shortcut/Secret.md', 'note')).toThrow(/outside the notebook/);
  });
});
