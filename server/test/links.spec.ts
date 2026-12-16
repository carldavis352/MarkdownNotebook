import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import { moveNoteKeepingLinks } from '../src/notes/link-updates.js';
import { codeMask, indexNotes, markdownLinks, resolveWikilink, wikilinks } from '../src/notes/links.js';
import { NotebookError } from '../src/notes/paths.js';
import { bestTime, timeLimit } from './timing.js';

/** Whether the disk the tests run on finds a file by another case (Windows and macOS do). */
const ignoresCase = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'notebook-case-'));
  writeFileSync(join(dir, 'Case.txt'), '');
  const found = existsSync(join(dir, 'case.txt'));
  rmSync(dir, { recursive: true });
  return found;
})();

describe('reading links', () => {
  it('finds wikilinks with their parts, and not in code', () => {
    const text = 'See [[Tomato soup]], ![[Seedlings.md#Pots|the pots]] and [[Recipes/Basil pesto|pesto]].\n`[[Not a link]]`\n```\n[[Nor this]]\n```\n[[ #Heading ]] [[a\n]] [[x]y]]';
    const found = wikilinks(text).map((l) => [l.target, l.heading, l.label, l.embed, text.slice(l.targetFrom, l.targetTo)]);
    expect(found).toEqual([
      ['Tomato soup', '', '', false, 'Tomato soup'],
      ['Seedlings', 'Pots', 'the pots', true, 'Seedlings.md'],
      ['Recipes/Basil pesto', '', 'pesto', false, 'Recipes/Basil pesto'],
    ]);
  });

  it('leaves out links in every kind of code, and in HTML comments', () => {
    const text = [
      'A [[Real]] link.',
      '',
      '    [[Indented code]]',
      '',
      '> ```',
      '> [[Fenced in a quote]]',
      '> ```',
      '- item',
      '  ```',
      '  [[Fenced in a list]]',
      '  ```',
      '    - [[Nested item]] stays a link',
      '',
      'Inline `code over',
      'two [[Lines]]` ends.',
      '<!-- [[Commented]]',
      '-->',
      '~~~',
      '[[Tilde]]',
      '~~~',
      'Last [[Too]].',
    ].join('\n');
    expect(wikilinks(text).map((l) => l.target)).toEqual(['Real', 'Nested item', 'Too']);
    expect(markdownLinks('<!-- [a](b.md) -->\n\n    [c](d.md)\n\n[e](f.md)').map((l) => l.href)).toEqual(['f.md']);
  });

  it('lets an unclosed comment hide the rest only when it starts a line', () => {
    expect(wikilinks('Text <!-- not closed [[Shown]]\n\n[[Also shown]]').map((l) => l.target)).toEqual(['Shown', 'Also shown']);
    expect(wikilinks('[[Before]]\n   <!-- open to the end\n[[Hidden]]').map((l) => l.target)).toEqual(['Before']);
    expect(wikilinks('a <!-- x --> [[One]] <!-- y [[Two]]\n<!-- z --> [[Three]]').map((l) => l.target)).toEqual(['One', 'Three']);
    expect(wikilinks('    <!-- four spaces is not a block\n[[Kept]]').map((l) => l.target)).toEqual(['Kept']);
  });

  it('finds Markdown link destinations, in angle brackets and references too', () => {
    const text = '[a](../Recipes/Tomato%20soup.md) [b](<Kit Harlow.md> "title") [c](x_(1).md)\n[ref]: Notes/ref.md\n`[d](no.md)`';
    expect(markdownLinks(text).map((l) => [l.href, l.angle])).toEqual([
      ['../Recipes/Tomato%20soup.md', false],
      ['Kit Harlow.md', true],
      ['x_(1).md', false],
      ['Notes/ref.md', false],
    ]);
  });

  it('finds notes like Obsidian: path, end of a path, then name, shortest path first, any case', () => {
    const index = indexNotes(['Soup.md', 'Recipes/Soup.md', 'Old/Recipes/Soup.md', 'Recipes/Basil pesto.md', 'Garden Journal/Seed swap.md']);
    expect(resolveWikilink(index, 'soup')).toBe('Soup.md');
    expect(resolveWikilink(index, 'Recipes/Soup')).toBe('Recipes/Soup.md');
    expect(resolveWikilink(index, 'recipes/soup.md')).toBe('Recipes/Soup.md');
    expect(resolveWikilink(index, 'Old/Recipes/Soup')).toBe('Old/Recipes/Soup.md');
    expect(resolveWikilink(index, 'journal/seed swap')).toBeNull();
    expect(resolveWikilink(index, 'Journal/Seed swap')).toBeNull();
    expect(resolveWikilink(index, 'Garden Journal/Seed swap')).toBe('Garden Journal/Seed swap.md');
    expect(resolveWikilink(index, 'Basil pesto')).toBe('Recipes/Basil pesto.md');
    expect(resolveWikilink(index, 'Nothing')).toBeNull();
  });

  it('reads long, hostile notes in linear time', () => {
    const texts = [
      '[['.repeat(60_000),
      '[[a'.repeat(40_000),
      `[[${'a'.repeat(120_000)}`,
      `[[${'|#'.repeat(60_000)}]]`,
      '](('.repeat(40_000),
      '](<'.repeat(40_000),
      Array.from({ length: 500 }, (_, i) => '`'.repeat((i % 40) + 1)).join(' ').repeat(10),
      '```\n'.repeat(30_000),
      '[x]: '.repeat(30_000),
      `${'[x'.repeat(500)}]: y\n`.repeat(120),
      '<!--'.repeat(30_000),
      'x <!--'.repeat(20_000),
      `${'x <!--'.repeat(20_000)}\n<!--`,
      `${'   <!-- -->'.repeat(10_000)} <!--`,
      '> '.repeat(60_000),
      '    x\n\n'.repeat(20_000),
      '- '.repeat(60_000),
      `${'`'.repeat(3)}${'x`'.repeat(60_000)}`,
      '`a\n'.repeat(40_000),
    ];
    for (const text of texts) {
      expect(text.length).toBeGreaterThan(100_000);
      expect(
        bestTime(() => {
          const mask = codeMask(text);
          wikilinks(text, mask);
          markdownLinks(text, mask);
        }),
      ).toBeLessThan(timeLimit());
    }
  });
});

