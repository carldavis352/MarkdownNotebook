import { describe, expect, it } from 'vitest';
import { localDrafts, MAX_AGE_MS, MAX_DRAFT, MAX_TOTAL, pruneDrafts } from './drafts';

/** A pretend localStorage. */
function storage() {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe('drafts in the browser', () => {
  it('are kept per notebook and path', () => {
    const s = storage();
    const a = localDrafts('aaaa', s);
    const b = localDrafts('bbbb', s);
    a.set('Soup.md', { text: 'mine', baseHash: 'h', savedAt: Date.now() });
    expect(a.get('Soup.md')?.text).toBe('mine');
    expect(b.get('Soup.md')).toBeNull();
    a.clear('Soup.md');
    expect(s.map.size).toBe(0);
  });

  it('expire after 30 days', () => {
    const s = storage();
    let now = 1_000_000;
    const d = localDrafts('aaaa', s, () => now);
    d.set('Soup.md', { text: 'old', baseHash: 'h', savedAt: now });
    now += MAX_AGE_MS + 1;
    expect(d.get('Soup.md')).toBeNull();
    expect(s.map.size).toBe(0);

    localDrafts('bbbb', s).set('Old.md', { text: 'x', baseHash: 'h', savedAt: 1 });
    pruneDrafts(s, MAX_AGE_MS + 10);
    expect(s.map.size).toBe(0);
  });

  it('skip a draft that is too big, and make room by dropping the oldest', () => {
    const s = storage();
    const d = localDrafts('aaaa', s);
    const t = Date.now();
    d.set('Huge.md', { text: 'x'.repeat(MAX_DRAFT + 1), baseHash: 'h', savedAt: t + 5 });
    expect(s.map.size).toBe(0);
    const big = 'y'.repeat(Math.floor(MAX_TOTAL / 3));
    d.set('One.md', { text: big, baseHash: 'h', savedAt: t + 1 });
    d.set('Two.md', { text: big, baseHash: 'h', savedAt: t + 2 });
    d.set('Three.md', { text: big, baseHash: 'h', savedAt: t + 3 });
    d.set('Four.md', { text: big, baseHash: 'h', savedAt: t + 4 });
    expect(d.get('One.md')).toBeNull();
    expect(d.get('Four.md')).not.toBeNull();
    expect([...s.map.values()].reduce((n, v) => n + v.length, 0)).toBeLessThanOrEqual(MAX_TOTAL);
  });
});
