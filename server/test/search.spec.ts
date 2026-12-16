import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { listTags, MAX_NOTE_BYTES, parseQuery, plainText, searchNotes, snippetOf } from '../src/notes/search.js';
import { bestTime, timeLimit } from './timing.js';

let root: string;

function note(path: string, text: string, ageDays = 0): void {
  const full = join(root, path);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, text);
  const when = new Date(Date.UTC(2026, 2, 14) - ageDays * 86_400_000);
  utimesSync(full, when, when);
}

const paths = (q: string, hidden: string[] = ['attachments']) => searchNotes(root, q, { hidden }).hits.map((h) => h.path);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'notebook-search-'));
  note('Recipes/Tomato soup.md', '---\ntitle: Tomato soup\ntags: [recipe, soup]\n---\n# Tomato soup\n\nRoast the tomatoes with basil.\n', 3);
  note('Garden Journal/Tomatoes.md', '---\ntags: [garden/veg]\n---\nSow tomatoes indoors in March.\n', 5);
  note('Daily/2026-03-14.md', '---\ntags: [daily]\n---\nTomato seedlings are up. Tomato, tomato, tomato.\n', 1);
  note('Garden Journal/Sunflowers.md', '---\ntitle: Tall tomato rivals\ntags: [garden]\nstarred: true\n---\nKit is bringing seeds.\n', 2);
  note('Welcome.md', 'Nothing about that red fruit here.\n', 0);
  note('attachments/notes.md', 'tomato in the attachments folder\n');
  note('.obsidian/workspace.md', 'tomato in a tool folder\n');
});

describe('the query', () => {
  it('splits words, "phrases" and tags', () => {
    expect(parseQuery('Tomato  "Roast the" tag:Recipe #garden')).toEqual({ terms: ['tomato', 'roast the'], tags: ['recipe', 'garden'] });
    expect(parseQuery('   ')).toEqual({ terms: [], tags: [] });
    expect(parseQuery('is:starred seeds')).toEqual({ terms: ['seeds'], tags: [], starred: true });
    expect(parseQuery('tag:"Seed Swap" beans #"two words" "a phrase"')).toEqual({ terms: ['beans', 'a phrase'], tags: ['seed swap', 'two words'] });
  });
});

describe('searching', () => {
  it('ranks name matches first, then titles, then text with the most mentions', () => {
    expect(paths('tomato')).toEqual([
      'Recipes/Tomato soup.md', // name starts with it (title too)
      'Garden Journal/Tomatoes.md', // name starts with it
      'Garden Journal/Sunflowers.md', // title holds it
      'Daily/2026-03-14.md', // four mentions in the text
    ]);
  });

  it('puts an exact name first, and ignores case', () => {
    expect(paths('TOMATOES')[0]).toBe('Garden Journal/Tomatoes.md');
  });

  it('needs every word, anywhere in the note or its path', () => {
    expect(paths('tomato basil')).toEqual(['Recipes/Tomato soup.md']);
    expect(paths('garden kit')).toEqual(['Garden Journal/Sunflowers.md']);
    expect(paths('tomato nowhere')).toEqual([]);
  });

  it('filters by tag, nested tags included', () => {
    expect(paths('tag:garden')).toEqual(['Garden Journal/Sunflowers.md', 'Garden Journal/Tomatoes.md']);
    expect(paths('tag:soup tomato')).toEqual(['Recipes/Tomato soup.md']);
    expect(paths('tag:gard')).toEqual([]);
  });

  it('finds starred notes with is:starred', () => {
    expect(paths('is:starred')).toEqual(['Garden Journal/Sunflowers.md']);
    expect(paths('is:starred tomato')).toEqual(['Garden Journal/Sunflowers.md']);
    expect(paths('is:starred soup')).toEqual([]);
  });

  it('skips tool folders and the attachments folder', () => {
    const all = paths('tomato');
    expect(all.some((p) => p.startsWith('attachments/') || p.startsWith('.'))).toBe(false);
  });

  it('returns a snippet around the match, and the note’s title and tags', () => {
    const hit = searchNotes(root, 'basil').hits[0];
    expect(hit).toMatchObject({ path: 'Recipes/Tomato soup.md', name: 'Tomato soup', title: 'Tomato soup', tags: ['recipe', 'soup'], match: 'text' });
    expect(hit?.snippet).toContain('with basil');
    expect(hit?.snippet).not.toContain('tags:');
  });

  it('limits the hits but counts them all', () => {
    const result = searchNotes(root, 'tomato', { hidden: ['attachments'], limit: 2 });
    expect(result.hits).toHaveLength(2);
    expect(result.total).toBe(4);
    expect(searchNotes(root, '').total).toBe(0);
  });

  it('sees notes changed, added and deleted since the last search', () => {
    expect(paths('pumpkin')).toEqual([]);
    note('Welcome.md', 'Pumpkins now.\n', 0);
    note('New.md', 'pumpkin pie');
    expect(paths('pumpkin').sort()).toEqual(['New.md', 'Welcome.md']);
    rmSync(join(root, 'New.md'));
    expect(paths('pumpkin')).toEqual(['Welcome.md']);
  });

  it('lists tags, most used first', () => {
    expect(listTags(root, ['attachments']).slice(0, 2)).toEqual([
      { tag: 'daily', count: 1 },
      { tag: 'garden', count: 1 },
    ]);
  });

  it('keeps up with a few thousand notes', () => {
    for (let i = 0; i < 3000; i++) note(`Bulk/${Math.floor(i / 100)}/Note ${i}.md`, `---\ntags: [bulk]\n---\nSome words about item ${i}, and more words to make it a note.\n`);
    searchNotes(root, 'warm up');
    const started = performance.now();
    const result = searchNotes(root, 'item 2999');
    const tookMs = performance.now() - started;
    expect(result.hits[0]?.path).toBe('Bulk/29/Note 2999.md');
    // Generous: shared CI machines are slow, and writing the notes is most of this test's time.
    expect(tookMs).toBeLessThan(2 * timeLimit());
  }, 120_000);
});

