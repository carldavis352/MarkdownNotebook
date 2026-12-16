// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { FileIndex, kindOf } from '../files/files';
import { NoteIndex } from '../links/wikilinks';
import { renderMarkdown } from './markdown';
import { bestTime, CEILING_MS } from '../../testing/timing';

const ctx = { note: 'Meetings/Acme Co kickoff.md', notes: new NoteIndex(['Recipes/Tomato soup.md', 'Welcome.md']) };
const parse = (html: string): HTMLElement => {
  const div = document.createElement('div');
  div.innerHTML = html;
  return div;
};

describe('wikilinks in the preview', () => {
  it('links the notes they name, with their words and headings', () => {
    const root = parse(renderMarkdown('[[Tomato soup]], [[Recipes/Tomato soup#Method|the method]], [[welcome#Start]] and ![[Welcome]]', ctx));
    expect(Array.from(root.querySelectorAll('a'), (a) => [a.textContent, a.getAttribute('data-note'), a.getAttribute('data-heading'), a.getAttribute('href')])).toEqual([
      ['Tomato soup', 'Recipes/Tomato soup.md', null, '?note=Recipes/Tomato+soup.md'],
      ['the method', 'Recipes/Tomato soup.md', 'Method', '?note=Recipes/Tomato+soup.md'],
      ['welcome › Start', 'Welcome.md', 'Start', '?note=Welcome.md'],
      ['Welcome', 'Welcome.md', null, '?note=Welcome.md'],
    ]);
  });

  it('marks links to notes not made yet', () => {
    const a = parse(renderMarkdown('Ask [[Kit Harlow]].', ctx)).querySelector('a')!;
    expect(a.className).toBe('wikilink unresolved');
    expect(a.getAttribute('data-new')).toBe('Meetings/Kit Harlow.md');
    expect(a.hasAttribute('data-note')).toBe(false);
  });

  it('leaves a link to an attachment as a file link, not a new note', () => {
    const files = new FileIndex([{ path: 'attachments/seed-tray.png', size: 1, kind: kindOf('attachments/seed-tray.png') }]);
    const root = parse(renderMarkdown('[[seed-tray.png]] and [[seed-tray.png|the tray]]', { ...ctx, files }));
    expect(Array.from(root.querySelectorAll('a'), (a) => [a.textContent, a.getAttribute('href'), a.getAttribute('data-file'), a.className])).toEqual([
      ['seed-tray.png', '?file=attachments/seed-tray.png', 'attachments/seed-tray.png', ''],
      ['the tray', '?file=attachments/seed-tray.png', 'attachments/seed-tray.png', ''],
    ]);
    expect(root.querySelectorAll('[data-new], [data-note], [title], .unresolved')).toHaveLength(0);
  });

  it('leaves code, file embeds and fakes alone', () => {
    const root = parse(renderMarkdown('`[[Welcome]]` ![[photo.png]] <a href="Welcome.md" data-wikilink="x" data-note="Welcome.md">fake</a> [[javascript:alert(1)]]', ctx));
    expect(root.querySelector('code')?.textContent).toBe('[[Welcome]]');
    // A picture embed is drawn by embeds.ts, not made a link.
    expect(root.querySelector('img')?.getAttribute('alt')).toBe('photo.png');
    expect(root.querySelectorAll('[data-note], [data-wikilink]')).toHaveLength(0);
    expect(Array.from(root.querySelectorAll('a'), (a) => a.getAttribute('href'))).toEqual(['Welcome.md', null]);
  });

  it('draws long notes full of broken links in linear time', () => {
    // Linear work takes about 4× as long on 4× the text; a backtracking pattern takes about 16×.
    // Comparing the two sizes on the same machine keeps this right on slow CI runners, where an
    // absolute time limit does not; CEILING_MS still catches anything catastrophically slow.
    const inputs: ((n: number) => string)[] = [(n) => '[['.repeat(n), (n) => '![['.repeat(n), (n) => `[[${'a'.repeat(3 * n)}`];
    for (const make of inputs) {
      const small = bestTime(() => {
        renderMarkdown(make(10_000), ctx);
      });
      const large = bestTime(() => {
        renderMarkdown(make(40_000), ctx);
      });
      expect(large).toBeLessThan(Math.max(8 * small, 100));
      expect(large).toBeLessThan(CEILING_MS);
    }
  }, 60_000);
});
