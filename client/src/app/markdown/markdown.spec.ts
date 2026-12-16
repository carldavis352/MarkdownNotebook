// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { fetchesUrl, isLocalSource, renderMarkdown, renderNote } from './markdown';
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

  it('skips task look-alikes in code in a quote or a nested list, as the preview does', () => {
    const md = '> ```\n> - [ ] quoted code\n> ```\n\n- [ ] One\n  - [ ] Two\n\n        ```\n        - [ ] nested code\n        ```\n\n- [ ] Three';
    const boxes = [...renderMarkdown(md).matchAll(/data-task="\d+"/g)];
    expect(boxes.length).toBe(3);
    expect(toggleTask(md, 0)).toContain('- [x] One');
    expect(toggleTask(md, 1)).toContain('- [x] Two');
    expect(toggleTask(md, 2)).toContain('- [x] Three');
    expect(toggleTask(md, 2)).toContain('> - [ ] quoted code');
  });

  it('reads a fence inside indented code as code, not as a fence', () => {
    const md = 'Example:\n\n    ```\n    - [ ] in code\n\n- [ ] One\n\n```\n- [ ] fenced\n```\n\n- [ ] Two';
    expect([...renderMarkdown(md).matchAll(/data-task="\d+"/g)].length).toBe(2);
    expect(toggleTask(md, 0)).toContain('- [x] One');
    expect(toggleTask(md, 1)).toContain('- [x] Two');
    expect(toggleTask(md, 1)).toContain('    - [ ] in code');
  });

  it('leaves the frontmatter to the properties panel', () => {
    const html = renderNote('---\ntitle: <b>Soup</b>\ntags: [recipe]\n---\n# Soup\n');
    expect(html).toBe('<h1>Soup</h1>\n');
  });
});

/** The rendered HTML read back the way the page reads it. */
function parse(html: string): DocumentFragment {
  const template = document.createElement('template');
  template.innerHTML = html;
  return template.content;
}

const elements = (root: DocumentFragment): Element[] => Array.from(root.querySelectorAll('*'));
const attributes = (root: DocumentFragment): string[] => elements(root).flatMap((el) => Array.from(el.attributes, (a) => `${a.name}=${a.value}`));

/** No script handlers, no elements a note may not make, and nothing the app didn't put there. */
function expectHarmless(root: DocumentFragment): void {
  expect(elements(root).map((el) => el.nodeName).filter((n) => /^(SCRIPT|IFRAME|OBJECT|EMBED|STYLE|FORM|BASE|META|LINK)$/.test(n))).toEqual([]);
  expect(attributes(root).filter((a) => /^on/i.test(a) || /^style=/i.test(a) || /javascript:/i.test(a))).toEqual([]);
}

