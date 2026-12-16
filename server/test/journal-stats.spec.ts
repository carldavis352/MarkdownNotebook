import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import { journalStats, localDay, streakOf, yearBefore } from '../src/notes/journal-stats.js';
import { datedNotes } from '../src/notes/note-meta.js';
import { bestTime, timeLimit } from './timing.js';

const HOST = '127.0.0.1:8870';
let base: string;
let root: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'notebook-streak-'));
  root = join(base, 'Garden Journal');
  mkdirSync(join(root, 'Daily'), { recursive: true });
});

const day = (name: string, folder = 'Daily') => writeFileSync(join(root, folder, name), '# Day\n');

describe('the streak', () => {
  it('counts days in a row ending today, or yesterday while today has no note yet', () => {
    const days = ['2026-03-09', '2026-03-12', '2026-03-13', '2026-03-14'];
    expect(streakOf(days, '2026-03-14')).toEqual({ current: 3, longest: 3 });
    expect(streakOf(days, '2026-03-15')).toEqual({ current: 3, longest: 3 });
    expect(streakOf(days, '2026-03-16')).toEqual({ current: 0, longest: 3 });
    expect(streakOf([], '2026-03-14')).toEqual({ current: 0, longest: 0 });
    expect(streakOf(['2026-03-14'], 'not a day')).toEqual({ current: 0, longest: 1 });
  });

  it('runs across months, years and leap days, and ignores what is not a real day', () => {
    expect(streakOf(['2024-02-28', '2024-02-29', '2024-03-01', '2024-03-02'], '2024-03-02')).toEqual({ current: 4, longest: 4 });
    expect(streakOf(['2025-12-30', '2025-12-31', '2026-01-01'], '2026-01-02')).toEqual({ current: 3, longest: 3 });
    expect(streakOf(['2026-01-01', '2026-01-02', '2026-01-03', '2026-02-10'], '2026-02-10')).toEqual({ current: 1, longest: 3 });
    // 29 February 2026 is no day: 28 February and 1 March are next to each other.
    expect(streakOf(['2026-02-28', '2026-02-29', '2026-03-01', '2026-03-01'], '2026-03-01')).toEqual({ current: 2, longest: 2 });
  });

  it('takes the same time for each day, however long the runs', () => {
    const many: string[] = [];
    let n = Date.UTC(1900, 0, 1);
    for (let i = 0; i < 60_000; i++, n += 86_400_000) many.push(new Date(n).toISOString().slice(0, 10));
    const today = many.at(-1)!;
    expect(bestTime(() => streakOf(many, today))).toBeLessThan(timeLimit());
    expect(streakOf(many, today)).toEqual({ current: 60_000, longest: 60_000 });
  });
});

describe('this day last year', () => {
  it('is the same day a year ago, and 28 February for a leap day', () => {
    expect(yearBefore('2026-03-14')).toBe('2025-03-14');
    expect(yearBefore('2024-02-29')).toBe('2023-02-28');
    expect(yearBefore('2025-01-01')).toBe('2024-01-01');
    // Years before 100 are not days the app can name: the earliest stays a real day.
    expect(yearBefore('0100-03-01')).toBe('0100-03-01');
    expect(yearBefore('0101-02-28')).toBe('0100-02-28');
    expect(localDay(new Date(2026, 2, 14, 23, 59))).toBe('2026-03-14');
  });
});

