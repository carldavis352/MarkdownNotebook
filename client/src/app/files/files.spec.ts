import { describe, expect, it } from 'vitest';
import type { NotebookFile } from '../api/notebook-api';
import { attachmentMarkdown, fileMeta, FileIndex, fileUrl, isRunnable, kindOf, pastedName, relativeLink } from './files';

const file = (path: string): NotebookFile => ({ path, size: 1, kind: kindOf(path) });
const index = new FileIndex(['attachments/seed-tray.svg', 'attachments/Seed list.pdf', 'Recipes/soup.png', 'Recipes/img/soup.png', 'soup.png', 'b/deep/x.mp3'].map(file));

describe('finding the files a note names', () => {
  it('follows Markdown links from the note’s folder, then the top, then by name', () => {
    expect(index.link('../attachments/seed-tray.svg', 'Garden Journal/Spring planting.md')).toBe('attachments/seed-tray.svg');
    expect(index.link('attachments/Seed%20list.pdf', 'Garden Journal/Spring planting.md')).toBe('attachments/Seed list.pdf');
    expect(index.link('<attachments/SEED-TRAY.svg>', 'Welcome.md')).toBe('attachments/seed-tray.svg');
    expect(index.link('soup.png', 'Recipes/Tomato soup.md')).toBe('Recipes/soup.png');
    expect(index.link('x.mp3', 'Welcome.md')).toBe('b/deep/x.mp3');
    expect(index.link('/soup.png#x', 'Recipes/Tomato soup.md')).toBe('soup.png');
    // Not there: where the link points, so it shows as missing.
    expect(index.link('gone.png', 'Recipes/Tomato soup.md')).toBe('Recipes/gone.png');
    expect(index.link('../../x.png', 'Welcome.md')).toBeNull();
    expect(index.link('https://example.com/a.png', 'Welcome.md')).toBeNull();
    expect(index.link('//example.com/a.png', 'Welcome.md')).toBeNull();
  });

  it('takes a link starting with the attachments folder from the top, as the original did, even before the files are listed', () => {
    const empty = new FileIndex([]);
    expect(empty.link('attachments/seed-tray.png', 'Garden Journal/2026/Spring planting.md')).toBe('attachments/seed-tray.png');
    expect(empty.link('./attachments/seed-tray.png', 'Garden Journal/Spring planting.md')).toBe('Garden Journal/attachments/seed-tray.png');
    expect(empty.link('pictures/seed-tray.png', 'Garden Journal/Spring planting.md')).toBe('Garden Journal/pictures/seed-tray.png');
    expect(new FileIndex([], 'Media').link('media/a.png', 'Plans/Spring.md')).toBe('media/a.png');
    // A note's folder that has its own attachments folder keeps it.
    const own = new FileIndex(['Recipes/attachments/soup.png', 'attachments/soup.png'].map(file));
    expect(own.link('attachments/soup.png', 'Recipes/Tomato soup.md')).toBe('Recipes/attachments/soup.png');
    expect(own.link('attachments/soup.png', 'Plans/Spring.md')).toBe('attachments/soup.png');
  });

  it('finds embeds by path from the top, then the note’s folder, then by name (shortest path)', () => {
    expect(index.embed('attachments/seed-tray.svg', 'Garden Journal/Spring planting.md')).toBe('attachments/seed-tray.svg');
    expect(index.embed('seed-tray.svg', 'Garden Journal/Spring planting.md')).toBe('attachments/seed-tray.svg');
    expect(index.embed('soup.png', 'Recipes/Tomato soup.md')).toBe('soup.png');
    expect(index.embed('img/soup.png', 'Recipes/Tomato soup.md')).toBe('Recipes/img/soup.png');
    expect(index.embed('missing.png', 'Welcome.md')).toBeNull();
  });

  it('says a file’s size and when it changed, as the file view shows them', () => {
    const when = new Date(2026, 2, 14, 9, 30);
    expect(fileMeta({ size: 923, modifiedMs: when.getTime() })).toBe(`923 bytes · modified ${when.toLocaleString()}`);
    expect(fileMeta({ size: 12_288 })).toBe('12 KB');
  });

  it('writes the Markdown for a new attachment, relative to the note', () => {
    expect(relativeLink('Garden Journal/Spring planting.md', 'attachments/Seed tray (1).png')).toBe('../attachments/Seed%20tray%20%281%29.png');
    expect(relativeLink('Welcome.md', 'attachments/a.png')).toBe('attachments/a.png');
    expect(relativeLink('attachments/x/Note.md', 'attachments/a.png')).toBe('../a.png');
    expect(attachmentMarkdown('Recipes/Soup.md', 'attachments/Soup pot.jpg', 5000)).toBe('![Soup pot](../attachments/Soup%20pot.jpg)');
    expect(attachmentMarkdown('Recipes/Soup.md', 'attachments/Robin.m4a', 5000)).toBe('![Robin](../attachments/Robin.m4a)');
    expect(attachmentMarkdown('Soup.md', 'attachments/Seed list.pdf', 12_288)).toBe('[📎 Seed list.pdf (12 KB)](attachments/Seed%20list.pdf)');
    expect(attachmentMarkdown('Soup.md', 'attachments/Acme plan.docx', 900)).toBe('[📎 Acme plan.docx (900 bytes)](attachments/Acme%20plan.docx)');
    expect(attachmentMarkdown('Soup.md', 'attachments/setup.exe', 2048)).toBe('[📎 setup.exe (2.0 KB)](attachments/setup.exe)');
    expect(fileUrl('attachments/Seed list.pdf')).toBe('/api/files/attachments/Seed%20list.pdf');
    expect(fileUrl('a/#b.png', true)).toBe('/api/files/a/%23b.png?download=1');
  });

  it('knows programs, scripts and shortcuts, which only ever download', () => {
    for (const name of ['setup.exe', 'a/run.BAT', 'x.ps1', 'x.lnk', 'x.url', 'x.js', 'x.sh', 'x.jar', 'x.msi']) expect(isRunnable(name), name).toBe(true);
    for (const name of ['a.png', 'Plan.docx', 'harvest.csv', 'LICENSE', 'x.pdf']) expect(isRunnable(name), name).toBe(false);
  });

  it('knows text files by name, as the server does', () => {
    expect(['notes.TXT', 'data.csv', 'build.py', 'LICENSE', 'photo.png', 'list.pdf', 'report.docx'].map(kindOf)).toEqual(['text', 'text', 'text', 'text', 'image', 'pdf', 'other']);
  });

  it('names pasted pictures by when they were pasted', () => {
    const now = new Date(2026, 2, 14, 9, 5, 7);
    expect(pastedName({ name: 'image.png', type: 'image/png' }, now)).toBe('Pasted image 20260314090507.png');
    expect(pastedName({ name: '', type: 'image/jpeg' }, now)).toBe('Pasted image 20260314090507.jpg');
    expect(pastedName({ name: 'Beans.png', type: 'image/png' }, now)).toBe('Beans.png');
  });
});
