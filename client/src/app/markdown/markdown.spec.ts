// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { renderMarkdown, renderNote } from './markdown';
import { toggleTask } from './tasks';

describe('rendering Markdown', () => {
  it('draws headings, tables, links and line breaks', () => {
    const html = renderMarkdown('# Soup\nServes 4\n\n| Bed | Crop |\n| --- | --- |\n| North | Peas |\n\n[Site](https://example.com)');
    expect(html).toContain('<h1>Soup</h1>');
    expect(html).toContain('Serves 4');
    expect(html).toContain('<td>Peas</td>');
    expect(html).toContain('href="https://example.com" target="_blank" rel="noopener noreferrer"');
  });

  it('removes anything that could run script', () => {
    const html = renderMarkdown('<img src=x onerror="alert(1)"> <script>alert(2)</script> [x](javascript:alert(3)) <iframe src="https://example.com"></iframe> <button>Copy</button>');
    expect(html).not.toMatch(/onerror|<script|javascript:|<iframe|<button/);
  });

  it('colours code it knows, labels it, and adds a Copy button', () => {
    const html = renderMarkdown('```ts\nconst day = 1;\n```\n\n```mermaid\ngraph TD\n```');
    expect(html).toContain('<span class="code-lang">TypeScript</span>');
    expect(html).toContain('class="hljs-keyword"');
    expect(html).toContain('data-code-copy');
    expect(html).toContain('<span class="code-lang">mermaid</span>');
    expect(html).toContain('graph TD');
  });

  it('numbers task checkboxes the way toggleTask counts them, ignoring look-alikes', () => {
    const md = '- [ ] One\n- [x] Two\n\n```\n- [ ] code\n```\n\n<input type="checkbox" data-task="0">\n\n- [ ] Three';
    const html = renderMarkdown(md);
    const boxes = [...html.matchAll(/<input[^>]*>/g)].map((m) => m[0]);
    expect(boxes.filter((b) => b.includes('data-task'))).toEqual([
      '<input type="checkbox" data-task="0">',
      '<input type="checkbox" data-task="1" checked="">',
      '<input type="checkbox" data-task="2">',
    ]);
    expect(boxes.some((b) => b.includes('disabled'))).toBe(false);
    expect(toggleTask(md, 2)).toContain('- [x] Three');
  });

  it('shows a note’s frontmatter as written, escaped, above the rest', () => {
    const html = renderNote('---\ntitle: <b>Soup</b>\ntags: [recipe]\n---\n# Soup\n');
    expect(html).toMatch(/^<pre class="frontmatter"[^>]*>title: &lt;b&gt;Soup&lt;\/b&gt;\ntags: \[recipe\]<\/pre><h1>Soup<\/h1>/);
  });
});
