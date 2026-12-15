import { describe, expect, it } from 'vitest';
import { linkTarget } from './links';

describe('links in notes', () => {
  it('opens web links in a new tab', () => {
    expect(linkTarget('https://example.com/a', 'Welcome.md')).toEqual({ kind: 'web', url: 'https://example.com/a' });
    expect(linkTarget('www.example.com', 'Welcome.md')).toEqual({ kind: 'web', url: 'https://www.example.com' });
    expect(linkTarget('mailto:robin@example.com', 'Welcome.md').kind).toBe('web');
  });

  it('follows relative links to other notes', () => {
    expect(linkTarget('Tomato%20soup.md', 'Recipes/Index.md')).toEqual({ kind: 'note', path: 'Recipes/Tomato soup.md' });
    expect(linkTarget('../Tasks.md#this-week', 'Garden Journal/Spring planting.md')).toEqual({ kind: 'note', path: 'Tasks.md' });
    expect(linkTarget('/Recipes/Tomato soup.md', 'Garden Journal/Spring planting.md')).toEqual({ kind: 'note', path: 'Recipes/Tomato soup.md' });
  });

  it('leaves everything else alone', () => {
    expect(linkTarget('../../outside.md', 'Welcome.md').kind).toBe('none');
    expect(linkTarget('javascript:alert(1)', 'Welcome.md').kind).toBe('none');
    expect(linkTarget('attachments/seed-tray.svg', 'Welcome.md').kind).toBe('none');
    expect(linkTarget('#heading', 'Welcome.md').kind).toBe('none');
  });
});
