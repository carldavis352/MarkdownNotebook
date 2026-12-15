import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import { MAX_LINE, readProperties } from '../src/notes/frontmatter.js';
import { dailyPath, fillTemplate, isDay, localDateTime } from '../src/notes/templates.js';
import { journalRouter } from '../src/routes/journal.js';
import { notebookRouter } from '../src/routes/notebook.js';

const DAILY = '---\ndate: {{date}}\ntags: [daily]\n---\n\n# {{ title }}\n\nWritten at {{time}}. {{unknown}} stays.\n';
const MEETING = '---\ntitle: {{title}}\ndate: {{date}}\n---\n\n# {{title}}\n';

let root: string;
let base: string;
let server: ReturnType<typeof createApp>;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'notebook-journal-'));
  root = join(base, 'Garden Journal');
  mkdirSync(join(root, 'Templates'), { recursive: true });
  writeFileSync(join(root, 'Templates', 'Daily.md'), DAILY);
  writeFileSync(join(root, 'Templates', 'Meeting.md'), MEETING);
  writeFileSync(join(root, 'Welcome.md'), '---\ntags: [start]\n---\n# Welcome\n\nThe tomato beds are ready.\n');
  server = createApp(normalizeConfig({ notesRoot: root }, base), '1.2.3');
});

const read = (path: string) => readFileSync(join(root, path), 'utf8');

/** The routers alone, with a clock that says 14 March 2026, 09:05. */
function withClock(options: Record<string, unknown> = {}) {
  const config = normalizeConfig({ notesRoot: root, ...options }, base);
  const now = () => new Date(2026, 2, 14, 9, 5);
  const app = express();
  app.use(express.json());
  app.use('/api', notebookRouter(config, now), journalRouter(config, now));
  app.use((err: { status?: number; code?: string; message: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err.status ?? 500).json({ error: err.message, code: err.code });
  });
  return app;
}

describe('placeholders and dates', () => {
  it('fills title, date and time, in any case and with spaces, and leaves others', () => {
    expect(fillTemplate('{{title}} {{ DATE }} {{Time}} {{other}}', { title: 'Soup', date: '2026-03-14', time: '09:05' })).toBe('Soup 2026-03-14 09:05 {{other}}');
  });

  it('fills in the frontmatter as YAML, and the text as it is', () => {
    const values = { title: 'Robin: plans #1', date: '2026-03-14', time: '09:05' };
    const template = [
      '---',
      'title: {{title}}',
      'heading: Notes on {{title}}',
      'quoted: "About {{title}}"',
      "single: 'About {{title}}'",
      'tags: [meeting, {{title}}]',
      'aliases:',
      '  - {{title}}',
      'date: {{date}}',
      '---',
      '# {{title}}',
      '',
    ].join('\r\n');
    const filled = fillTemplate(template, values);
    expect(filled).toContain('title: "Robin: plans #1"\r\n');
    expect(filled).toContain('heading: "Notes on Robin: plans #1"\r\n');
    expect(filled).toContain('date: 2026-03-14\r\n');
    expect(filled.endsWith('---\r\n# Robin: plans #1\r\n')).toBe(true);
    const props = readProperties(filled);
    expect(props.map((p) => [p.key, p.kind === 'list' ? p.items : p.value])).toEqual([
      ['title', 'Robin: plans #1'],
      ['heading', 'Notes on Robin: plans #1'],
      ['quoted', 'About Robin: plans #1'],
      ['single', 'About Robin: plans #1'],
      ['tags', ['meeting', 'Robin: plans #1']],
      ['aliases', ['Robin: plans #1']],
      ['date', '2026-03-14'],
    ]);
    // A name with quotes in it stays inside the quotes it is put in.
    const quotes = fillTemplate('---\nquoted: "{{title}}"\nsingle: \'{{title}}\'\n---\n', { ...values, title: `Kit's "best" notes` });
    expect(readProperties(quotes).map((p) => p.value)).toEqual([`Kit's "best" notes`, `Kit's "best" notes`]);
    // A plain name is written as it is.
    expect(fillTemplate('---\ntitle: {{title}}\n---\n{{title}}\n', { ...values, title: 'Garden Journal' })).toBe('---\ntitle: Garden Journal\n---\nGarden Journal\n');
  });

  it('keeps a name inside a one-line {map} or [list] from adding keys or items', () => {
    const values = { title: 'b, evil: yes', date: '2026-03-14', time: '09:05' };
    expect(fillTemplate('---\nm: {a: {{title}}}\n---\n', values)).toBe('---\nm: {a: "b, evil: yes"}\n---\n');
    expect(fillTemplate('---\nm: {a: [x, {{title}}], b: {{date}}}\n---\n', { ...values, title: 'c]d' })).toBe('---\nm: {a: [x, "c]d"], b: 2026-03-14}\n---\n');
    expect(fillTemplate('---\nm: {a: {{title}}}\n---\n', { ...values, title: '{x}' })).toBe('---\nm: {a: "{x}"}\n---\n');
    // Brackets inside quotes are text, not a collection.
    expect(fillTemplate('---\nm: {a: "[{", b: {{title}}}\n---\n', values)).toBe('---\nm: {a: "[{", b: "b, evil: yes"}\n---\n');
  });

  it('still escapes quotes on a frontmatter line longer than a property line can be', () => {
    const values = { title: `O'Brien "notes"`, date: '2026-03-14', time: '09:05' };
    const pad = 'x'.repeat(MAX_LINE + 10);
    expect(fillTemplate(`---\nsingle: '${pad} {{title}}'\n---\n`, values)).toBe(`---\nsingle: '${pad} O''Brien "notes"'\n---\n`);
    expect(fillTemplate(`---\ndouble: "${pad} {{title}}"\n---\n`, values)).toBe(`---\ndouble: "${pad} O'Brien \\"notes\\""\n---\n`);
    expect(fillTemplate(`---\nm: {a: ${pad}, b: {{title}}}\n---\n`, { ...values, title: 'b, c' })).toBe(`---\nm: {a: ${pad}, b: "b, c"}\n---\n`);
  });

  it('fills long, many-placeholder frontmatter lines in linear time', () => {
    const SLOW = 1500;
    const values = { title: `a'b, {c}`, date: '2026-03-14', time: '09:05' };
    const lines = [
      `single: '${'{{title}} '.repeat(20_000)}'`,
      `double: "${'\\{{title}}"'.repeat(20_000)}`,
      `map: ${'{a: {{title}}, '.repeat(20_000)}`,
      `odd: ${"'{{title}}".repeat(20_000)}`,
    ];
    for (const line of lines) {
      expect(line.length).toBeGreaterThan(100_000);
      const started = performance.now();
      fillTemplate(`---\n${line}\n---\n`, values);
      expect(performance.now() - started).toBeLessThan(SLOW);
    }
  });

  it('writes the computer’s own date and time', () => {
    expect(localDateTime(new Date(2026, 0, 5, 7, 3))).toEqual({ date: '2026-01-05', time: '07:03' });
  });

  it('names daily notes by day, and refuses days that do not exist', () => {
    expect(dailyPath('Daily', '2026-03-14')).toBe('Daily/2026-03-14.md');
    expect(isDay('2024-02-29')).toBe(true);
    expect(isDay('2026-02-29')).toBe(false);
    expect(isDay('2026-3-14')).toBe(false);
    expect(() => dailyPath('Daily', '../x')).toThrow();
  });
});

