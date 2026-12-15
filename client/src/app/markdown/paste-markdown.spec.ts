// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { htmlToMarkdown, pasteAsMarkdown, tidyPlainText } from './paste-markdown';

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
});