describe('snippets', () => {
  it('starts at a word and marks what was cut', () => {
    const text = `${'Words before the match. '.repeat(10)}The needle is here. ${'And words after it. '.repeat(10)}`;
    const s = snippetOf(text, ['needle']);
    expect(s.startsWith('…')).toBe(true);
    expect(s.endsWith('…')).toBe(true);
    expect(s).toContain('The needle is here.');
    expect(snippetOf('Short note.', ['missing'])).toBe('Short note.');
  });

  it('shows the words, not the Markdown around them', () => {
    const md = '# Soup\n\n- [ ] Buy **basil**, see [[Recipes/Pesto|pesto]] and [the shop](https://example.com)\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```ts\nconst x = 1;\n```\n';
    expect(snippetOf(md, [])).toBe('Soup Buy basil, see pesto and the shop A B 1 2 const x = 1;');
  });
});

/** How long `run` takes, in milliseconds. */
function timed(run: () => unknown): number {
  return bestTime(run);
}

// A slow pattern on one note would hold up every request to the server, so text built to make
// patterns backtrack must still be quick. (Each took seconds before; the bound is generous for CI.)
describe('notes written to be slow to read', () => {
  const nasty = {
    'a table rule that never ends': `${'-'.repeat(100_000)}x`,
    'links that never close': '[]('.repeat(50_000),
    'embeds that never close': '![['.repeat(50_000),
    'wiki links that never close': '[[a|'.repeat(50_000),
    'spaces around a pipe that is not there': `a${' '.repeat(100_000)}b`,
  };

  for (const [what, text] of Object.entries(nasty)) {
    it(`reads ${what} quickly`, () => {
      expect(timed(() => plainText(text))).toBeLessThan(timeLimit());
      expect(timed(() => snippetOf(text, ['x']))).toBeLessThan(timeLimit());
      expect(timed(() => snippetOf(text, []))).toBeLessThan(timeLimit());
    });
  }

  it('searches a notebook of them quickly', () => {
    Object.values(nasty).forEach((text, i) => note(`Nasty ${i}.md`, `---
title: x
---
${text}
`));
    expect(timed(() => searchNotes(root, 'x'))).toBeLessThan(timeLimit());
  });

  it('makes a snippet from the text near the match only', () => {
    const text = `${'Filler words. '.repeat(50_000)}The needle is here. ${'More filler. '.repeat(50_000)}`;
    const s = snippetOf(text, ['needle']);
    expect(s).toContain('The needle is here.');
    expect(s.startsWith('…') && s.endsWith('…')).toBe(true);
    expect(s.length).toBeLessThan(200);
  });
});

describe('very large notes', () => {
  it('are found by name only', () => {
    note('Huge log.md', `---
tags: [huge]
---
${'zucchini '.repeat(Math.ceil(MAX_NOTE_BYTES / 9) + 10)}`);
    expect(paths('zucchini')).toEqual([]);
    expect(paths('tag:huge')).toEqual([]);
    expect(paths('huge log')).toEqual(['Huge log.md']);
  });
});
