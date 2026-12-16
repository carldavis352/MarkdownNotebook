import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import { LM_STUDIO, parseArgs, sendToModel, UsageError } from '../src/export-cli.js';
import { selectNotes, writeExport } from '../src/notes/export.js';

let base: string;
let root: string;
let server: ReturnType<typeof createApp>;

const note = (path: string, text: string) => {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), text);
};

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'notebook-export-'));
  root = join(base, 'Garden Journal');
  mkdirSync(root);
  note('Daily/2026-03-14.md', '---\ntags: [garden]\n---\n# Saturday\n\nSowed peas.\n');
  note('Daily/2026-03-02.md', 'Bought compost.\n');
  note('Recipes/Tomato soup.md', '---\ntitle: Tomato soup\ndate: 2026-02-01\ntags: [recipe, Garden]\n---\nServes 4.\n');
  note('Welcome.md', 'Start here.\n');
  note('private/Diary.md', '---\ndate: 2026-03-05\ntags: [garden]\n---\nsecret-words\n');
  note('Private/Other.md', 'more-secret-words\n');
  note('attachments/readme.md', 'not a note');
  note('.obsidian/x.md', 'tool file');
  // The app's own folders (block layouts) name notes by path, the private ones too.
  note('.layout/private/Diary.md', 'layout-of-a-private-note');
  note('.layout/Recipes/Tomato soup.json.md', 'layout-file');
  server = createApp(normalizeConfig({ notesRoot: root, history: false }, base), '1');
});