describe('daily notes', () => {
  it('makes the day’s note from the Daily template, folder and all, then opens the same one', async () => {
    const app = withClock();
    const first = await request(app).post('/api/daily').send({ date: '2026-03-13' }).expect(201);
    expect(first.body).toMatchObject({ created: true, note: { path: 'Daily/2026-03-13.md' } });
    // The note's own day, not today's; the time it was made.
    expect(read('Daily/2026-03-13.md')).toBe('---\ndate: 2026-03-13\ntags: [daily]\n---\n\n# 2026-03-13\n\nWritten at 09:05. {{unknown}} stays.\n');

    writeFileSync(join(root, 'Daily', '2026-03-13.md'), 'Edited.\n');
    const again = await request(app).post('/api/daily').send({ date: '2026-03-13' }).expect(200);
    expect(again.body).toMatchObject({ created: false, note: { content: 'Edited.\n' } });
  });

  it('starts empty without a Daily template, in the folder the settings name', async () => {
    const app = withClock({ dailyFolder: 'Journal', templatesFolder: 'Nothing here' });
    await request(app).post('/api/daily').send({ date: '2026-03-14' }).expect(201);
    expect(read('Journal/2026-03-14.md')).toBe('');
  });

  it('refuses a date that is not a day', async () => {
    expect((await request(server).post('/api/daily').send({ date: '2026-13-01' }).expect(400)).body.code).toBe('BAD_REQUEST');
    expect((await request(server).post('/api/daily').send({ date: '../../x' }).expect(400)).body.code).toBe('BAD_REQUEST');
  });
});

describe('templates', () => {
  it('lists the templates folder', async () => {
    const list = (await request(server).get('/api/templates').expect(200)).body;
    expect(list).toEqual([
      { name: 'Daily', path: 'Templates/Daily.md' },
      { name: 'Meeting', path: 'Templates/Meeting.md' },
    ]);
    expect((await request(server).get('/api/settings').expect(200)).body).toEqual({ dailyFolder: 'Daily', templatesFolder: 'Templates' });
  });

  it('starts a new note from a template, making its folders when asked', async () => {
    const app = withClock();
    await request(app).post('/api/notes').send({ path: 'Meetings/2026/Seed swap.md', template: 'meeting', makeFolders: true }).expect(201);
    expect(read('Meetings/2026/Seed swap.md')).toBe('---\ntitle: Seed swap\ndate: 2026-03-14\n---\n\n# Seed swap\n');
  });

  it('refuses a template that is not there, and folders it was not asked to make', async () => {
    expect((await request(server).post('/api/notes').send({ path: 'A.md', template: 'Nope' }).expect(404)).body.code).toBe('NOT_FOUND');
    await request(server).post('/api/notes').send({ path: 'New/A.md' }).expect(404);
    expect(existsSync(join(root, 'New'))).toBe(false);
    await request(server).post('/api/notes').send({ path: '../Outside/A.md', makeFolders: true }).expect(400);
    expect(existsSync(join(base, 'Outside'))).toBe(false);
  });

  it('gives an empty list when there is no templates folder', async () => {
    const app = createApp(normalizeConfig({ notesRoot: root, templatesFolder: 'Patterns' }, base));
    expect((await request(app).get('/api/templates').expect(200)).body).toEqual([]);
  });
});

describe('the daily-note and template routes', () => {
  it('match their paths exactly, like the rest of the API', async () => {
    await request(server).get('/api/settings').expect(200);
    await request(server).get('/api/Settings').expect(404);
    await request(server).get('/api/templates/').expect(404);
    await request(server).post('/api/DAILY').send({}).expect(404);
  });
});
