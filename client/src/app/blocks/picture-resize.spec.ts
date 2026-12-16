// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { NotebookFile } from '../api/notebook-api';
import { FileIndex, kindOf } from '../files/files';
import { renderMarkdown } from '../markdown/markdown';
import { addPictureGrips, resizePicture } from './picture-resize';

const files = new FileIndex(['attachments/seed-tray.svg', 'attachments/seedlings.png', 'attachments/Robin.m4a', 'a.png'].map((path): NotebookFile => ({ path, size: 1, kind: kindOf(path) })));
const NOTE = 'Garden Journal/Spring planting.md';

function drawn(markdown: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = renderMarkdown(markdown, { note: NOTE, files });
  addPictureGrips(el);
  return el;
}

/** Drag the grip of the `n`th picture with one to `width`, as a block card does. */
function resize(markdown: string, n: number, width: number): string | null {
  const img = drawn(markdown).querySelectorAll('.img-wrap > img')[n];
  if (!img) return null;
  return resizePicture(markdown, markdown, Number(img.getAttribute('data-src-at')), width);
}

describe('grips on pictures in a block card', () => {
  it('wraps each picture from the notebook with a grip, and nothing else', () => {
    const el = drawn('![a](../attachments/seed-tray.svg) ![[seedlings.png]] ![[Robin.m4a]] ![gone](../attachments/none.png) [tray](../attachments/seed-tray.svg) ![[Seed swap]]');
    expect(el.querySelectorAll('.img-wrap')).toHaveLength(2);
    expect(Array.from(el.querySelectorAll('.img-wrap > img')).map((i) => i.getAttribute('data-src-at'))).toEqual(['0', '35']);
    expect(el.querySelectorAll('.img-wrap > [data-grip]')).toHaveLength(2);
  });

  it('never takes data-file, data-src-at or a mark from the note itself', () => {
    const el = drawn('<img src="../attachments/seed-tray.svg" data-file="a.png" data-src-at="0" data-pic="x-0">');
    expect(el.querySelectorAll('[data-src-at], [data-pic], [data-grip]')).toHaveLength(0);
  });
});

describe('writing the new size', () => {
  it('adds or replaces {width=N} on a Markdown picture', () => {
    expect(resize('Tray: ![Tray](../attachments/seed-tray.svg) here', 0, 240)).toBe('Tray: ![Tray](../attachments/seed-tray.svg){width=240} here');
    expect(resize('![Tray](../attachments/seed-tray.svg){width=100}', 0, 300.4)).toBe('![Tray](../attachments/seed-tray.svg){width=300}');
  });

  it("writes an embed's size its own way, keeping its alt text", () => {
    expect(resize('![[seed-tray.svg]]', 0, 200)).toBe('![[seed-tray.svg|200]]');
    expect(resize('![[attachments/seed-tray.svg|Tray|120x80]]', 0, 200)).toBe('![[attachments/seed-tray.svg|Tray|200]]');
  });

  it('sizes exactly the picture dragged, among several of the same file, skipping code', () => {
    const text = '`![x](../attachments/seed-tray.svg)`\n\n```\n![[seed-tray.svg]]\n```\n\n![a](../attachments/seed-tray.svg) ![[seedlings.png]] ![b](../attachments/seed-tray.svg)\n\n- in a list ![c](../attachments/seed-tray.svg)\n\n> ![d](../attachments/seed-tray.svg)';
    expect(resize(text, 2, 64)).toBe(text.replace('![b](../attachments/seed-tray.svg)', '![b](../attachments/seed-tray.svg){width=64}'));
    expect(resize(text, 0, 64)).toBe(text.replace('![a](../attachments/seed-tray.svg)', '![a](../attachments/seed-tray.svg){width=64}'));
    expect(resize(text, 3, 64)).toBe(text.replace('![c]', '![c]').replace('![c](../attachments/seed-tray.svg)', '![c](../attachments/seed-tray.svg){width=64}'));
    expect(resize(text, 4, 64)).toBe(text.replace('![d](../attachments/seed-tray.svg)', '![d](../attachments/seed-tray.svg){width=64}'));
  });

  it('keeps widths in range', () => {
    expect(resize('![a](../attachments/seed-tray.svg)', 0, 2)).toBe('![a](../attachments/seed-tray.svg){width=16}');
    expect(resize('![a](../attachments/seed-tray.svg)', 0, 99_999)).toBe('![a](../attachments/seed-tray.svg){width=4000}');
    expect(resize('![a](../attachments/seed-tray.svg){width=100}', 0, 100)).toBeNull();
  });

  it('never sizes the wrong picture: an escaped one beside a reference-style one', () => {
    const text = '\\![e](a.png) ![b][r]\n\n[r]: a.png';
    const el = drawn(text);
    expect(el.querySelectorAll('img')).toHaveLength(1);
    // The reference-style picture is drawn but has no grip; the escaped one is text.
    expect(el.querySelectorAll('[data-grip]')).toHaveLength(0);
    expect(resizePicture(text, text, 1, 100)).toBeNull();
  });

  it('never sizes the wrong picture: one in indented code beside an HTML picture', () => {
    const text = 'Notes\n\n    ![c](a.png)\n\n<img src="a.png">';
    const el = drawn(text);
    expect(el.querySelectorAll('img')).toHaveLength(1);
    expect(el.querySelectorAll('[data-grip], [data-src-at]')).toHaveLength(0);
  });

  it('gives an escaped picture no place, and the real one beside it its own', () => {
    const text = '\\![e](a.png) ![e](a.png)';
    expect(resize(text, 0, 50)).toBe('\\![e](a.png) ![e](a.png){width=50}');
  });

  it('writes nothing where no picture starts (the text changed since it was drawn)', () => {
    expect(resizePicture('![a](a.png)', '![a](a.png)', 3, 100)).toBeNull();
    expect(resizePicture('![a](a.png)', '![a](a.png)', Number.NaN, 100)).toBeNull();
    // Changed elsewhere since it was drawn: another picture now starts where this one did.
    expect(resizePicture('![b](b.png) ![a](a.png)', '![a](a.png) ![b](b.png)', 0, 100)).toBeNull();
    expect(resizePicture('x', '![a](a.png)', 0, 100)).toBeNull();
    // Unchanged around it: written.
    expect(resizePicture('![a](a.png) more', '![a](a.png)', 0, 100)).toBe('![a](a.png){width=100} more');
  });

  it('reads code fences as the renderer does: a backtick in the info string, text after a closing fence', () => {
    const one = '``` a`b\n![p](a.png)\n```\n![p](a.png)\n```';
    // The first line is no fence: the first picture is drawn, the second is in code.
    expect(drawn(one).querySelectorAll('img')).toHaveLength(1);
    expect(resize(one, 0, 300)).toBe('``` a`b\n![p](a.png){width=300}\n```\n![p](a.png)\n```');
    const two = '```\n![p](a.png)\n``` x\n```\n![p](a.png)';
    // "``` x" doesn't close the fence: only the last picture is drawn.
    expect(drawn(two).querySelectorAll('img')).toHaveLength(1);
    expect(resize(two, 0, 300)).toBe('```\n![p](a.png)\n``` x\n```\n![p](a.png){width=300}');
  });
});