describe('rendering hostile notes', () => {
  it('ignores a code fence whose language is markup', () => {
    const root = parse(renderMarkdown('```<img/src/onerror=alert(1)//\nx\n```'));
    expectHarmless(root);
    expect(root.querySelectorAll('img')).toHaveLength(0);
    expect(root.querySelector('.code-lang')).toBeNull();
    expect(root.querySelector('pre')!.hasAttribute('data-lang')).toBe(false);
    expect(root.querySelector('code')!.className).toBe('hljs');
    expect(root.querySelector('pre code')!.textContent).toBe('x');
  });

  it('builds the label from a <pre data-lang> in a note only as text, and only for a plain name', () => {
    let root = parse(renderMarkdown('<pre data-lang="<img src=x onerror=alert(1)>">x</pre>'));
    expectHarmless(root);
    expect(root.querySelectorAll('img')).toHaveLength(0);
    expect(root.querySelector('.code-lang')).toBeNull();
    expect(root.querySelector('pre')!.hasAttribute('data-lang')).toBe(false);

    root = parse(renderMarkdown('<pre data-lang="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;">x</pre>'));
    expectHarmless(root);
    expect(root.querySelectorAll('img')).toHaveLength(0);

    root = parse(renderMarkdown('<pre data-lang="HTML, XML">x</pre>'));
    expect(root.querySelector('.code-lang')!.textContent).toBe('HTML, XML');
    expect(root.querySelector('.code-lang')!.children).toHaveLength(0);
  });

  it('labels a code block with the language name as text', () => {
    const root = parse(renderMarkdown('```c++\nint x;\n```\n\n```html\n<b>x</b>\n```'));
    expect(Array.from(root.querySelectorAll('.code-lang'), (el) => el.textContent)).toEqual(['C++', 'HTML, XML']);
    expect(root.querySelectorAll('pre b')).toHaveLength(0);
  });

  it('drops style attributes, so a note cannot cover the page', () => {
    const root = parse(renderMarkdown('<div style="position:fixed;inset:0;background:white">Sign in again</div>\n\n<span style="color:red">red</span>'));
    expectHarmless(root);
    expect(root.querySelectorAll('[style]')).toHaveLength(0);
    expect(root.textContent).toContain('Sign in again');
  });

  it('sees through CSS escapes and comments in url()', () => {
    for (const v of ['\\75 rl(https://example.com/a)', 'ur\\6c(https://example.com/a)', 'u\\rl(https://example.com/a)', 'url/**/(https://example.com/a)', 'URL( "https://example.com/a" )', 'url(#a) url(https://example.com/a)', 'image-set("https://example.com/a" 1x)', '\\75\r\nrl(https://example.com/a)', '\\75\frl(https://example.com/a)', '\\75\rrl(https://example.com/a)']) {
      expect(fetchesUrl(v), v).toBe(true);
    }
    for (const v of ['url(#local)', "url('#p')", 'red', 'none', '#fff', 'C:\\Notes']) expect(fetchesUrl(v), v).toBe(false);
    const root = parse(renderMarkdown('<svg><rect width="5" height="5" fill="\\75 rl(https://example.com/a)"></rect><rect fill="ur\\6c(https://example.com/b)"></rect><rect fill="\\75&#13;&#10;rl(https://example.com/c)"></rect></svg>'));
    expect(root.querySelectorAll('rect[fill]')).toHaveLength(0);
  });

  it('drops old fetching attributes and remote url() values, but keeps url(#id)', () => {
    const md = [
      '<table background="https://example.com/t.png"><tr><td background="//example.com/c.png">x</td></tr></table>',
      '<svg><rect fill="url(http://example.com/f.svg#p)" stroke="url( \'https://example.com/s.svg#q\' )" width="1" height="1"></rect><circle fill="url(#local)" r="1"></circle></svg>',
      '<img src="x.png" lowsrc="https://example.com/l.png" longdesc="https://example.com/d">',
    ].join('\n\n');
    const root = parse(renderMarkdown(md));
    expectHarmless(root);
    expect(root.querySelectorAll('[background], [lowsrc], [longdesc]')).toHaveLength(0);
    expect(root.querySelector('rect')?.hasAttribute('fill')).toBe(false);
    expect(root.querySelector('rect')?.hasAttribute('stroke')).toBe(false);
    expect(root.querySelector('circle')?.getAttribute('fill')).toBe('url(#local)');
  });

  it('loads no pictures or media from other servers, and keeps the notebook’s own', () => {
    const md = [
      '![remote](https://example.com/a.png)',
      '<img src="//example.com/b.png"> <img src=" https://example.com/c.png"> <img src="ht&#9;tps://example.com/d.png">',
      '<img src="x.png" srcset="https://example.com/e.png 2x"> <img src="\\\\example.com\\f.png">',
      '<video src="https://example.com/v.mp4" poster="https://example.com/p.png"></video> <audio src="https://example.com/a.mp3"></audio>',
      '<svg><image href="https://example.com/g.png"></image></svg>',
      '![local](attachments/seed-tray.svg) ![up](../Recipes/soup.png) <img src="data:image/png;base64,iVBORw0KGgo=">',
    ].join('\n\n');
    const root = parse(renderMarkdown(md));
    expectHarmless(root);
    expect(root.querySelectorAll('[srcset], [poster], video[src], audio[src], image[href], image[*|href]')).toHaveLength(0);
    expect(Array.from(root.querySelectorAll('img[src]'), (img) => img.getAttribute('src'))).toEqual([
      'x.png',
      'attachments/seed-tray.svg',
      '../Recipes/soup.png',
      'data:image/png;base64,iVBORw0KGgo=',
    ]);
  });

  it('opens web links in a new tab without a referrer, and nothing else in another frame', () => {
    const root = parse(renderMarkdown('<a href="https://example.com" target="_top" rel="opener">web</a> <a href="Other.md" target="_top">note</a> [site](http://example.com)'));
    const [web, note, site] = Array.from(root.querySelectorAll('a'));
    expect([web!.getAttribute('target'), web!.getAttribute('rel')]).toEqual(['_blank', 'noopener noreferrer']);
    expect(note!.hasAttribute('target')).toBe(false);
    expect([site!.getAttribute('target'), site!.getAttribute('rel')]).toEqual(['_blank', 'noopener noreferrer']);
  });

  it('lets no note pose as the app’s own controls', () => {
    const root = parse(renderMarkdown('<span data-code-copy class="code-copy">Copy</span> <a data-task="0">x</a>\n\n```\ncode\n```'));
    expect(root.querySelectorAll('[data-code-copy]')).toHaveLength(1);
    expect(root.querySelector('[data-code-copy]')!.nodeName).toBe('BUTTON');
    expect(root.querySelectorAll('[data-task]')).toHaveLength(0);
  });

  it('tells a notebook path from another site’s address', () => {
    for (const url of ['a.png', 'attachments/x y.png', '../a.png', '/a.png', 'data:image/png;base64,AA']) {
      expect(isLocalSource(url), url).toBe(true);
    }
    for (const url of ['https://example.com/a.png', 'HTTP://example.com', '//example.com/a', '\\\\example.com\\a', ' https://example.com', '\thttps://example.com', 'ht\ntps://example.com', 'blob:https://example.com/1', 'file:///C:/a.png', 'ftp://example.com']) {
      expect(isLocalSource(url), url).toBe(false);
    }
  });
});
