import { describe, expect, it } from 'vitest';
import { PendingLink } from './pending-link';

describe('"Create it at …?" for a link to a note not made yet', () => {
  it('makes the note asked about, in the notebook it was asked in', () => {
    const link = new PendingLink();
    link.ask('Garden Journal/Pea trellis.md', 'Pea trellis', 'nb1');
    expect(link.asked()).toEqual({ name: 'Pea trellis', path: 'Garden Journal/Pea trellis.md', where: 'Garden Journal/Pea trellis' });
    expect(link.take('nb1')).toBe('Garden Journal/Pea trellis.md');
    expect(link.asked()).toBeNull();
    expect(link.take('nb1')).toBeNull();
  });

  it('makes nothing once the notebook has changed, or the question was cleared', () => {
    const link = new PendingLink();
    link.ask('Pea trellis.md', 'Pea trellis', 'nb1');
    expect(link.take('nb2')).toBeNull();
    link.ask('Pea trellis.md', 'Pea trellis', 'nb1');
    link.clear();
    expect(link.take('nb1')).toBeNull();
  });
});
