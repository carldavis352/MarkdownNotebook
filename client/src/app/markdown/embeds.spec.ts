// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { NotebookFile } from '../api/notebook-api';
import { FileIndex, kindOf } from '../files/files';
import { renderMarkdown } from './markdown';
import { bestTime, timeLimit } from '../../testing/timing';

const files = new FileIndex(['attachments/seed-tray.svg', 'attachments/Robin.m4a', 'attachments/Beans.mp4', 'attachments/Seed list.pdf'].map((path): NotebookFile => ({ path, size: 1, kind: kindOf(path) })));
const ctx = { note: 'Garden Journal/Spring planting.md', files };
const parse = (html: string): HTMLElement => {
  const div = document.createElement('div');
  div.innerHTML = html;
  return div;
};

describe('files in a note', () => {
  it('shows pictures from the notebook through the server', () => {
    const root = parse(renderMarkdown('![Tray](../attachments/seed-tray.svg) ![[seed-tray.svg|300]] ![[attachments/seed-tray.svg|120x80]] ![[seed-tray.svg|A tray]]', ctx));
    const imgs = Array.from(root.querySelectorAll('img'));
    expect(imgs.map((i) => i.getAttribute('src'))).toEqual(Array(4).fill('/api/files/attachments/seed-tray.svg'));
    expect([imgs[1]!.getAttribute('width'), imgs[2]!.getAttribute('width'), imgs[2]!.getAttribute('height')]).toEqual(['300', '120', '80']);
    expect(imgs[3]!.getAttribute('alt')).toBe('A tray');
    expect(root.querySelectorAll('[data-embed]')).toHaveLength(0);
  });

  it('plays sound and film, and links other files', () => {
    const root = parse(renderMarkdown('![[Robin.m4a]]\n\n![Beans](../attachments/Beans.mp4)\n\n![[Seed list.pdf]] [list](../attachments/Seed%20list.pdf) [soup](../Recipes/Soup.md)', ctx));
    expect(root.querySelector('audio')?.getAttribute('src')).toBe('/api/files/attachments/Robin.m4a');
    expect(root.querySelector('audio')?.hasAttribute('controls')).toBe(true);
    expect(root.querySelector('video')?.getAttribute('src')).toBe('/api/files/attachments/Beans.mp4');
    const links = Array.from(root.querySelectorAll('a'));
    expect(links.map((a) => [a.getAttribute('href'), a.getAttribute('data-file')])).toEqual([
      ['?file=attachments/Seed+list.pdf', 'attachments/Seed list.pdf'],
      ['?file=attachments/Seed+list.pdf', 'attachments/Seed list.pdf'],
      ['../Recipes/Soup.md', null],
    ]);
  });

  it('marks embeds that name no file, and leaves embeds of notes to the links', () => {
    const root = parse(renderMarkdown('![[gone.png]] ![[Spring planting]] ![[https://example.com/a.png]]', ctx));
    expect(root.querySelector('.embed-missing')?.textContent).toBe('gone.png');
    // An embedded note is a link to it (see wikilinks-render.ts).
    expect(root.querySelector('a')?.textContent).toBe('Spring planting');
    expect(root.querySelectorAll('img[src]')).toHaveLength(0);
  });

  it('lets no note fake an embed or a file link', () => {
    const root = parse(renderMarkdown('<img src="gone.png" data-embed="x"> <a href="https://example.com" data-file="attachments/Robin.m4a">x</a>', ctx));
    // An embed of a missing file would be marked; this is an ordinary picture, pointed where it says.
    expect(root.querySelector('.embed-missing')).toBeNull();
    expect(root.querySelector('img')?.getAttribute('src')).toBe('/api/files/Garden%20Journal/gone.png');
    expect(root.querySelectorAll('[data-embed], [data-file]')).toHaveLength(0);
  });

  it('reads long, broken embeds in linear time', () => {
    for (const text of ['![['.repeat(40_000), `![[${'a'.repeat(120_000)}`, `![[a.png#${'#'.repeat(120_000)}`, '![[a.png|'.repeat(15_000)]) {
      expect(
        bestTime(() => {
          renderMarkdown(text, ctx);
        }),
      ).toBeLessThan(timeLimit());
    }
  });
});
