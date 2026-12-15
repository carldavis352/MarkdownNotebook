import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HANDOVER_MS, LiveChanges, type Heard, type LiveDeps, type TabMessage } from './live-changes';

/** Tabs of one pretend browser: a BroadcastChannel bus and fake event streams. */
const visibility = new Map<string, boolean>();

function browser() {
  const members = new Set<{ onmessage: ((ev: MessageEvent<TabMessage>) => void) | null }>();
  const streams: { open: boolean; listeners: Map<string, ((ev: MessageEvent<string>) => void)[]> }[] = [];
  let n = 0;
  const tab = (id: string) => {
    const heard: Heard[] = [];
    const deps: LiveDeps = {
      channel: () => {
        const me = {
          onmessage: null as ((ev: MessageEvent<TabMessage>) => void) | null,
          postMessage: (m: TabMessage) => {
            for (const other of members) if (other !== me) queueMicrotask(() => other.onmessage?.({ data: m } as MessageEvent<TabMessage>));
          },
          close: () => void members.delete(me),
        };
        members.add(me);
        return me;
      },
      events: () => {
        const s = { open: true, listeners: new Map<string, ((ev: MessageEvent<string>) => void)[]>() };
        streams.push(s);
        return {
          addEventListener: (type: string, fn: (ev: MessageEvent<string>) => void) => s.listeners.set(type, [...(s.listeners.get(type) ?? []), fn]),
          close: () => void (s.open = false),
        } as unknown as ReturnType<LiveDeps['events']>;
      },
      now: () => Date.now(),
      id: () => id ?? String(n++),
      browserId: () => '0123456789abcdef',
      visible: () => visibility.get(id) ?? true,
    };
    const live = new LiveChanges((h) => heard.push(h), deps);
    return { live, heard };
  };
  /** The server sends an event on every open stream. */
  const send = (type: string, data = '') => {
    for (const s of streams) if (s.open) for (const fn of s.listeners.get(type) ?? []) fn({ data } as MessageEvent<string>);
  };
  return { tab, streams, send, open: () => streams.filter((s) => s.open).length };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const change = (path: string) => JSON.stringify({ paths: [path], origin: null });

describe('one stream for all the tabs', () => {
  it('elects one leader that relays events to every tab', async () => {
    const b = browser();
    const tabs = ['c', 'a', 'd', 'b', 'e', 'f', 'g', 'h', 'i', 'j'].map((id) => b.tab(id));
    for (const t of tabs) t.live.start();
    await vi.advanceTimersByTimeAsync(6000);
    expect(b.open()).toBe(1);
    expect(tabs.filter((t) => t.live.leading)).toHaveLength(1);
    b.send('changed', change('Welcome.md'));
    await vi.advanceTimersByTimeAsync(10);
    for (const t of tabs) expect(t.heard).toContainEqual({ kind: 'change', change: { paths: ['Welcome.md'], origin: null } });
  });

  it('passes the lead on when the leader closes, and the others hear everything again', async () => {
    const b = browser();
    const tabs = ['a', 'b', 'c'].map((id) => b.tab(id));
    for (const t of tabs) t.live.start();
    await vi.advanceTimersByTimeAsync(6000);
    const leader = tabs.find((t) => t.live.leading)!;
    leader.live.stop();
    await vi.advanceTimersByTimeAsync(1000);
    const rest = tabs.filter((t) => t !== leader);
    expect(rest.filter((t) => t.live.leading)).toHaveLength(1);
    expect(b.open()).toBe(1);
    b.send('open');
    await vi.advanceTimersByTimeAsync(10);
    for (const t of rest) expect(t.heard.at(-1)).toEqual({ kind: 'everything' });
  });

  it('takes over from a leader that went silent, and settles on one when it wakes', async () => {
    const b = browser();
    const [a, z] = [b.tab('a'), b.tab('z')];
    a.live.start();
    await vi.advanceTimersByTimeAsync(6000);
    expect(a.live.leading).toBe(true);
    z.live.start();
    await vi.advanceTimersByTimeAsync(3000);
    expect(z.live.leading).toBe(false);
    // Both lead for a moment (as when a frozen leader wakes): the higher id steps down.
    (z.live as unknown as { lead(): void }).lead();
    await vi.advanceTimersByTimeAsync(2500);
    expect(a.live.leading).toBe(true);
    expect(z.live.leading).toBe(false);
    expect(b.open()).toBe(1);
  });

  it('hands the lead to a tab on screen when the leader has been hidden for a while', async () => {
    const b = browser();
    const [a, z] = [b.tab('a'), b.tab('z')];
    visibility.set('a', false);
    a.live.start();
    z.live.start();
    await vi.advanceTimersByTimeAsync(6000);
    expect(a.live.leading).toBe(true);
    await vi.advanceTimersByTimeAsync(HANDOVER_MS);
    expect(a.live.leading).toBe(false);
    expect(z.live.leading).toBe(true);
    expect(b.open()).toBe(1);
    visibility.delete('a');
  });

  it('keeps a hidden leader when no tab is on screen', async () => {
    const b = browser();
    const [a, z] = [b.tab('a'), b.tab('z')];
    visibility.set('a', false);
    visibility.set('z', false);
    a.live.start();
    z.live.start();
    await vi.advanceTimersByTimeAsync(6000 + HANDOVER_MS * 2);
    expect(a.live.leading).toBe(true);
    expect(b.open()).toBe(1);
    visibility.clear();
  });

  it('steps down, rather than carry on, after being paused', async () => {
    const b = browser();
    const [a, z] = [b.tab('a'), b.tab('z')];
    a.live.start();
    await vi.advanceTimersByTimeAsync(6000);
    expect(a.live.leading).toBe(true);
    // As if it had run nothing for a minute while z took over.
    (a.live as unknown as { lastCheck: number }).lastCheck = Date.now() - 60_000;
    z.live.start();
    (z.live as unknown as { lead(): void }).lead();
    await vi.advanceTimersByTimeAsync(10);
    expect(a.live.leading).toBe(false);
    expect(z.live.leading).toBe(true);
  });
});

