import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkPath, confirmOnDisk, isSameEntry, locate, nameOf, nameProblem, NotebookError, parentOf } from '../src/notes/paths.js';
import { deleteFolder, moveFolder } from '../src/notes/folders.js';
import { deleteNote, moveNote, readNote } from '../src/notes/notes.js';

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

  it('refuses every name Windows reserves for a device, in any case and with any extension', () => {
    for (const name of ['COM\u00b9', 'com\u00b2.md', 'LPT\u00b3.txt', 'lpt\u00b9', 'CONIN$', 'conin$.md', 'CONOUT$.md', 'Clock$', 'clock$.md', 'com0.md', 'Lpt9', 'CON .md', 'aux  .md', 'nul .txt']) {
      expect(nameProblem(name), name).toMatch(/reserves/);
    }
    for (const name of ['Console.md', 'Common room.md', 'Clocks.md', 'COM10.md', 'conin.md', 'Lptx.md', 'Con men.md']) {
      expect(nameProblem(name), name).toBeNull();
    }
  });

  it('refuses names that may be Windows short (8.3) names, and keeps other names with ~', () => {
    for (const name of ['GIT-LI~1', 'OBSIDI~1', 'NOTEBO~12', 'Draft~1.md', 'SPRING~2.MD']) {
      expect(nameProblem(name), name).toMatch(/short names/);
    }
    refused('GIT-LI~1/config.md');
    for (const name of ['~Draft.md', 'Soup~.md', 'a~b.md', 'Plan ~ 2026.md', 'Version~2a.md', '~1 idea.md']) {
      expect(nameProblem(name), name).toBeNull();
    }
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

/** A folder that is a link to `target`, or false when this machine doesn't allow links. */
function link(target: string, at: string): boolean {
  try {
    symlinkSync(target, at, 'junction');
    return true;
  } catch {
    return false;
  }
}

describe('locate, by the names on disk', () => {
  it('refuses a path that reaches a dot folder by another name, such as a link inside the notebook', () => {
    const root = mkdtempSync(join(tmpdir(), 'notebook-alias-'));
    mkdirSync(join(root, '.git'));
    writeFileSync(join(root, '.git', 'config.md'), 'tool');
    if (!link(join(root, '.git'), join(root, 'Plain'))) return;
    expect(() => locate(root, 'Plain/config.md', 'note')).toThrow(/another name/);
    expect(() => locate(root, 'Plain', 'folder')).toThrow(/another name/);
  });

  it('accepts a different case, which a disk that ignores case finds', () => {
    const root = mkdtempSync(join(tmpdir(), 'notebook-case-'));
    mkdirSync(join(root, 'Plans'));
    writeFileSync(join(root, 'Plans', 'Soup.md'), 'soup');
    expect(locate(root, 'plans/SOUP.md', 'note')).toBe(join(root, 'plans', 'SOUP.md'));
  });

  it.runIf(process.platform === 'win32')('refuses Windows short names for dot folders (.git, .obsidian, .notebook)', () => {
    const root = mkdtempSync(join(tmpdir(), 'notebook-short-'));
    mkdirSync(join(root, '.git-like'));
    writeFileSync(join(root, '.git-like', 'secret.md'), 'tool');
    mkdirSync(join(root, '.obsidian'));
    writeFileSync(join(root, '.obsidian', 'workspace.md'), 'tool');
    if (!existsSync(join(root, 'GIT-LI~1'))) return; // short names are turned off on this disk
    for (const path of ['GIT-LI~1/secret.md', 'OBSIDI~1/workspace.md', 'git-li~1/secret.md']) {
      expect(() => readNote(root, path), path).toThrow(NotebookError);
      expect(() => deleteNote(root, path), path).toThrow(NotebookError);
      expect(() => moveNote(root, path, 'Taken.md'), path).toThrow(NotebookError);
    }
    expect(() => deleteFolder(root, 'GIT-LI~1')).toThrow(NotebookError);
    expect(() => moveFolder(root, 'OBSIDI~1', 'Taken')).toThrow(NotebookError);
    // Without the name rule, the names on disk still give it away.
    const names = ['GIT-LI~1', 'secret.md'];
    expect(() => confirmOnDisk(root, names.join('/'), names, join(root, ...names))).toThrow(/another name/);
    expect(() => confirmOnDisk(root, 'OBSIDI~1', ['OBSIDI~1'], join(root, 'OBSIDI~1'))).toThrow(/another name/);
    expect(readdirSync(root).sort()).toEqual(['.git-like', '.obsidian']);
    rmSync(root, { recursive: true });
  });
});

describe('moving onto a name that differs only in case', () => {
  it('renames on a disk that ignores case, and refuses to overwrite where the names are two files', () => {
    const root = mkdtempSync(join(tmpdir(), 'notebook-move-case-'));
    writeFileSync(join(root, 'Soup.md'), 'mine');
    writeFileSync(join(root, 'soup.md'), 'theirs'); // the same file where case is ignored
    mkdirSync(join(root, 'Plans'));
    mkdirSync(join(root, 'plans'), { recursive: true });
    const twoFiles = readdirSync(root).length === 4;
    expect(isSameEntry(join(root, 'Soup.md'), join(root, 'soup.md'))).toBe(!twoFiles);
    if (twoFiles) {
      expect(() => moveNote(root, 'Soup.md', 'soup.md')).toThrow(/already exists/);
      expect(() => moveFolder(root, 'Plans', 'plans')).toThrow(/already exists/);
      expect(readNote(root, 'soup.md').content).toBe('theirs');
      expect(readNote(root, 'Soup.md').content).toBe('mine');
    } else {
      expect(moveNote(root, 'Soup.md', 'SOUP.md').path).toBe('SOUP.md');
      expect(readdirSync(root)).toContain('SOUP.md');
      moveFolder(root, 'Plans', 'PLANS');
      expect(readdirSync(root)).toContain('PLANS');
    }
  });
});
