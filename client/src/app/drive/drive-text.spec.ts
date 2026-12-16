import { describe, expect, it } from 'vitest';
import type { DriveStatus, DriveSync } from '../api/notebook-api';
import { ago, driveLabel, lastSyncSummary, readOnlyLine, scopeQuestion, skippedLines } from './drive-text';

const sync = (over: Partial<DriveSync> = {}): DriveSync => ({
  state: 'idle',
  lastSync: '2026-03-14T09:30:00.000Z',
  lastError: null,
  last: { full: false, uploaded: 2, downloaded: 1, deletedLocal: 0, trashedRemote: 0, moved: 0 },
  conflicts: [],
  skipped: { tooLarge: [], badNames: [], duplicates: [], native: 0, failed: [], clashes: [] },
  waiting: [],
  removed: [],
  ...over,
});
const status = (over: Partial<DriveStatus> = {}): DriveStatus => ({ state: 'connected', detail: null, account: 'robin.vale@example.com', folderName: 'Markdown Notebook', sync: sync(), ...over });

describe('the Google Drive panel’s words', () => {
  it('name the files read-only in Drive, instead of counting them', () => {
    expect(readOnlyLine(sync())).toBeNull();
    expect(readOnlyLine(sync({ skipped: { ...sync().skipped, readOnly: ['Acme Co/Plan.md', 'b.md'] } }))).toBe('Acme Co/Plan.md, b.md — these download, but local edits to them stay on this machine.');
  });

  it('label the state at the foot of the sidebar', () => {
    expect(driveLabel(status())).toBe('synced');
    expect(driveLabel(status({ sync: sync({ state: 'syncing' }) }))).toBe('syncing…');
    expect(driveLabel(status({ sync: sync({ state: 'error' }) }))).toBe('sync failed');
    expect(driveLabel(status({ sync: sync({ waiting: [{ direction: 'local', count: 25, paths: [] }] }) }))).toBe('waiting for you');
    expect(driveLabel(status({ sync: sync({ conflicts: [{ path: 'a.md', copy: 'b.md', at: '' }] }) }))).toBe('1 conflict');
    expect(driveLabel(status({ state: 'not-connected', sync: null }))).toBe('not connected');
    expect(driveLabel(status({ state: 'no-client', sync: null }))).toBe('needs attention');
  });

  it('say when the last sync was and what it did', () => {
    const now = new Date('2026-03-14T09:35:00.000Z');
    expect(ago('2026-03-14T09:34:40.000Z', now)).toBe('just now');
    expect(ago('2026-03-14T09:30:00.000Z', now)).toBe('5 minutes ago');
    expect(ago('2026-03-14T06:35:00.000Z', now)).toBe('3 hours ago');
    expect(lastSyncSummary(sync())).toBe('2 uploaded, 1 downloaded');
    expect(lastSyncSummary(sync({ last: { full: false, uploaded: 0, downloaded: 0, deletedLocal: 0, trashedRemote: 0, moved: 0 } }))).toBe('everything was already the same');
  });

  it('list what was left out', () => {
    const lines = skippedLines(sync({ skipped: { tooLarge: ['attachments/film.mp4'], badNames: ['a:b.md', 'con.md'], duplicates: [], native: 1, failed: [], clashes: [] } }));
    expect(lines.map((l) => l.text)).toEqual(['1 file is larger than the size limit', "2 files in Drive have names a notebook can't hold", '1 Google Doc or Sheet is left in Drive']);
    expect(skippedLines(sync())).toEqual([]);
  });

  it('warn before full access, and say when it disconnects', () => {
    expect(scopeQuestion('full', true)).toMatchObject({ danger: true, message: expect.stringMatching(/delete every file in your Drive.*disconnects now/) });
    expect(scopeQuestion('full', false).message).not.toMatch(/disconnects/);
    expect(scopeQuestion('file', true).danger).toBeUndefined();
  });
});
