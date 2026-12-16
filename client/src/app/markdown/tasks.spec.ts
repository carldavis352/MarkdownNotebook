import { describe, expect, it } from 'vitest';
import { splitFrontmatter, toggleTask } from './tasks';

const NOTE = ['---', 'tags: [tasks]', '---', '# Tasks', '', '- [x] Order seed potatoes', '- [ ] Fix the gate latch', '```md', '- [ ] not a task', '```', '> - [ ] Ask Kit', ''].join('\n');

describe('task lists', () => {
  it('ticks and unticks one task, changing only that character', () => {
    const ticked = toggleTask(NOTE, 1);
    expect(ticked).toBe(NOTE.replace('- [ ] Fix', '- [x] Fix'));
    expect(toggleTask(ticked, 1)).toBe(NOTE);
    expect(toggleTask(NOTE, 0)).toContain('- [ ] Order seed potatoes');
  });

  it('skips code blocks and counts tasks in quotes', () => {
    expect(toggleTask(NOTE, 2)).toContain('> - [x] Ask Kit');
    expect(toggleTask(NOTE, 2)).toContain('- [ ] not a task');
    expect(toggleTask(NOTE, 3)).toBe(NOTE);
    expect(toggleTask(NOTE, -1)).toBe(NOTE);
  });

  it('keeps Windows line endings and the frontmatter as written', () => {
    const crlf = '---\r\ntitle: x\r\n---\r\n- [ ] One\r\n- [ ] Two\r\n';
    expect(toggleTask(crlf, 1)).toBe('---\r\ntitle: x\r\n---\r\n- [ ] One\r\n- [x] Two\r\n');
    expect(splitFrontmatter(crlf).frontmatter).toBe('---\r\ntitle: x\r\n---\r\n');
    expect(splitFrontmatter('# No frontmatter\n---\n').frontmatter).toBe('');
  });

  it('stays quick on long lines of spaces, tabs and quote marks', () => {
    const lines = [' \t'.repeat(60_000), '> \t'.repeat(40_000) + 'x', ' '.repeat(100_000) + '- [ ]'];
    const started = performance.now();
    for (const line of lines) toggleTask(`${line}\n- [ ] One`, 0);
    expect(performance.now() - started).toBeLessThan(1500);
  });
});
