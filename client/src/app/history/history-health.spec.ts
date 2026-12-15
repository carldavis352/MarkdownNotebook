import { describe, expect, it } from 'vitest';
import { historyStopped } from './history-health';

describe('the history warning', () => {
  it('shows only when history has stopped, not when it is off or working', () => {
    expect(historyStopped({ state: 'error' })).toBe(true);
    expect(historyStopped({ state: 'unavailable' })).toBe(true);
    expect(historyStopped({ state: 'ready' })).toBe(false);
    expect(historyStopped({ state: 'off' })).toBe(false);
    expect(historyStopped({ state: 'starting' })).toBe(false);
    expect(historyStopped(null)).toBe(false);
  });
});
