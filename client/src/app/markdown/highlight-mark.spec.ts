// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { bestTime, timeLimit } from '../../testing/timing';
import { renderMarkdown } from './markdown';
import { Marked } from 'marked';
import { closingMark, highlightExtension } from './highlight-mark';

describe('==highlight==', () => {
  it('draws highlighted text as <mark>, with Markdown inside', () => {
    expect(renderMarkdown('Buy ==pea netting== today')).toContain('<mark>pea netting</mark>');
    expect(renderMarkdown('==**very** big==')).toContain('<mark><strong>very</strong> big</mark>');
  });

  it('finds a highlight far into a long paragraph', () => {
    for (const n of [1022, 1023, 1024, 1025, 3000]) {
      expect(renderMarkdown(`${'a'.repeat(n)}==far== b`)).toContain(`${'a'.repeat(n)}<mark>far</mark> b`);
    }
  });

  it('needs text that does not start or end with a space', () => {
    expect(renderMarkdown('a == b == c')).not.toContain('<mark>');
    expect(renderMarkdown('==a ==b==')).toContain('<mark>a ==b</mark>');
    expect(closingMark('====')).toBe(-1);
    expect(closingMark('==x')).toBe(-1);
  });

  it('keeps sizes written by A+ and A-, and nothing else in data-', () => {
    const html = renderMarkdown('<span data-fs="1.3em" data-code-copy="x">big</span>');
    expect(html).toContain('data-fs="1.3em"');
    expect(html).not.toContain('data-code-copy');
  });

  it('reads 100 KB of unmatched == in linear time', () => {
    // The Markdown parser with this extension, without the sanitizing (timed on its own elsewhere).
    const marked = new Marked({ gfm: true, breaks: true, extensions: [highlightExtension()] });
    for (const text of ['[[a '.repeat(30_000), '==a '.repeat(30_000), '=='.repeat(60_000), `==${'x'.repeat(120_000)}`, '==a\n'.repeat(30_000), `${'==a=='.repeat(25_000)}`]) {
      expect(bestTime(() => marked.parse(text, { async: false }))).toBeLessThan(timeLimit());
    }
  });
});