afterEach(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

describe('GET /api/export', () => {
  it('gives every note but the private ones, dated oldest first, as Markdown', async () => {
    const res = await request(server).get('/api/export').expect(200);
    expect(res.headers['content-type']).toMatch(/^text\/markdown/);
    expect(res.headers['cache-control']).toBe('no-store');
    const text = res.text;
    expect(text).not.toContain('secret-words');
    expect(text).not.toContain('not a note');
    expect(text).not.toContain('tool file');
    expect(text).not.toContain('layout-');
    expect(text).not.toContain('.layout');
    expect(text).not.toContain('Diary');
    const titles = [...text.matchAll(/^# (.+)$/gm)].map((m) => m[1]);
    expect(titles).toEqual(['Tomato soup', '2026-03-02', '2026-03-14', 'Saturday', 'Welcome']);
    expect(text).toContain('# Tomato soup\n*2026-02-01*\n**Tags:** recipe, Garden\n**Note:** Recipes/Tomato soup.md\n\nServes 4.');
    expect(text).not.toContain('title: Tomato soup');
  });

  it('filters by dates, tag and folder', async () => {
    const titles = async (q: string) => [...(await request(server).get(`/api/export?${q}`).expect(200)).text.matchAll(/^\*\*Note:\*\* (.+)$/gm)].map((m) => m[1]);
    expect(await titles('from=2026-03-01')).toEqual(['Daily/2026-03-02.md', 'Daily/2026-03-14.md']);
    expect(await titles('to=2026-03-01')).toEqual(['Recipes/Tomato soup.md']);
    expect(await titles('tag=garden')).toEqual(['Recipes/Tomato soup.md', 'Daily/2026-03-14.md']);
    expect(await titles('tag=%23GARDEN&from=2026-03-01')).toEqual(['Daily/2026-03-14.md']);
    expect(await titles('folder=Recipes')).toEqual(['Recipes/Tomato soup.md']);
    expect(await titles('folder=Nothing')).toEqual([]);
  });

  it('gives JSON when asked', async () => {
    const res = await request(server).get('/api/export?format=json&folder=Daily').expect(200);
    expect(res.body.noteCount).toBe(2);
    expect(res.body.truncated).toBe(false);
    expect(res.body.markdown).toContain('Sowed peas.');
    expect(res.body.markdown).toContain('\n\n---\n\n');
  });

  it('refuses a wrong filter, and the private folder by name', async () => {
    for (const q of ['from=yesterday', 'to=2026-3-1', 'format=html', 'folder=../x', 'folder=private', 'folder=PRIVATE/x', 'from=2026-01-01&from=2026-02-01']) {
      await request(server).get(`/api/export?${q}`).expect(400);
    }
  });
});

describe('writing an export', () => {
  it('stops at the size limit and says so', async () => {
    let text = '';
    const summary = await writeExport(root, ['attachments'], {}, 'md', { write: (t) => void (text += t) }, { maxBytes: 200 });
    expect(summary.truncated).toBe(true);
    expect(summary.notes).toBeLessThan(5);
    expect(text).toContain('The export stopped here');
  });

  it('stops reading at the note limit and says so', async () => {
    let text = '';
    const summary = await writeExport(root, ['attachments'], {}, 'md', { write: (t) => void (text += t) }, { maxNotes: 2 });
    expect(summary).toMatchObject({ truncated: true, notes: 2 });
    expect(text).toContain('stopped here, at 2 notes');
  });

  it('reads only the start of each note to choose it, also past 8 KB of frontmatter', async () => {
    note('Long.md', `---\nnotes: ${'x'.repeat(20_000)}\ntags: [longread]\n---\nbody\n`);
    note('Huge.md', `---\nnotes: ${'x'.repeat(100_000)}\ntags: [longread]\n---\nbody\n`);
    const picked = (await selectNotes(root, ['attachments'], { tag: 'longread' })).notes.map((n) => n.path);
    expect(picked).toEqual(['Long.md']);
  });

  it('writes valid JSON with any text in the notes', async () => {
    note('Odd.md', 'quote " backslash \\ newline\n tab\t nul\u0000 end');
    let text = '';
    await writeExport(root, ['attachments'], {}, 'json', { write: (t) => void (text += t) });
    expect(JSON.parse(text).markdown).toContain('quote " backslash \\ newline\n tab\t nul\u0000 end');
  });
});

describe('the export command', () => {
  it('sends nothing unless --send is given', () => {
    expect(parseArgs([]).send).toBeNull();
    expect(parseArgs(['--from', '2026-01-01', '--out', 'notes.md']).send).toBeNull();
  });

  it('sends to LM Studio on this computer by default, elsewhere only when told', () => {
    expect(parseArgs(['--send'])).toMatchObject({ send: LM_STUDIO, sendGiven: false });
    expect(parseArgs(['--send', '--tag', 'garden'])).toMatchObject({ send: LM_STUDIO, filter: { tag: 'garden' } });
    expect(parseArgs(['--send', 'http://100.64.0.10:1234/v1/chat/completions'])).toMatchObject({ send: 'http://100.64.0.10:1234/v1/chat/completions', sendGiven: true });
  });

  it('refuses unknown options, bad values and odd addresses', () => {
    for (const bad of [['--nope'], ['--from'], ['--from', 'soon'], ['--format', 'pdf'], ['--send', 'file:///etc/passwd'], ['--send', 'not a url'], ['--send', 'https://user:pw@example.com/'], ['--send', '--out', 'x.md'], ['--folder', 'private']]) {
      expect(() => parseArgs(bad), bad.join(' ')).toThrow(UsageError);
    }
  });

  it('asks the model with the notes and gives back its answer', async () => {
    let sent: { url: string; body: { model: string; messages: { role: string; content: string }[] } } | null = null;
    const fake = (async (url: string, init: RequestInit) => {
      sent = { url, body: JSON.parse(String(init.body)) };
      return new Response(JSON.stringify({ choices: [{ message: { content: 'Themes: peas.' } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await sendToModel(LM_STUDIO, 'local-model', 'Summarise.', '# Notes', fake)).toBe('Themes: peas.');
    expect(sent!.url).toBe(LM_STUDIO);
    expect(sent!.body.messages).toEqual([{ role: 'system', content: 'Summarise.' }, { role: 'user', content: '# Notes' }]);
  });
});