describe('notes with a day, on disk', () => {
  it('counts a date property or a name written as a day, anywhere in the notebook, as the original did', () => {
    for (const name of ['2026-03-13.md', '2026-03-14.MD', '2026-02-30.md', '2026-3-1.md', 'Plans.md', '2026-03-12.txt']) day(name);
    mkdirSync(join(root, 'Daily', '2025-03-14.md'));
    mkdirSync(join(root, 'Daily', 'Old'));
    day('2026-03-11.md', 'Daily/Old');
    writeFileSync(join(root, 'Seed swap.md'), '---\ndate: 2026-03-10\ntags: [garden]\n---\n# Swap\n');
    writeFileSync(join(root, 'Quoted.md'), '---\ndate: "2026-03-09"\n---\n');
    writeFileSync(join(root, 'Not a day.md'), '---\ndate: next week\n---\n');
    writeFileSync(join(root, 'Late.md'), '---\ndate: 2026-03-14T09:00\n---\n');
    // The property wins over the name.
    writeFileSync(join(root, '2020-01-01.md'), '---\ndate: 2026-03-08\n---\n');
    const days = datedNotes(root)
      .map((n) => `${n.day} ${n.path}`)
      .sort();
    expect(days).toEqual([
      '2026-03-08 2020-01-01.md',
      '2026-03-09 Quoted.md',
      '2026-03-10 Seed swap.md',
      '2026-03-11 Daily/Old/2026-03-11.md',
      '2026-03-13 Daily/2026-03-13.md',
      '2026-03-14 Daily/2026-03-14.MD',
    ]);
    expect(journalStats(root, 'Daily', '2026-03-14').streak).toEqual({ current: 2, longest: 4 });
  });

  it('opens this day last year at the daily note first, else another note from that day', () => {
    writeFileSync(join(root, 'Trip.md'), '---\ndate: 2025-03-14\n---\n');
    expect(journalStats(root, 'Daily', '2026-03-14').thisDayLastYear).toEqual({ date: '2025-03-14', exists: true, path: 'Trip.md' });
    day('2025-03-14.md');
    expect(journalStats(root, 'Daily', '2026-03-14').thisDayLastYear).toEqual({ date: '2025-03-14', exists: true, path: 'Daily/2025-03-14.md' });
  });

  it('sees a date added to a note, and reads only the top of a large one', () => {
    writeFileSync(join(root, 'Plans.md'), '# Plans\n');
    expect(datedNotes(root)).toEqual([]);
    writeFileSync(join(root, 'Plans.md'), '---\ndate: 2026-03-14\n---\n# Plans, longer now\n');
    expect(datedNotes(root)).toEqual([{ path: 'Plans.md', day: '2026-03-14' }]);
    // Frontmatter that never closes is read no further than 64 KB, and gives no day.
    writeFileSync(join(root, 'Huge.md'), `---\n${'x: y\n'.repeat(400_000)}date: 2026-03-13\n`);
    expect(bestTime(() => datedNotes(root))).toBeLessThan(timeLimit());
    expect(datedNotes(root).map((n) => n.path)).toEqual(['Plans.md']);
  });

  it('works with daily notes at the top of the notebook', () => {
    writeFileSync(join(root, '2026-03-14.md'), '');
    writeFileSync(join(root, '2025-03-14.md'), '');
    expect(journalStats(root, '', '2026-03-14')).toEqual({
      today: '2026-03-14',
      totalDays: 2,
      streak: { current: 1, longest: 1 },
      thisDayLastYear: { date: '2025-03-14', exists: true, path: '2025-03-14.md' },
    });
  });
});

describe('GET /api/daily/stats', () => {
  const app = (raw: Record<string, unknown> = {}) => createApp(normalizeConfig({ notesRoot: root, ...raw }, base), '1.2.3');

  it('gives the streak and this day last year for the browser’s day', async () => {
    for (const name of ['2025-03-14.md', '2026-03-12.md', '2026-03-13.md', '2026-03-14.md']) day(name);
    const res = await request(app()).get('/api/daily/stats?today=2026-03-14').set('Host', HOST).expect(200);
    expect(res.body).toEqual({
      today: '2026-03-14',
      totalDays: 4,
      streak: { current: 3, longest: 3 },
      thisDayLastYear: { date: '2025-03-14', exists: true, path: 'Daily/2025-03-14.md' },
    });
    const later = await request(app()).get('/api/daily/stats?today=2026-04-01').set('Host', HOST).expect(200);
    expect(later.body.streak).toEqual({ current: 0, longest: 3 });
    expect(later.body.thisDayLastYear).toEqual({ date: '2025-04-01', exists: false, path: 'Daily/2025-04-01.md' });
  });

  it('uses the notebook’s own daily folder, and this computer’s day when none is given', async () => {
    mkdirSync(join(root, 'Journal'));
    day('2026-03-14.md', 'Journal');
    const res = await request(app({ dailyFolder: 'Journal' })).get('/api/daily/stats').set('Host', HOST).expect(200);
    expect(res.body.totalDays).toBe(1);
    expect(res.body.today).toBe(localDay());
  });

  it('answers for the earliest days too', async () => {
    const res = await request(app()).get('/api/daily/stats?today=0100-03-01').set('Host', HOST).expect(200);
    expect(res.body.thisDayLastYear).toEqual({ date: '0100-03-01', exists: false, path: 'Daily/0100-03-01.md' });
  });

  it('refuses a day that is not one', async () => {
    for (const bad of ['2026-02-30', 'tomorrow', '2026-03-14T00:00', '']) {
      const res = await request(app()).get(`/api/daily/stats?today=${encodeURIComponent(bad)}`).set('Host', HOST).expect(400);
      expect(res.body.code).toBe('BAD_REQUEST');
    }
    await request(app()).get('/api/daily/stats?today=a&today=b').set('Host', HOST).expect(400);
  });
});
