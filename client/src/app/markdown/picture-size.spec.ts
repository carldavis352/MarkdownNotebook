// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { NotebookFile } from '../api/notebook-api';
import { FileIndex, kindOf } from '../files/files';
import { bestTime, timeLimit } from '../../testing/timing';
import { renderMarkdown } from './markdown';
import { clampPictureWidth, pictureRefs, setPictureWidth, splitEmbedLabel } from './picture-size';

const files = new FileIndex(['attachments/seed-tray.svg', 'attachments/Beans.mp4'].map((path): NotebookFile => ({ path, size: 1, kind: kindOf(path) })));
const ctx = { note: 'Garden Journal/Spring planting.md', files };
const parse = (html: string): HTMLElement => {
  const div = document.createElement('div');
  div.innerHTML = html;
  return div;
};
const imgs = (markdown: string) => Array.from(parse(renderMarkdown(markdown, ctx)).querySelectorAll('img'));

describe('picture sizes', () => {
  it('reads {width=N} after a picture as its width, and leaves no text behind', () => {
    const root = parse(renderMarkdown('![Tray](../attachments/seed-tray.svg){width=320} and more', ctx));
    const img = root.querySelector('img')!;
    expect(img.getAttribute('width')).toBe('320');
    expect(img.getAttribute('src')).toBe('/api/files/attachments/seed-tray.svg');
    expect(img.getAttribute('alt')).toBe('Tray');
    expect(img.hasAttribute('style')).toBe(false);
    expect(root.textContent?.trim()).toBe('and more');
  });

  it('keeps a width in range, and leaves anything else as text', () => {
    expect(imgs('![](../attachments/seed-tray.svg){width=3}')[0]!.getAttribute('width')).toBe('16');
    expect(imgs('![](../attachments/seed-tray.svg){width=9999}')[0]!.getAttribute('width')).toBe('4000');
    for (const odd of ['{width=12345}', '{width=-5}', '{width=3.5}', '{width=50%}', '{width=50px}', '{ width=50 }', '{width=50;color:red}', '{height=50}']) {
      const root = parse(renderMarkdown(`![](../attachments/seed-tray.svg)${odd}`, ctx));
      expect(root.querySelector('img')!.hasAttribute('width')).toBe(false);
      expect(root.textContent?.trim()).toBe(odd);
    }
  });

  it('sizes only pictures, with or without a title, inside other Markdown', () => {
    expect(parse(renderMarkdown('[Tray](../attachments/seed-tray.svg){width=320}', ctx)).textContent?.trim()).toBe('Tray{width=320}');
    expect(imgs('![Tray](../attachments/seed-tray.svg "A tray"){width=200}')[0]!.getAttribute('title')).toBe('A tray');
    expect(imgs('- **![a](../attachments/seed-tray.svg){width=50}**\n\n| x |\n| - |\n| ![b](../attachments/seed-tray.svg){width=60} |').map((i) => i.getAttribute('width'))).toEqual(['50', '60']);
    expect(imgs('`![a](x.png){width=50}`')).toHaveLength(0);
  });

  it('never lets a note write a style through a size', () => {
    const root = parse(renderMarkdown('![x" style="color:red](../attachments/seed-tray.svg){width=100} <img src="../attachments/seed-tray.svg" style="width:9px">', ctx));
    for (const img of Array.from(root.querySelectorAll('img'))) expect(img.hasAttribute('style')).toBe(false);
  });

  it('reads Obsidian sizes on embeds, with alt text before them', () => {
    expect(splitEmbedLabel('Seed tray|320')).toEqual({ alt: 'Seed tray', width: 320, height: 0 });
    expect(splitEmbedLabel('320x200')).toEqual({ alt: '', width: 320, height: 200 });
    expect(splitEmbedLabel('A|B')).toEqual({ alt: 'A|B', width: 0, height: 0 });
    expect(splitEmbedLabel('12345')).toEqual({ alt: '12345', width: 0, height: 0 });
    const [a, b] = imgs('![[seed-tray.svg|Seed tray|320]] ![[seed-tray.svg|5]]');
    expect([a!.getAttribute('alt'), a!.getAttribute('width'), b!.getAttribute('width')]).toEqual(['Seed tray', '320', '16']);
  });

  it('clamps widths', () => {
    expect([clampPictureWidth(0), clampPictureWidth(-1), clampPictureWidth(Number.NaN), clampPictureWidth(10), clampPictureWidth(320.4), clampPictureWidth(5000)]).toEqual([0, 0, 0, 16, 320, 4000]);
  });

  it('reads 100 KB+ notes built to be slow in linear time', () => {
    // Few pictures: drawing thousands of them is slow in a test's pretend browser whatever their size.
    const inputs = [`![a](b)${'{width='.repeat(20_000)}`, `![a](b)${'{width=1'.repeat(20_000)}`, '![a](b){width=12345}'.repeat(500) + 'x'.repeat(100_000), `![a](${'('.repeat(100_000)}`, `![a](b)${'){width=9'.repeat(15_000)}`, `![a](b "${'"){width=1}'.repeat(10_000)}`, '{width=1}'.repeat(15_000), `![[a.png|${'1|'.repeat(50_000)}]]`];
    for (const text of inputs) expect(bestTime(() => renderMarkdown(text))).toBeLessThan(timeLimit());
  });
});

describe('finding pictures in Markdown', () => {
  it('finds both forms in order, with their sizes, and none in code', () => {
    const text = '![a](x.png){width=20} and ![[y.png|Y|30]]\n`![no](z.png)` ![b](<w w.png> "t")\n~~~\n![no](q.png)\n~~~\n![c]( v.png )';
    const refs = pictureRefs(text);
    expect(refs.map((r) => [r.form, r.target, text.slice(r.start, r.end)])).toEqual([
      ['markdown', 'x.png', '![a](x.png){width=20}'],
      ['embed', 'y.png', '![[y.png|Y|30]]'],
      ['markdown', '<w w.png>', '![b](<w w.png> "t")'],
      ['markdown', 'v.png', '![c]( v.png )'],
    ]);
  });

  it('writes a size each way', () => {
    const text = '![a](x.png) ![[y.png#p|Y|30x9]]';
    const [md, embed] = pictureRefs(text);
    expect(setPictureWidth(text, md!, 50)).toBe('![a](x.png){width=50} ![[y.png#p|Y|30x9]]');
    expect(setPictureWidth(text, embed!, 50)).toBe('![a](x.png) ![[y.png#p|Y|50]]');
    expect(setPictureWidth(text, md!, 0)).toBe(text);
  });

  it('finds pictures in 100 KB+ notes built to be slow in linear time', () => {
    const inputs = ['!['.repeat(60_000), '![a]('.repeat(30_000), `![${'a'.repeat(150_000)}`, `![a](${'b'.repeat(150_000)}`, '`'.repeat(100_000) + '![a](b)', Array.from({ length: 400 }, (_, i) => '`'.repeat(i + 1)).join('x') + '![a](b)', '![[a|'.repeat(30_000), '![a](b "'.repeat(20_000), '```\n'.repeat(40_000)];
    for (const text of inputs) expect(bestTime(() => pictureRefs(text))).toBeLessThan(timeLimit());
  });
});