let folder: string;
let root: string;
const HOST = '127.0.0.1:8870';
const write = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const app = () => createApp(normalizeConfig({ notesRoot: 'Garden Journal' }, folder), '1.2.3');

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'notebook-links-'));
  root = join(folder, 'Garden Journal');
  mkdirSync(root);
  write('Recipes/Tomato soup.md', '# Tomato soup\n\n## Method\n\nSee [the pesto](Basil%20pesto.md) and [[Welcome]].\n');
  write('Recipes/Basil pesto.md', 'Goes with [[Tomato soup]].\n');
  write('Welcome.md', 'Start with [[Tomato soup#Method|the soup]], or [[Recipes/Tomato soup]].\n\n[Soup](Recipes/Tomato%20soup.md) and [again](<Recipes/Tomato soup.md#Method>).\n\n`[[Tomato soup]]` is how to link.\n');
  write('Daily/2026-03-14.md', 'Made [soup](../Recipes/Tomato%20soup.md) for Robin Vale.\n');
  write('attachments/Notes.md', '[[Tomato soup]]');
});

describe('backlinks', () => {
  it('lists the notes that link here, with the line, and not the note itself', async () => {
    const res = await request(app()).get('/api/backlinks').query({ path: 'Recipes/Tomato soup.md' }).set('Host', HOST).expect(200);
    expect(res.body).toEqual([
      { path: 'Welcome.md', count: 4, snippet: 'Start with [[Tomato soup#Method|the soup]], or [[Recipes/Tomato soup]].' },
      { path: 'Daily/2026-03-14.md', count: 1, snippet: 'Made [soup](../Recipes/Tomato%20soup.md) for Robin Vale.' },
      { path: 'Recipes/Basil pesto.md', count: 1, snippet: 'Goes with [[Tomato soup]].' },
    ]);
    await request(app()).get('/api/backlinks').query({ path: '../x.md' }).set('Host', HOST).expect(400);
  });
});

