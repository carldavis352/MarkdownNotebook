import { describe, expect, it } from 'vitest';
import { linkQuestion } from './link-question';

describe('the question before links are updated', () => {
  const changes = [
    { path: 'Plans/Spring planting.md', links: 2 },
    { path: 'Welcome.md', links: 1 },
  ];

  it('counts the links and names the notes', () => {
    const q = linkQuestion(changes, false, []);
    expect(q.title).toBe('Update 3 links in 2 notes?');
    expect(q.message).toBe('Spring planting, Welcome link to it. Their links are changed to match, so they keep working.');
    expect(q.confirm).toBe('Rename and update links');
    expect(q.save).toEqual([]);
  });

  it('names an open note with unsaved typing whose links would change, and saves it first on yes', () => {
    const q = linkQuestion(changes, true, ['Welcome.md', 'Seed swap.md']);
    expect(q.save).toEqual(['Welcome.md']);
    expect(q.message).toContain('“Welcome” has text that isn’t saved: it is saved first, so its links can be changed too.');
    expect(q.confirm).toBe('Save, move and update links');
  });
});
