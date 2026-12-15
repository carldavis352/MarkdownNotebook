import { describe, expect, it } from 'vitest';
import { BUDGET_MS, bestTime, CEILING_MS, timeLimit } from './timing.js';

describe('the time limit for slow-input tests', () => {
  it('is 1.5 s on a quick machine, more on a slow one, and never more than 5 s', () => {
    expect(timeLimit()).toBeGreaterThanOrEqual(BUDGET_MS);
    expect(timeLimit()).toBeLessThanOrEqual(CEILING_MS);
  });

  it('tries a slow run again, and counts the fastest', () => {
    let runs = 0;
    const took = bestTime(() => {
      runs++;
      if (runs === 1) {
        const until = performance.now() + timeLimit() + 50;
        while (performance.now() < until) {
          // a pause, as when the machine is busy
        }
      }
    });
    expect(runs).toBe(2);
    expect(took).toBeLessThan(timeLimit());
  }, 20_000);
});
