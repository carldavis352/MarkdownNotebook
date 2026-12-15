import { describe, expect, it } from 'vitest';
import type { TreeFolder } from '../api/notebook-api';
import { addDays, addMonths, dailyDays, dailyPath, dayOf, isoDay, monthGrid, neighbours, parseDay } from './dates';

const note = (path: string) => ({ type: 'note' as const, path, name: path.slice(path.lastIndexOf('/') + 1, -3), modifiedMs: 0, createdMs: 0 });
const tree: TreeFolder = {
  type: 'folder',
  path: '',
  name: 'Garden Journal',
  otherFiles: 0,
  children: [
    {
      type: 'folder',
      path: 'Daily',
      name: 'Daily',
      otherFiles: 0,
      children: [note('Daily/2026-03-14.md'), note('Daily/2026-03-09.md'), note('Daily/Ideas.md'), note('Daily/2026-02-30.md'), note('Daily/2026-03-02.md')],
    },
    note('2026-03-01.md'),
  ],
};

describe('days', () => {
  it('writes and reads days in local time, refusing ones that do not exist', () => {
    expect(isoDay(new Date(2026, 2, 4, 23, 59))).toBe('2026-03-04');
    expect(parseDay('2026-02-29')).toBeNull();
    expect(parseDay('2024-02-29')?.getDate()).toBe(29);
  });

  it('steps across months and years', () => {
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-01');
    expect(addMonths('2026-01-15', -1)).toBe('2025-12-01');
  });
});

describe('daily notes', () => {
  it('names the path for a day, and finds the day in a path', () => {
    expect(dailyPath('Daily', '2026-03-14')).toBe('Daily/2026-03-14.md');
    expect(dayOf('Daily/2026-03-14.md', 'Daily')).toBe('2026-03-14');
    expect(dayOf('Daily/Ideas.md', 'Daily')).toBeNull();
    expect(dayOf('Other/2026-03-14.md', 'Daily')).toBeNull();
    expect(dayOf('Daily/Old/2026-03-14.md', 'Daily')).toBeNull();
  });

  it('lists the days that have a note, and the neighbours of one', () => {
    const days = dailyDays(tree, 'Daily');
    expect(days).toEqual(['2026-03-02', '2026-03-09', '2026-03-14']);
    expect(neighbours(days, '2026-03-09')).toEqual({ previous: '2026-03-02', next: '2026-03-14' });
    expect(neighbours(days, '2026-03-14')).toEqual({ previous: '2026-03-09', next: null });
    // A day without a note still has neighbours.
    expect(neighbours(days, '2026-03-10')).toEqual({ previous: '2026-03-09', next: '2026-03-14' });
    expect(dailyDays(tree, 'Journal')).toEqual([]);
  });
});

describe('the calendar', () => {
  it('lays a month out in whole weeks from Monday', () => {
    const weeks = monthGrid('2026-03-14');
    // 1 March 2026 is a Sunday: the first week starts on Monday 23 February.
    expect(weeks[0]?.[0]).toEqual({ day: '2026-02-23', date: 23, inMonth: false });
    expect(weeks[0]?.[6]).toEqual({ day: '2026-03-01', date: 1, inMonth: true });
    expect(weeks.every((w) => w.length === 7)).toBe(true);
    expect(weeks.at(-1)?.at(-1)?.day).toBe('2026-04-05');
    expect(monthGrid('2026-03-14', 0)[0]?.[0]?.day).toBe('2026-03-01');
  });
});
