import { describe, expect, it } from 'vitest';
import type { SyncStatus } from '../api/notebook-api';
import { ago, conflictLabel, deviceLine, size, syncDot, toRows } from './sync-text';

const now = Date.parse('2026-10-29T15:30:00Z');
const status = (devices: { device: string; seenMinutesAgo: number; changedMinutesAgo?: number }[]): SyncStatus => ({
  notebook: 'default',
  hub: {
    epoch: 'e',
    generation: 1,
    devices: devices.map((d) => ({
      device: d.device,
      lastSeen: new Date(now - d.seenMinutesAgo * 60_000).toISOString(),
      lastChange: d.changedMinutesAgo === undefined ? null : new Date(now - d.changedMinutesAgo * 60_000).toISOString(),
      address: null,
    })),
  },
});

describe('the sync dot', () => {
  it('is not there when nothing syncs the notebook', () => {
    expect(syncDot(null, now)).toBeNull();
    expect(syncDot(status([]), now)).toBeNull();
  });

  it('is green with the computers connected now, grey when none is', () => {
    expect(syncDot(status([{ device: 'Robin laptop', seenMinutesAgo: 0 }, { device: 'Kit desktop', seenMinutesAgo: 60 }]), now)).toEqual({ state: 'ok', text: 'Connected: Robin laptop' });
    expect(syncDot(status([{ device: 'Kit desktop', seenMinutesAgo: 60 }]), now)).toEqual({ state: 'off', text: 'No device connected (last: Kit desktop 1 h ago)' });
  });

  it('says how a copy of a notebook on another server is doing', () => {
    const copy = (state: 'idle' | 'syncing' | 'offline' | 'error', lastError: string | null = null): SyncStatus => ({
      ...status([]),
      remote: { url: 'http://100.64.0.10:8870', notebook: 'default' },
      replica: { state, remote: 'http://100.64.0.10:8870/api', device: 'Robin laptop', lastSync: new Date(now - 120_000).toISOString(), lastContact: null, lastError, conflicts: [], skipped: [], waiting: [] },
    });
    expect(syncDot(copy('idle'), now)).toEqual({ state: 'ok', text: 'Synced 2 min ago' });
    expect(syncDot(copy('syncing'), now)).toEqual({ state: 'busy', text: 'Syncing…' });
    expect(syncDot(copy('offline'), now)).toEqual({ state: 'warn', text: 'Offline — changes will sync when http://100.64.0.10:8870 is reachable' });
    expect(syncDot(copy('error', '2 files could not sync'), now)).toEqual({ state: 'warn', text: '2 files could not sync' });
  });

  it('describes each computer', () => {
    const [laptop, desktop] = status([{ device: 'Robin laptop', seenMinutesAgo: 0, changedMinutesAgo: 3 }, { device: 'Kit desktop', seenMinutesAgo: 10 }]).hub.devices;
    expect(deviceLine(laptop!, now)).toBe('Robin laptop — connected, last change 3 min ago');
    expect(deviceLine(desktop!, now)).toBe('Kit desktop — last seen 10 min ago');
  });
});

describe('the conflicts screen’s words', () => {
  it('names a copy by when and where it came from', () => {
    expect(conflictLabel('Plans/Beds (conflict 2026-10-29 1530 Robin laptop).md')).toBe('2026-10-29 1530 Robin laptop');
    expect(conflictLabel('Beds (conflict from Drive 2026-01-31 14-05).md')).toBe('from Drive 2026-01-31 14-05');
    expect(conflictLabel('Beds.md')).toBe('Beds.md');
  });

  it('folds long unchanged stretches to their ends', () => {
    const same = Array.from({ length: 20 }, (_, i) => `line ${i}`);
    const rows = toRows([{ same }, { original: ['a'], copy: ['b'] }, { same }]);
    expect(rows[0]).toEqual({ kind: 'same', head: [], folded: 17, tail: same.slice(17) });
    expect(rows[1]).toEqual({ kind: 'diff', original: ['a'], copy: ['b'] });
    expect(rows[2]).toEqual({ kind: 'same', head: same.slice(0, 3), folded: 17, tail: [] });
    expect(toRows([{ same: ['x'] }])).toEqual([{ kind: 'same', head: ['x'], folded: 0, tail: [] }]);
  });

  it('says times and sizes plainly', () => {
    expect(ago(null, now)).toBe('never');
    expect(ago(new Date(now - 10_000).toISOString(), now)).toBe('just now');
    expect(ago(new Date(now - 3 * 86_400_000).toISOString(), now)).toBe('3 days ago');
    expect([size(10), size(2048), size(3 * 1024 * 1024)]).toEqual(['10 B', '2.0 KB', '3.0 MB']);
  });
});
