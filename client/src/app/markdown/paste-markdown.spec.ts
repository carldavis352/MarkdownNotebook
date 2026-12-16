// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { bestTime, timeLimit } from '../../testing/timing';
import { clipboardFiles, htmlToMarkdown, onItsOwnLine, pasteAsMarkdown, tidyPlainText } from './paste-markdown';

describe('smart paste', () => {
  it('turns rich text into Markdown', () => {
    const html = '<h2>Plan</h2><p>Sow <b>peas</b> and <a href="https://example.com/peas">read this</a>.</p><ul><li>North bed<ul><li>Net it</li></ul></li><li><input type="checkbox" checked>Done</li></ul><ol><li>One</li><li>Two</li></ol>';
    expect(htmlToMarkdown(html)).toBe('## Plan\n\nSow **peas** and [read this](https://example.com/peas).\n\n- North bed\n  - Net it\n- [x] Done\n\n1. One\n2. Two');
  });

  it('keeps tables, quotes and code, and Google Docs bold', () => {
    expect(htmlToMarkdown('<table><tr><th>Bed</th><th>Crop</th></tr><tr><td>North</td><td>Peas</td></tr></table>')).toBe('| Bed | Crop |\n| --- | --- |\n| North | Peas |');
    expect(htmlToMarkdown('<blockquote><p>Keep a row free</p></blockquote>')).toBe('> Keep a row free');
    expect(htmlToMarkdown('<pre>a  b\n  c</pre>')).toBe('```\na  b\n  c\n```');
    expect(htmlToMarkdown('<span style="font-weight:700">Bold</span> text')).toBe('**Bold** text');
  });

  it('drops script links and huge pasted pictures', () => {
    expect(htmlToMarkdown('<p><a href="javascript:alert(1)">x</a> <img src="data:image/png;base64,AAAA" alt="photo"></p>')).toBe('x photo');
  });

  it('pastes code-editor HTML and shapeless HTML as plain text', () => {
    expect(pasteAsMarkdown('<div style="white-space: pre;"><span>  if (x) {</span></div>', '  if (x) {')).toBeNull();
    expect(pasteAsMarkdown('<span>just text</span>', 'just text')).toBeNull();
    expect(pasteAsMarkdown('<b>Bold</b>', 'Bold')).toBe('**Bold**');
  });

  it('tidies plain-text lists', () => {
    expect(tidyPlainText('• One\n  ◦ Two\n3) Three')).toBe('- One\n  - Two\n3. Three');
    expect(pasteAsMarkdown('', '• One')).toBe('- One');
    expect(pasteAsMarkdown('', 'plain')).toBeNull();
  });

  it('keeps underline, as <u>, and reads old <font> styling', () => {
    expect(pasteAsMarkdown('<p>Water <u>daily</u> in June</p>', 'Water daily in June')).toBe('Water <u>daily</u> in June');
    expect(htmlToMarkdown('<font style="font-weight:bold">Peas</font>')).toBe('**Peas**');
  });

  it("tidies Word's o sub-bullets and extra spaces after a number", () => {
    expect(tidyPlainText('• Beds\n  o North\n1.   Dig\n2.\tSow')).toBe('- Beds\n  - North\n1. Dig\n2. Sow');
    expect(tidyPlainText('oak trees')).toBe('oak trees');
    // A line starting "o " is a bullet only when indented, or pasted from Word.
    expect(tidyPlainText('o item')).toBe('o item');
    expect(tidyPlainText('o dear, the frost')).toBe('o dear, the frost');
    expect(pasteAsMarkdown('', 'o item')).toBeNull();
    expect(tidyPlainText('o item', true)).toBe('- item');
    expect(pasteAsMarkdown('<p class="MsoListParagraph" style="mso-list:l0 level2 lfo1">o item</p>', 'o item')).toBe('- item');
    expect(pasteAsMarkdown('', '1. Dig')).toBeNull();
  });

  it('starts a pasted list, heading or several lines on a line of its own', () => {
    expect(onItsOwnLine('- One\n- Two', 'Plan:')).toBe('\n- One\n- Two');
    expect(onItsOwnLine('## Plan', 'text ')).toBe('\n## Plan');
    expect(onItsOwnLine('- One', 'Plan:\n')).toBe('- One');
    expect(onItsOwnLine('- One', '')).toBe('- One');
    expect(onItsOwnLine('**bold**', 'Plan: ')).toBe('**bold**');
  });

  it('finds files on the clipboard in its items too', () => {
    const file = new File(['x'], 'image.png', { type: 'image/png' });
    const items = [{ kind: 'string', getAsFile: () => null }, { kind: 'file', getAsFile: () => file }];
    expect(clipboardFiles({ files: [], items } as unknown as DataTransfer)).toEqual([file]);
    expect(clipboardFiles({ files: [file], items: [] } as unknown as DataTransfer)).toEqual([file]);
    expect(clipboardFiles({ files: [], items: [] } as unknown as DataTransfer)).toEqual([]);
  });

  it('tidies long, hostile plain text quickly', () => {
    const lines = ['•' + ' '.repeat(100_000) + '\rx', ' '.repeat(100_000) + '1.' + ' '.repeat(100_000) + '\r', 'o\t'.repeat(50_000)];
    for (const line of lines) expect(bestTime(() => tidyPlainText(line))).toBeLessThan(timeLimit());
  });
});
