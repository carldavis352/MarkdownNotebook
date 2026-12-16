// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { NotebookFile } from '../api/notebook-api';
import { FileIndex, kindOf } from '../files/files';
import { renderMarkdown } from '../markdown/markdown';
import { addPictureGrips, resizePicture } from './picture-resize';

const files = new FileIndex(['attachments/seed-tray.svg', 'attachments/seedlings.png', 'attachments/Robin.m4a'].map((path): NotebookFile => ({ path, size: 1, kind: kindOf(path) })));
const NOTE = 'Garden Journal/Spring planting.md';
const TRAY = 'attachments/seed-tray.svg';

function drawn(markdown: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = renderMarkdown(markdown, { note: NOTE, files });
  addPictureGrips(el);
  return el;
}

describe('grips on pictures in a block card', () => {
  it('wraps each picture from the notebook with a grip, and nothing else', () => {
    const el = drawn('![a](../attachments/seed-tray.svg) ![[seedlings.png]] ![[Robin.m4a]] ![gone](../attachments/none.png) [tray](../attachments/seed-tray.svg)');
    expect(el.querySelectorAll('.img-wrap')).toHaveLength(2);
    expect(Array.from(el.querySelectorAll('.img-wrap > img')).map((i) => i.getAttribute('data-file'))).toEqual([TRAY, 'attachments/seedlings.png']);
    expect(el.querySelectorAll('.img-wrap > [data-grip]')).toHaveLength(2);
  });

  it('never takes data-file from the note itself', () => {
    const el = drawn('<img src="https://example.com/x.png" data-file="attachments/seed-tray.svg">');
    expect(el.querySelectorAll('[data-file]')).toHaveLength(0);
    expect(el.querySelectorAll('[data-grip]')).toHaveLength(0);
  });
});

describe('writing the new size', () => {
  it('adds or replaces {width=N} on a Markdown picture', () => {
    expect(resizePicture('Tray: ![Tray](../attachments/seed-tray.svg) here', NOTE, files, TRAY, 0, 1, 240)).toBe('Tray: ![Tray](../attachments/seed-tray.svg){width=240} here');
    expect(resizePicture('![Tray](../attachments/seed-tray.svg){width=100}', NOTE, files, TRAY, 0, 1, 300.4)).toBe('![Tray](../attachments/seed-tray.svg){width=300}');
  });

  it("writes an embed's size its own way, keeping its alt text", () => {
    expect(resizePicture('![[seed-tray.svg]]', NOTE, files, TRAY, 0, 1, 200)).toBe('![[seed-tray.svg|200]]');
    expect(resizePicture('![[attachments/seed-tray.svg|Tray|120x80]]', NOTE, files, TRAY, 0, 1, 200)).toBe('![[attachments/seed-tray.svg|Tray|200]]');
  });

  it('sizes the right one of several pictures of the same file, skipping code', () => {
    const text = '`![x](../attachments/seed-tray.svg)`\n\n```\n![[seed-tray.svg]]\n```\n\n![a](../attachments/seed-tray.svg) ![[seedlings.png]] ![b](../attachments/seed-tray.svg)';
    expect(resizePicture(text, NOTE, files, TRAY, 1, 2, 64)).toBe(text.replace('![b](../attachments/seed-tray.svg)', '![b](../attachments/seed-tray.svg){width=64}'));
    expect(resizePicture(text, NOTE, files, TRAY, 0, 2, 64)).toBe(text.replace('![a](../attachments/seed-tray.svg)', '![a](../attachments/seed-tray.svg){width=64}'));
  });

  it('keeps widths in range, and writes nothing when it cannot tell which picture it is', () => {
    expect(resizePicture('![a](../attachments/seed-tray.svg)', NOTE, files, TRAY, 0, 1, 2)).toBe('![a](../attachments/seed-tray.svg){width=16}');
    expect(resizePicture('![a](../attachments/seed-tray.svg)', NOTE, files, TRAY, 0, 1, 99_999)).toBe('![a](../attachments/seed-tray.svg){width=4000}');
    // An HTML picture of the same file is drawn too: which Markdown is which is not certain.
    expect(resizePicture('<img src="../attachments/seed-tray.svg"> ![a](../attachments/seed-tray.svg)', NOTE, files, TRAY, 1, 2, 100)).toBeNull();
    expect(resizePicture('![a](../attachments/seed-tray.svg){width=100}', NOTE, files, TRAY, 0, 1, 100)).toBeNull();
    expect(resizePicture('nothing here', NOTE, files, TRAY, 0, 1, 100)).toBeNull();
  });
});