describe('keeping links right on a rename or move', () => {
  it('says first which notes would change', async () => {
    const res = await request(app()).get('/api/link-changes').query({ from: 'Recipes/Tomato soup.md', to: 'Recipes/Soup.md' }).set('Host', HOST).expect(200);
    expect(res.body).toEqual([
      { path: 'Daily/2026-03-14.md', links: 1 },
      { path: 'Recipes/Basil pesto.md', links: 1 },
      { path: 'Welcome.md', links: 4 },
    ]);
    // Asking changed nothing.
    expect(existsSync(join(root, 'Recipes/Tomato soup.md'))).toBe(true);
  });

  it('rewrites wikilinks and Markdown links to a renamed note, keeping headings and words', async () => {
    const res = await request(app()).post('/api/notes/move').set('Host', HOST).send({ from: 'Recipes/Tomato soup.md', to: 'Recipes/Soup.md', updateLinks: true }).expect(200);
    expect(res.body.path).toBe('Recipes/Soup.md');
    expect(res.body.updatedLinks.sort()).toEqual(['Daily/2026-03-14.md', 'Recipes/Basil pesto.md', 'Welcome.md']);
    expect(read('Welcome.md')).toBe('Start with [[Soup#Method|the soup]], or [[Recipes/Soup]].\n\n[Soup](Recipes/Soup.md) and [again](<Recipes/Soup.md#Method>).\n\n`[[Tomato soup]]` is how to link.\n');
    expect(read('Recipes/Basil pesto.md')).toBe('Goes with [[Soup]].\n');
    expect(read('Daily/2026-03-14.md')).toBe('Made [soup](../Recipes/Soup.md) for Robin Vale.\n');
    // Not a note the app lists.
    expect(read('attachments/Notes.md')).toBe('[[Tomato soup]]');
  });

  it('moves a note to another folder: names still find it, paths are changed, and its own links still lead where they did', async () => {
    await request(app()).post('/api/notes/move').set('Host', HOST).send({ from: 'Recipes/Tomato soup.md', to: 'Daily/Tomato soup.md', updateLinks: true }).expect(200);
    expect(read('Recipes/Basil pesto.md')).toBe('Goes with [[Tomato soup]].\n');
    expect(read('Welcome.md')).toContain('or [[Daily/Tomato soup]].');
    expect(read('Welcome.md')).toContain('[Soup](Daily/Tomato%20soup.md) and [again](<Daily/Tomato soup.md#Method>)');
    expect(read('Daily/2026-03-14.md')).toBe('Made [soup](Tomato%20soup.md) for Robin Vale.\n');
    expect(read('Daily/Tomato soup.md')).toContain('See [the pesto](../Recipes/Basil%20pesto.md) and [[Welcome]].');
  });

  it('keeps a moved note\u2019s own links to pictures and files leading where they did', async () => {
    write('attachments/Seed tray.png', 'png');
    write('Recipes/attachments/card.pdf', 'pdf');
    write('Recipes/Tomato soup.md', '![Seed tray](../attachments/Seed%20tray.png)\n[card](<attachments/card.pdf>) [web](https://example.com/a.png) [gone](../attachments/none.png)\n');
    mkdirSync(join(root, 'Daily/Old'));
    mkdirSync(join(root, 'Kitchen'));
    await request(app()).post('/api/notes/move').set('Host', HOST).send({ from: 'Recipes/Tomato soup.md', to: 'Daily/Old/Tomato soup.md', updateLinks: true }).expect(200);
    expect(read('Daily/Old/Tomato soup.md')).toBe('![Seed tray](../../attachments/Seed%20tray.png)\n[card](<../../Recipes/attachments/card.pdf>) [web](https://example.com/a.png) [gone](../attachments/none.png)\n');
    // A folder moved: its files move with it; links to files outside it change.
    await request(app()).post('/api/folders/move').set('Host', HOST).send({ from: 'Daily', to: 'Kitchen/Daily', updateLinks: true }).expect(200);
    expect(read('Kitchen/Daily/Old/Tomato soup.md')).toBe('![Seed tray](../../../attachments/Seed%20tray.png)\n[card](<../../../Recipes/attachments/card.pdf>) [web](https://example.com/a.png) [gone](../attachments/none.png)\n');
  });

  it.skipIf(!ignoresCase)('updates links when asked to move a note or folder by its name in another case', async () => {
    const preview = await request(app()).get('/api/link-changes').query({ from: 'recipes/TOMATO SOUP.md', to: 'Recipes/Soup.md' }).set('Host', HOST).expect(200);
    expect(preview.body.map((c: { path: string }) => c.path).sort()).toEqual(['Daily/2026-03-14.md', 'Recipes/Basil pesto.md', 'Welcome.md']);
    const folderPreview = await request(app()).get('/api/link-changes').query({ from: 'RECIPES', to: 'Kitchen', folder: '1' }).set('Host', HOST).expect(200);
    expect(folderPreview.body.map((c: { path: string }) => c.path).sort()).toEqual(['Daily/2026-03-14.md', 'Welcome.md']);
    const res = await request(app()).post('/api/notes/move').set('Host', HOST).send({ from: 'recipes/TOMATO SOUP.md', to: 'Recipes/Soup.md', updateLinks: true }).expect(200);
    expect(res.body.updatedLinks.sort()).toEqual(['Daily/2026-03-14.md', 'Recipes/Basil pesto.md', 'Welcome.md']);
    expect(read('Daily/2026-03-14.md')).toBe('Made [soup](../Recipes/Soup.md) for Robin Vale.\n');
    const folder = await request(app()).post('/api/folders/move').set('Host', HOST).send({ from: 'RECIPES', to: 'Kitchen', updateLinks: true }).expect(200);
    expect(folder.body.updatedLinks.sort()).toEqual(['Daily/2026-03-14.md', 'Welcome.md']);
    expect(read('Daily/2026-03-14.md')).toBe('Made [soup](../Kitchen/Soup.md) for Robin Vale.\n');
  });

  it('writes a path when the name alone would find another note', async () => {
    write('Old/Soup.md', 'An older soup.');
    mkdirSync(join(root, 'Recipes/Deep'));
    await request(app()).post('/api/notes/move').set('Host', HOST).send({ from: 'Recipes/Tomato soup.md', to: 'Recipes/Deep/Soup.md', updateLinks: true }).expect(200);
    expect(read('Recipes/Basil pesto.md')).toBe('Goes with [[Recipes/Deep/Soup]].\n');
  });

  it('moves a folder, and updates links to the notes in it', async () => {
    const res = await request(app()).post('/api/folders/move').set('Host', HOST).send({ from: 'Recipes', to: 'Kitchen', updateLinks: true }).expect(200);
    expect(res.body.updatedLinks.sort()).toEqual(['Daily/2026-03-14.md', 'Welcome.md']);
    expect(read('Daily/2026-03-14.md')).toBe('Made [soup](../Kitchen/Tomato%20soup.md) for Robin Vale.\n');
    expect(read('Welcome.md')).toContain('[[Kitchen/Tomato soup]]');
    expect(read('Kitchen/Basil pesto.md')).toBe('Goes with [[Tomato soup]].\n');
  });

  it('writes a Markdown link when the new name is one a wikilink can\u2019t hold', async () => {
    write('Notes.md', '---\nrelated: "[[Tomato soup]]"\nsee: [Soup](Recipes/Tomato%20soup.md)\n---\n[[Tomato soup|the soup]] and ![[Tomato soup#Method]] and [[Basil pesto]].\n');
    await request(app()).post('/api/notes/move').set('Host', HOST).send({ from: 'Recipes/Tomato soup.md', to: 'Recipes/Soup ]] [[x #1 ^a.md', updateLinks: true }).expect(200);
    const notes = read('Notes.md');
    // The frontmatter keeps its old link rather than becoming invalid YAML; the Markdown link there is left as text.
    expect(notes).toBe('---\nrelated: "[[Tomato soup]]"\nsee: [Soup](Recipes/Tomato%20soup.md)\n---\n[the soup](Recipes/Soup%20%5D%5D%20%5B%5Bx%20%231%20%5Ea.md) and [Soup \\]\\] \\[\\[x #1 ^a](Recipes/Soup%20%5D%5D%20%5B%5Bx%20%231%20%5Ea.md#Method) and [[Basil pesto]].\n');
    expect(read('Recipes/Basil pesto.md')).toBe('Goes with [Soup \\]\\] \\[\\[x #1 ^a](Soup%20%5D%5D%20%5B%5Bx%20%231%20%5Ea.md).\n');
    // And they still lead there.
    const res = await request(app()).get('/api/backlinks').query({ path: 'Recipes/Soup ]] [[x #1 ^a.md' }).set('Host', HOST).expect(200);
    expect(res.body.map((b: { path: string }) => b.path).sort()).toEqual(['Daily/2026-03-14.md', 'Notes.md', 'Recipes/Basil pesto.md', 'Welcome.md']);
  });

  it('changes wikilinks in the frontmatter to names that keep it valid', async () => {
    write('Notes.md', '---\nrelated: "[[Tomato soup]]"\n---\nx\n');
    await request(app()).post('/api/notes/move').set('Host', HOST).send({ from: 'Recipes/Tomato soup.md', to: 'Recipes/Soup.md', updateLinks: true }).expect(200);
    expect(read('Notes.md')).toBe('---\nrelated: "[[Soup]]"\n---\nx\n');
  });

  it('changes nothing at all when one save fails', () => {
    const before = ['Welcome.md', 'Recipes/Basil pesto.md', 'Daily/2026-03-14.md'].map(read);
    let saves = 0;
    const failing = () => {
      if (++saves === 2) throw new NotebookError('CONFLICT', 'changed');
      return { path: '', content: '', hash: '', modifiedMs: 0 };
    };
    expect(() => moveNoteKeepingLinks(root, ['attachments'], 'Recipes/Tomato soup.md', 'Recipes/Soup.md', failing)).toThrow(/nothing was moved/);
    expect(existsSync(join(root, 'Recipes/Tomato soup.md'))).toBe(true);
    expect(existsSync(join(root, 'Recipes/Soup.md'))).toBe(false);
    expect(['Welcome.md', 'Recipes/Basil pesto.md', 'Daily/2026-03-14.md'].map(read)).toEqual(before);
  });

  it('leaves links alone unless asked, and is refused from other websites', async () => {
    await request(app()).post('/api/notes/move').set('Host', HOST).set('Origin', 'https://example.com').send({ from: 'Recipes/Tomato soup.md', to: 'Recipes/Soup.md', updateLinks: true }).expect(403);
    await request(app()).post('/api/notes/move').set('Host', HOST).send({ from: 'Recipes/Tomato soup.md', to: 'Recipes/Soup.md' }).expect(200);
    expect(read('Recipes/Basil pesto.md')).toBe('Goes with [[Tomato soup]].\n');
  });
});
