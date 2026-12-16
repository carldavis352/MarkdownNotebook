import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import { MAX_LINE, readProperties } from '../src/notes/frontmatter.js';
import { dailyPath, fillTemplate, isDay, localDateTime } from '../src/notes/templates.js';
import { journalRouter } from '../src/routes/journal.js';
import { notebookRouter } from '../src/routes/notebook.js';
import { bestTime, timeLimit } from './timing.js';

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

  /** The frontmatter of a filled template, read by a real YAML parser (1.2, and the older 1.1). */
  const parsed = (template: string, title: string): unknown[] => {
    const filled = fillTemplate(`---\n${template}\n---\n`, { title, date: '2026-03-14', time: '09:05' });
    const head = filled.slice(4, filled.indexOf('\n---\n', 3));
    return (['1.2', '1.1'] as const).map((version) => YAML.parse(head, { version, mapAsMap: true }));
  };
  const both = (template: string, title: string, expected: unknown) => {
    for (const result of parsed(template, title)) expect(result, `${template} with ${title}`).toEqual(expected);
  };
  const map = (entries: [unknown, unknown][]) => new Map(entries);

  it('writes a value with a placeholder and other text as one YAML text', () => {
    both('k: {{title}} notes', 'a: b', map([['k', 'a: b notes']]));
    both('k: {{date}} {{title}}', 'a: b', map([['k', '2026-03-14 a: b']]));
    both('k: {{title}}{{title}}', 'x', map([['k', 'xx']]));
    both('k: Notes on {{title}}', 'say "hi" \\ ok', map([['k', 'Notes on say "hi" \\ ok']]));
    both('- {{title}} and more', '#1, [x]', ['#1, [x] and more']);
    both('k: {{title}}', 'Kit\u2028Harlow', map([['k', 'Kit\u2028Harlow']]));
  });

  it('quotes a name that YAML would read as something other than text', () => {
    const names = ['null', '~', 'True', 'false', 'yes', 'NO', 'on', 'Off', 'y', 'n', '1e3', '0x1F', '0o7', '+1', '-2.5', '1_000', '.inf', '-.Inf', '.NaN', '2026-01-01', '2026-01-01 10:00', '12:30', '0b101'];
    for (const name of names) {
      both('k: {{title}}', name, map([['k', name]]));
      both('- {{title}}', name, [name]);
      both('tags: [x, {{title}}]', name, map([['tags', ['x', name]]]));
      both('m: {a: {{title}}, b: 1}', name, map([['m', map([['a', name], ['b', 1]])]]));
      both('{{title}}: 1', name, map([[name, 1]]));
      both('{{title}}: {{title}}', name, map([[name, name]]));
      both('k: {{title}} # a comment', name, map([['k', name]]));
    }
    // Next to other text it is text already, and is left as it is.
    expect(fillTemplate('---\nk: a-{{title}}\n---\n', { title: 'true', date: '', time: '' })).toBe('---\nk: "a-true"\n---\n');
    expect(fillTemplate('---\nk: [a{{title}}]\n---\n', { title: 'true', date: '', time: '' })).toBe('---\nk: [atrue]\n---\n');
  });

  it('fills a map inside a list item, and nested maps, as values of their own', () => {
    both('k:\n  - a: {{title}}', 'a: b', map([['k', [map([['a', 'a: b']])]]]));
    both('k:\n  - a: {{title}}\n    b: {{title}} notes', 'a: b', map([['k', [map([['a', 'a: b'], ['b', 'a: b notes']])]]]));
    both('- - {{title}}', 'true', [['true']]);
    both('k:\n  a: {{title}}\n  b: x {{title}}', '#1, [x]', map([['k', map([['a', '#1, [x]'], ['b', 'x #1, [x]']])]]));
    for (const name of ['true', '1e3', '2026-01-01', '<<']) both('k:\n  - a: {{title}}', name, map([['k', [map([['a', name]])]]]));
  });

  it('quotes a name after an anchor or a tag', () => {
    for (const name of ['true', '1e3', 'null', 'a: b', '#1', '<<']) {
      both('k: &a {{title}}', name, map([['k', name]]));
      both('k: !!str {{title}}', name, map([['k', name]]));
      both('k: &a !!str {{title}}', name, map([['k', name]]));
      both('- &a {{title}}', name, [name]);
      both('k: &a "{{title}}"', name, map([['k', name]]));
      both('m: {a: &x {{title}}, b: 1}', name, map([['m', map([['a', name], ['b', 1]])]]));
      both('tags: [x, !!str {{title}}]', name, map([['tags', ['x', name]]]));
    }
    // An alias is left alone.
    expect(fillTemplate('---\na: &x 1\nk: *x\n---\n', { title: 'x', date: '', time: '' })).toBe('---\na: &x 1\nk: *x\n---\n');
  });

  it('puts a name in a block text as it is, keeping its indentation', () => {
    const name = `Robin: "plans" #1, [x]`;
    both('k: |\n  {{title}}\n    and {{title}}\nnext: {{title}}', name, map([['k', `${name}\n  and ${name}\n`], ['next', name]]));
    both('k: >-\n  {{title}}\n\n  more', name, map([['k', `${name}\nmore`]]));
    both('- |\n  {{title}}\n- {{title}}', name, [`${name}\n`, name]);
    both('k:\n  - a: |\n      {{title}}\n    b: {{title}}', name, map([['k', [map([['a', `${name}\n`], ['b', name]])]]]));
    both('k: !!str | # notes\n  {{title}}', 'true', map([['k', 'true\n']]));
    // (A line break by YAML 1.1's reckoning would end the block early; it becomes a space.)
    both('k: |\n  {{title}}', 'Kit\u2028evil: yes', map([['k', 'Kit evil: yes\n']]));
    expect(fillTemplate('---\nk: |\r\n  {{title}}\r\n---\r\n', { title: 'a: b', date: '', time: '' })).toBe('---\nk: |\r\n  a: b\r\n---\r\n');
  });

  it('quotes a name YAML 1.1 would read as a merge key', () => {
    both('{{title}}: 1', '<<', map([['<<', 1]]));
    both('m: {{{title}}: 1}', '<<', map([['m', map([['<<', 1]])]]));
    both('k: {{title}}', '<<', map([['k', '<<']]));
  });

  it('leaves a date bare where {{date}} is the whole value, and quotes a time', () => {
    const filled = fillTemplate('---\nday: {{date}}\nat: {{time}}\n---\n', { title: 'x', date: '2026-03-14', time: '09:05' });
    expect(filled).toBe('---\nday: 2026-03-14\nat: "09:05"\n---\n');
    expect(YAML.parse(filled.slice(4, -5), { version: '1.1' }).at).toBe('09:05');
  });

  it('fills long, many-placeholder frontmatter lines in linear time', () => {
    const values = { title: `a'b, {c}`, date: '2026-03-14', time: '09:05' };
    const lines = [
      `single: '${'{{title}} '.repeat(20_000)}'`,
      `double: "${'\\{{title}}"'.repeat(20_000)}`,
      `map: ${'{a: {{title}}, '.repeat(20_000)}`,
      `odd: ${"'{{title}}".repeat(20_000)}`,
      `mixed: ${'{{title}} x '.repeat(20_000)}`,
      `${' '.repeat(60_000)}- ${'{{title}} - '.repeat(10_000)}`,
      `${'k'.repeat(120_000)}`,
      `${'a '.repeat(60_000)}: {{title}}`,
      `[${'{{title}}: {{date}}, '.repeat(10_000)}]`,
      `k: ${'&a !!str '.repeat(12_000)}{{title}}`,
      `m: [${'&a !b{{title}} {{title}}, '.repeat(5_000)}]`,
      `${'- '.repeat(30_000)}a: ${'&a{{title}}'.repeat(10_000)}`,
      `k: |\n${'  {{title}} x\n'.repeat(10_000)}`,
    ];
    for (const line of lines) {
      expect(line.length).toBeGreaterThan(100_000);
      expect(
        bestTime(() => {
          fillTemplate(`---\n${line}\n---\n`, values);
        }),
      ).toBeLessThan(timeLimit());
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
    const settings = (await request(server).get('/api/settings').expect(200)).body as Record<string, string>;
    expect(settings).toMatchObject({ dailyFolder: 'Daily', templatesFolder: 'Templates', attachmentsDir: 'attachments', maxUploadMB: 50 });
    // An id for the notebook, the same each time, that does not give its location away.
    expect(settings['notebookId']).toMatch(/^[0-9a-f]{16}$/);
    expect((await request(server).get('/api/settings').expect(200)).body.notebookId).toBe(settings['notebookId']);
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

describe('a template filled in for a note that already exists', () => {
  const fill = (app: ReturnType<typeof createApp>, name: string, note: string) => request(app).get(`/api/templates/fill?${new URLSearchParams({ name, note }).toString()}`);

  it('fills the placeholders for that note, and writes nothing', async () => {
    const app = withClock();
    const res = await fill(app, 'meeting', 'Meetings/Seed group.md').expect(200);
    expect(res.body.content).toBe('---\ntitle: Seed group\ndate: 2026-03-14\n---\n\n# Seed group\n');
    expect(existsSync(join(root, 'Meetings', 'Seed group.md'))).toBe(false);
  });

  it('gives a daily note its own day', async () => {
    const res = await fill(withClock(), 'Daily', 'Daily/2026-03-02.md').expect(200);
    expect(res.body.content).toContain('date: 2026-03-02');
  });

  it('refuses a missing template, a bad note path, and a missing name', async () => {
    await fill(server, 'Nope', 'Welcome.md').expect(404);
    await fill(server, 'Meeting', '../outside.md').expect(400);
    await fill(server, 'Meeting', 'Welcome.txt').expect(400);
    await fill(server, '', 'Welcome.md').expect(400);
    await fill(server, '../Welcome', 'Welcome.md').expect(404);
  });
});

it('refuses a note path given twice (an array, not text)', async () => {
  await request(server).get('/api/templates/fill?name=Meeting&note=a.md&note=b.md').expect(400);
  await request(server).get('/api/templates/fill?name=Meeting&name=Daily&note=a.md').expect(400);
});
