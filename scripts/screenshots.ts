// Takes the pictures in docs/images (npm run docs:screenshots) from the invented demo notebook.
// Needs a build, and Edge or Chrome (SCREENSHOT_BROWSER=chrome); no browser is downloaded. The pictures
// show the dark theme. The demo runs on port 8871, or DEMO_PORT. SCREENSHOTS_ONLY=drive takes only
// the Google Drive pictures; SCREENSHOTS_ONLY=blocks,blocks-freeform (picture names) takes only those
// (sync-conflicts,sync-devices: only peer sync's).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from 'playwright-core';
import { DEMO_NOTEBOOK, startDemo } from './demo.ts';

const out = resolve(fileURLToPath(import.meta.url), '../../docs/images');
mkdirSync(out, { recursive: true });

const only = process.env.SCREENSHOTS_ONLY;
/** Just these pictures, when SCREENSHOTS_ONLY names them. */
const wanted = only && only !== 'drive' ? new Set(only.split(',')) : null;
const browser = await chromium.launch({ channel: process.env.SCREENSHOT_BROWSER ?? 'msedge' });

/** A fresh browser profile each time, so no remembered mode or open folders carry over; dark, as the docs show it. */
async function fresh(): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' });
  return context.newPage();
}

/** The same, as a phone: a narrow screen that is touched. */
async function phone(): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'dark' });
  return context.newPage();
}

async function shot(page: Page, name: string, { hover = false } = {}): Promise<void> {
  if (wanted && !wanted.has(name)) return;
  // No hover highlight in the tree (unless the picture is of what hovering shows), and fonts settled.
  if (!hover) await page.mouse.move(1270, 790);
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(out, `${name}.png`) });
  console.log(`docs/images/${name}.png`);
}

/**
 * A `.git` folder in the notebook with two older versions of `note`, as an older install left it.
 * Made with a work tree of its own, so nothing in the notebook but `.git` changes; invented author.
 */
function olderHistory(notes: string, note: string): void {
  const work = mkdtempSync(join(tmpdir(), 'markdown-notebook-older-'));
  const empty = join(work, '.empty-config');
  writeFileSync(empty, '');
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.toUpperCase().startsWith('GIT_')) env[k] = v;
  const run = (args: string[], date?: string) =>
    execFileSync('git', ['-c', 'user.name=Robin Vale', '-c', 'user.email=robin@example.com', '-c', 'commit.gpgsign=false', `--git-dir=${join(notes, '.git')}`, `--work-tree=${work}`, ...args], {
      env: { ...env, GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: '1', ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) },
      stdio: 'ignore',
    });
  try {
    run(['init', '--quiet', '--initial-branch=main']);
    const file = join(work, ...note.split('/'));
    mkdirSync(join(file, '..'), { recursive: true });
    const now = readFileSync(join(notes, ...note.split('/')), 'utf8');
    const lines = now.split('\n');
    for (const [text, date] of [
      [lines.slice(0, 7).join('\n'), '2025-04-02T09:00:00Z'],
      [lines.slice(0, 9).join('\n'), '2025-05-10T18:30:00Z'],
    ] as const) {
      writeFileSync(file, `${text}\n`);
      run(['add', '--', note]);
      run(['commit', '--quiet', '-m', 'Saved', '--', note], date);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Open a note in one of the four views. */
async function openNote(base: string, path: string, mode: 'Blocks' | 'Preview' | 'Live' | 'Source'): Promise<Page> {
  const page = await fresh();
  await page.goto(`${base}/?note=${encodeURIComponent(path)}`);
  await page.getByRole('button', { name: mode, exact: true }).click();
  if (mode === 'Preview') await page.getByTestId('preview').waitFor();
  else if (mode === 'Blocks') await page.getByTestId('block-rendered').first().waitFor();
  else await page.locator(`[data-ready="${mode === 'Live' ? 'live' : 'source'}"] .cm-content`).waitFor();
  return page;
}

if (only !== 'drive') {
  // The history is shared in the notebook, for the picture of reading it with history off.
  const demo = await startDemo({ share: true });
  try {
    // The start page, as it looks when the notes folder can't be found.
    let page = await fresh();
    await page.route('**/api/health', async (route) => {
      const health = (await (await route.fetch()).json()) as Record<string, unknown>;
      await route.fulfill({ json: { ...health, configured: false, notes: 'missing', notebook: DEMO_NOTEBOOK } });
    });
    await page.goto(demo.base);
    await page.getByText('cannot be found').waitFor();
    await shot(page, 'start-page');

    page = await openNote(demo.base, 'Atlas/Recipes/Tomato soup.md', 'Preview');
    await page.locator('[data-testid=tree-folder][data-path="Atlas/Garden Journal"] .label').click({ position: { x: 10, y: 8 } });
    await shot(page, 'notes-preview');

    page = await openNote(demo.base, 'Efforts/Acme Co kickoff.md', 'Live');
    // The cursor on one line shows its Markdown; the rest reads as the note.
    await page.locator('.cm-line', { hasText: 'Robin Vale (Acme Co)' }).click();
    await page.keyboard.press('End');
    await shot(page, 'editor-live');

    page = await openNote(demo.base, 'Atlas/Garden Journal/Spring planting.md', 'Source');
    await shot(page, 'editor-source');

    page = await openNote(demo.base, 'Efforts/Tasks.md', 'Preview');
    await shot(page, 'task-list');

    // The note header: place, Copy path, the frontmatter as written, the theme, Linked from; then folded.
    page = await openNote(demo.base, 'Calendar/2026-03-13.md', 'Blocks');
    await page.getByTestId('header-backlinks').waitFor();
    await shot(page, 'note-header');
    await page.getByTestId('header-fold').click();
    await shot(page, 'note-header-folded');

    // Closing a tab with unsaved changes (Auto-save off) asks first.
    page = await openNote(demo.base, 'Efforts/Tasks.md', 'Live');
    await page.locator('.cm-line', { hasText: 'Fix the gate latch' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' and oil the hinge');
    await page.keyboard.press('Control+w');
    await page.getByTestId('tab-close-warning').waitFor();
    await shot(page, 'tab-close');

    // A link to a note not made yet asks before making it.
    page = await openNote(demo.base, 'Efforts/Tasks.md', 'Blocks');
    await page.getByText('Pea trellis').first().click();
    await page.getByTestId('wikilink-create-prompt').waitFor();
    await shot(page, 'link-create');

    // Blocks: a note as cards, one being edited.
    page = await openNote(demo.base, 'Atlas/Garden Journal/Bed board.md', 'Blocks');
    await shot(page, 'blocks');
    await page.getByTestId('block-rendered').nth(2).dblclick();
    await page.locator('.block-editor').press('End');
    await page.keyboard.type(' Thin them to ==5 cm apart==.');
    await shot(page, 'blocks-edit');

    // The same note as a freeform board: two cards dragged beside the first.
    page = await openNote(demo.base, 'Atlas/Garden Journal/Bed board.md', 'Blocks');
    await page.getByTestId('view-toggle').click();
    await page.getByTestId('board').waitFor();
    for (const [i, dx, dy] of [[1, 460, -216], [2, 0, -216], [3, 460, -432]] as const) {
      await page.getByTestId('drag-handle').nth(i).scrollIntoViewIfNeeded();
      const box = (await page.getByTestId('drag-handle').nth(i).boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 8 });
      await page.mouse.up();
    }
    await page.locator('.page').evaluate((el) => el.scrollTo(0, 0));
    await shot(page, 'blocks-freeform');

    page = await openNote(demo.base, 'Atlas/Snippets/Rename photos.md', 'Preview');
    await page.locator('.hljs-keyword').first().waitFor();
    await shot(page, 'code-block');

    // The tree: a folder's buttons, shown on pointing at it; a starred note; the sort orders.
    page = await openNote(demo.base, 'Atlas/Recipes/Tomato soup.md', 'Preview');
    await page.locator('[data-testid=tree-folder][data-path="Atlas/Garden Journal"] .label').click({ position: { x: 10, y: 8 } });
    await page.locator('[data-testid=tree-folder][data-path="Atlas/Garden Journal"]').hover();
    await shot(page, 'tree-row-actions', { hover: true });
    await page.getByTestId('sort-button').click();
    await page.getByTestId('sort-menu').waitFor();
    await shot(page, 'tree-sort');
    await page.keyboard.press('Escape');

    // Making a folder: its name typed in the tree.
    await page.getByTestId('new-root-folder').click();
    await page.getByTestId('new-folder-input').fill('Harvest log');
    await shot(page, 'tree-new-folder');
    await page.keyboard.press('Escape');

    // Deleting a folder says what it holds first.
    await page.locator('[data-testid=tree-folder][data-path="Atlas/Garden Journal"]').hover();
    await page.locator('[data-testid=tree-folder][data-path="Atlas/Garden Journal"] [data-testid=delete-folder]').click();
    await page.getByTestId('delete-folder-confirm').waitFor();
    await shot(page, 'delete-folder');
    await page.getByTestId('delete-folder-no').click();

    // Making a note private asks first (and is cancelled here: later pictures need the note).
    await page.locator('[data-testid=tree-note][data-path="Atlas/Recipes/Tomato soup.md"]').hover();
    await page.locator('[data-testid=tree-note][data-path="Atlas/Recipes/Tomato soup.md"] [data-testid=make-private]').click();
    await page.getByTestId('make-private-confirm').waitFor();
    await shot(page, 'make-private');
    await page.getByTestId('make-private-no').click();

    // A daily note, with the calendar open on its month. The browser's clock says 16 March 2026.
    page = await fresh();
    await page.clock.setFixedTime(new Date(2026, 2, 16, 9, 0));
    await page.goto(`${demo.base}/?note=${encodeURIComponent('Calendar/2026-03-13.md')}`);
    await page.getByRole('button', { name: 'Live', exact: true }).click();
    await page.locator('[data-ready="live"] .cm-content').waitFor();
    await page.getByRole('button', { name: 'Pick a day' }).click();
    await page.locator('app-calendar .day.on').waitFor();
    await shot(page, 'daily-note');

    // A new note can start from a template.
    page = await openNote(demo.base, 'Efforts/Acme Co kickoff.md', 'Preview');
    await page.locator('[data-testid=tree-folder][data-path="Efforts"]').hover();
    await page.locator('[data-testid=tree-folder][data-path="Efforts"] [data-testid=new-note]').click();
    await page.getByTestId('new-note-input').fill('Seed group');
    await page.getByTestId('template-picker').selectOption('Meeting');
    await page.getByTestId('new-note-input').focus();
    await shot(page, 'new-from-template');
    await page.keyboard.press('Escape');

    // Applying a template to a note that already exists.
    page = await openNote(demo.base, 'Efforts/Acme Co kickoff.md', 'Blocks');
    await page.getByTestId('template-toggle').click();
    await page.getByTestId('template-select').selectOption('Meeting');
    await shot(page, 'apply-template');

    // The properties panel above a note, a tag being added.
    page = await openNote(demo.base, 'Atlas/Garden Journal/Seed swap.md', 'Live');
    await page.getByTestId('properties-toggle').click();
    await page.getByTestId('properties').waitFor();
    await page.getByLabel('Add to tags').fill('swap');
    await shot(page, 'properties');

    // Search: results in place of the tree, with the words found marked.
    page = await openNote(demo.base, 'Atlas/Recipes/Tomato soup.md', 'Preview');
    await page.getByLabel('Search notes').fill('seed');
    await page.getByTestId('search-results').locator('mark').first().waitFor();
    // Scrolled down to the files found, below the notes.
    await page.getByTestId('search-file').first().waitFor();
    await page.getByTestId('search-results').evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await shot(page, 'search');

    // Find or create: part of a name, the closest notes, and the offer to make a new one.
    page = await openNote(demo.base, 'Atlas/Garden Journal/Spring planting.md', 'Preview');
    await page.keyboard.press('Control+o');
    await page.getByTestId('quick-open').waitFor();
    await page.waitForTimeout(150);
    await page.keyboard.type('seed');
    await page.getByTestId('quick-open').locator('mark').first().waitFor();
    await shot(page, 'quick-open');

    // A note with a picture, a recording and a PDF attached.
    page = await openNote(demo.base, 'Atlas/Garden Journal/Seedlings.md', 'Preview');
    await page.locator('[data-testid=preview] img').evaluate((img: HTMLImageElement) => img.decode());
    await shot(page, 'attachments');

    // A picture's size, `{width=N}`: in Live, the line being edited shows it, the picture still drawn after it.
    page = await openNote(demo.base, 'Atlas/Garden Journal/Seedlings.md', 'Live');
    await page.locator('.lp-embed img').first().evaluate((img: HTMLImageElement) => img.decode());
    await page.locator('.cm-line', { hasText: 'Photo from the kitchen windowsill' }).click();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('End');
    await page.locator('.lp-embed img').first().evaluate((img: HTMLImageElement) => img.decode());
    await shot(page, 'picture-sizes');

    // Sizing a picture in a block card: its corner grip, dragged.
    page = await openNote(demo.base, 'Atlas/Garden Journal/Seedlings.md', 'Blocks');
    const grip = page.locator('[data-grip]').first();
    await page.locator('.img-wrap img').first().evaluate((img: HTMLImageElement) => img.decode());
    const corner = (await grip.boundingBox())!;
    await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
    await page.mouse.down();
    await page.mouse.move(corner.x - 60, corner.y - 30, { steps: 6 });
    await page.mouse.up();
    await page.locator('.img-wrap img').first().hover();
    await shot(page, 'blocks-picture-resize', { hover: true });

    page = await openNote(demo.base, 'Atlas/Garden Journal/Seedlings.md', 'Preview');
    // A YouTube link, drawn as a player that loads nothing until it is clicked.
    await page.locator('[data-yt-play]').scrollIntoViewIfNeeded();
    await shot(page, 'youtube');

    // Files that are not notes, in the tree beside the notes: a CSV open as text.
    page = await fresh();
    await page.goto(`${demo.base}/?file=${encodeURIComponent('Atlas/Garden Journal/Bed sizes.csv')}`);
    await page.getByTestId('file-text').waitFor();
    await page.locator('[data-testid=tree-folder][data-path="attachments"] .label').click({ position: { x: 10, y: 8 } });
    await page.locator('[data-testid=tree-file][data-path="attachments/Seed list.pdf"]').waitFor();
    await shot(page, 'files-in-tree');

    // A PDF, shown in the page by the browser's own viewer.
    await page.locator('[data-testid=tree-file][data-path="attachments/Seed list.pdf"]').click();
    await page.getByTestId('file-pdf').waitFor();
    await page.frameLocator('[data-testid=file-pdf]').locator('body').waitFor({ state: 'attached' });
    // The viewer draws the page a moment after the frame loads.
    await page.waitForTimeout(2500);
    await shot(page, 'file-pdf');

    // Attachments no note uses, one picked to delete.
    await page.getByTestId('tab-insights').click();
    await page.getByRole('button', { name: 'Find unused attachments…' }).click();
    const unused = page.getByTestId('unused-attachments');
    await unused.locator('li').first().waitFor();
    await unused.locator('li input').first().check();
    await unused.locator('li img').first().evaluate((img: HTMLImageElement) => img.decode());
    await shot(page, 'unused-attachments');

    // Wikilinks and backlinks: the notes that link to the soup, below it.
    page = await openNote(demo.base, 'Atlas/Recipes/Tomato soup.md', 'Preview');
    await page.getByTestId('backlinks').locator('li').first().waitFor();
    await page.getByTestId('backlinks').evaluate((el) => el.scrollIntoView({ block: 'end' }));
    await shot(page, 'backlinks');

    // Renaming a note that others link to: asked first, then every link is changed.
    await page.locator('[data-testid=tree-note][data-path="Atlas/Recipes/Tomato soup.md"]').hover();
    await page.locator('[data-testid=tree-note][data-path="Atlas/Recipes/Tomato soup.md"] [data-testid=rename-note]').click();
    await page.getByTestId('rename-input').fill('Roast tomato soup');
    await page.getByTestId('rename-input').press('Enter');
    await page.locator('app-dialog dialog h2', { hasText: 'Update' }).waitFor();
    await shot(page, 'rename-links');
    await page.keyboard.press('Escape');

    // Tabs and split panes: three notes in tabs on the left, a fourth beside them.
    page = await openNote(demo.base, 'Atlas/Recipes/Tomato soup.md', 'Preview');
    await page.locator('[data-testid=tree-note]', { hasText: 'Basil pesto' }).locator('.label').click({ position: { x: 10, y: 8 }, modifiers: ['Control'] });
    await page.locator('[data-testid=tree-note]', { hasText: 'Welcome' }).locator('.label').click({ position: { x: 10, y: 8 }, modifiers: ['Control'] });
    await page.getByRole('tab', { name: 'Tomato soup' }).click();
    await page.getByTestId('split-right').click();
    await page.locator('[data-testid=tree-folder][data-path="Atlas/Garden Journal"] .label').click({ position: { x: 10, y: 8 } });
    await page.locator('[data-testid=tree-note]', { hasText: 'Spring planting' }).locator('.label').click({ position: { x: 10, y: 8 } });
    await page.getByTestId('pane').nth(1).getByRole('button', { name: 'Live', exact: true }).click();
    await page.locator('[data-ready="live"] .cm-content').waitFor();
    await page.getByTestId('pane-divider').focus();
    await page.keyboard.press('ArrowRight');
    await page.getByTestId('pane-divider').blur();
    await shot(page, 'tabs-split');

    // A note dragged from the tree to a pane's right edge, to open it in a new pane there.
    page = await openNote(demo.base, 'Atlas/Recipes/Tomato soup.md', 'Preview');
    await page.locator('[data-testid=tree-folder][data-path="Atlas/Garden Journal"] .label').click({ position: { x: 10, y: 8 } });
    await page.locator('[data-testid=tree-note][data-path="Atlas/Garden Journal/Seed swap.md"] .label').hover({ position: { x: 10, y: 8 } });
    await page.mouse.down();
    const pane = (await page.getByTestId('pane').boundingBox())!;
    await page.mouse.move(pane.x + pane.width / 2, pane.y + 200, { steps: 5 });
    await page.mouse.move(pane.x + pane.width - 60, pane.y + 220, { steps: 5 });
    await page.locator('[data-testid=pane-drop][data-zone=right]').waitFor();
    await shot(page, 'tabs-drop', { hover: true });
    await page.mouse.up();

    // On a phone: the note with the bar above it, then the tree's drawer pulled out over it.
    page = await phone();
    // (Its header starts folded on a phone, so the note opens in the view it opens in: Blocks.)
    await page.goto(`${demo.base}/?note=${encodeURIComponent('Atlas/Recipes/Tomato soup.md')}`);
    await page.getByTestId('block-rendered').first().waitFor();
    await shot(page, 'phone-note');
    await page.getByTestId('drawer-toggle').click();
    await page.locator('.shell.drawer-open').waitFor();
    await page.waitForTimeout(300);
    await shot(page, 'phone-drawer');

    // The sidebar's Insights tab: the daily-note streak, this day last year, the filter chips,
    // attachments and recently edited notes. The browser's clock says 14 March 2026.
    page = await fresh();
    await page.clock.setFixedTime(new Date(2026, 2, 14, 9, 0));
    await page.goto(`${demo.base}/?note=${encodeURIComponent('Welcome.md')}`);
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await page.getByTestId('tab-insights').click();
    await page.getByTestId('recall').waitFor();
    await page.getByTestId('recent').locator('li').first().waitFor();
    await page.getByTestId('tag-chip').first().waitFor();
    await shot(page, 'sidebar-insights');

    // Recently edited, with a daily note's theme: the note just changed, as another program would.
    // (A page of its own: with the clock stopped, the page above hears no changes.)
    page = await openNote(demo.base, 'Welcome.md', 'Preview');
    await page.getByTestId('tab-insights').click();
    await page.getByTestId('recent').locator('li').first().waitFor();
    utimesSync(join(demo.notes, 'Calendar', '2026-03-13.md'), new Date(), new Date());
    await page.getByTestId('recent-theme').first().waitFor();
    await page.getByTestId('recent').scrollIntoViewIfNeeded();
    await shot(page, 'recent-theme');

    // The Appearance panel: theme, text size, note width and the sidebar.
    page = await openNote(demo.base, 'Atlas/Garden Journal/Spring planting.md', 'Preview');
    await page.getByTestId('appearance').click();
    await page.locator('#appearance-panel').waitFor();
    await shot(page, 'appearance');

    // The same in the Sage palette.
    page = await fresh();
    await page.addInitScript(() => localStorage.setItem('markdown-notebook.palette', 'sage'));
    await page.goto(`${demo.base}/?note=${encodeURIComponent('Atlas/Garden Journal/Spring planting.md')}`);
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await page.getByTestId('preview').waitFor();
    await page.getByTestId('appearance').click();
    await page.locator('#appearance-panel').waitFor();
    await shot(page, 'appearance-sage');

    // Typing [[ offers the notes. (It types into the demo's Welcome note.)
    page = await openNote(demo.base, 'Welcome.md', 'Live');
    await page.locator('.cm-line').last().click();
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Soup ideas: [[to', { delay: 20 });
    await page.locator('.cm-tooltip-autocomplete li').first().waitFor();
    await shot(page, 'link-complete');

    // A note changed by another program while it has unsaved edits here. (Saves are held back, so
    // the edit stays unsaved.)
    page = await openNote(demo.base, 'Atlas/Garden Journal/Spring planting.md', 'Live');
    await page.route('**/api/notes/**', (route) => (route.request().method() === 'PUT' ? route.abort() : route.continue()));
    await page.locator('.cm-line', { hasText: 'The beds dried out' }).click();
    await page.keyboard.press('Home');
    await page.keyboard.type('Watered on Sunday. ');
    const spring = join(demo.notes, 'Atlas', 'Garden Journal', 'Spring planting.md');
    writeFileSync(spring, readFileSync(spring, 'utf8').replace('the sunflowers', 'the sunflowers and beans'));
    await page.getByText('This note changed outside this window').waitFor();
    await shot(page, 'changed-elsewhere');

    // Version history: two edits to a note, each saved as a version, then the history beside it.
    const api = (path: string, init?: RequestInit): Promise<Record<string, unknown>> =>
      fetch(`${demo.base}/api/${path}`, { ...init, headers: { 'Content-Type': 'application/json' } }).then((r) => (r.status === 204 ? {} : (r.json() as Promise<Record<string, unknown>>)));
    // History starts with a first version of everything; the edits below come after it.
    for (let i = 0; i < 100 && !(await api('history'))['lastCommit']; i++) await new Promise((r) => setTimeout(r, 100));
    const compost = 'Atlas/Garden Journal/Compost notes.md';
    const url = `notes/${compost.split('/').map(encodeURIComponent).join('/')}`;
    for (const [from, to] of [
      ['every two weeks', 'every week in summer'],
      ['add grass clippings', 'add grass clippings or fresh weeds'],
    ]) {
      const note = await api(url);
      await api(url, { method: 'PUT', body: JSON.stringify({ content: String(note['content']).replace(from!, to!), baseHash: note['hash'] }) });
      await api('history/save', { method: 'POST', body: '{}' });
    }
    page = await openNote(demo.base, compost, 'Preview');
    await page.getByRole('button', { name: 'History', exact: true }).click();
    await page.getByTestId('versions').locator('li').nth(2).waitFor();
    await page.getByTestId('versions').locator('li').nth(1).locator('button').click();
    await page.getByTestId('diff').locator('.del').first().waitFor();
    await shot(page, 'history');

    await page.getByRole('button', { name: 'Restore this version' }).click();
    await page.locator('dialog .message').waitFor();
    await shot(page, 'history-restore');
    await page.keyboard.press('Escape');

    // A deleted note, ready to bring back.
    await api(`notes/${['Atlas', 'Recipes', 'Basil pesto.md'].map(encodeURIComponent).join('/')}`, { method: 'DELETE' });
    await api('history/save', { method: 'POST', body: '{}' });
    page = await openNote(demo.base, 'Atlas/Recipes/Tomato soup.md', 'Preview');
    await page.getByRole('button', { name: 'History', exact: true }).click();
    await page.getByRole('tab', { name: 'Deleted notes' }).click();
    await page.getByTestId('deleted').locator('li').first().waitFor();
    await shot(page, 'history-deleted');

    // An older install's history in the notebook (its .git folder): offered, then brought in.
    olderHistory(demo.notes, 'Atlas/Garden Journal/Seedlings.md');
    page = await openNote(demo.base, 'Atlas/Garden Journal/Seedlings.md', 'Preview');
    await page.getByRole('button', { name: 'History', exact: true }).click();
    await page.getByTestId('history-older').waitFor();
    await shot(page, 'history-older');
    await page.getByTestId('history-older-import').click();
    // The older versions come after the app's own: the newer of the two, against the first.
    const older = page.getByTestId('versions').locator('li').filter({ hasText: '2025' });
    await older.nth(1).waitFor();
    await older.first().locator('button').click();
    await page.getByTestId('diff').locator('.add').first().waitFor();
    await shot(page, 'history-older-versions');

    // Turning history off on this computer: it says the history is kept.
    await page.getByRole('tab', { name: 'This note' }).click();
    await page.getByTestId('history-toggle').click();
    await page.getByRole('button', { name: 'Turn off', exact: true }).click();
    await page.getByTestId('history-shared').waitFor();
    await page.getByTestId('versions').waitFor();
    await page.locator('app-history-panel').evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await shot(page, 'history-switch');

    // With history off here, versions come from the history shared in the notebook, once the
    // copy written as it stopped has been read (in the background).
    for (let i = 0; i < 100; i++) {
      const listed = (await api(url.replace(/^notes\//, 'history/notes/'))) as { versions?: unknown[] };
      if ((listed.versions?.length ?? 0) >= 3) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    page = await openNote(demo.base, compost, 'Preview');
    await page.getByRole('button', { name: 'History', exact: true }).click();
    await page.getByTestId('history-shared').waitFor();
    await page.getByTestId('versions').locator('li').nth(2).waitFor();
    await page.getByTestId('versions').locator('li').nth(1).locator('button').click();
    await page.getByTestId('diff').locator('.del').first().waitFor();
    await shot(page, 'history-shared');

    // Notebooks: adding one, with the folder on the server shown before it is added. The folder in
    // the picture is an invented one (the check's answer is replaced), never the demo's real path.
    await api('notebooks', { method: 'POST', body: JSON.stringify({ name: 'Garden Journal' }) });
    page = await openNote(demo.base, 'Welcome.md', 'Preview');
    await page.route('**/api/notebooks/check', (route) =>
      route.fulfill({ json: { id: 'acme-co', name: 'Acme Co', root: 'C:\\Users\\you\\Documents\\Acme Co', create: false, empty: true } }),
    );
    await page.locator('app-notebook-switcher button.current').click();
    await page.getByRole('menuitem', { name: 'New notebook…' }).click();
    await page.locator('dialog.add input[name=name]').fill('Acme Co');
    await page.locator('dialog.add input[name=folder]').fill('C:\\Users\\you\\Documents\\Acme Co');
    await shot(page, 'notebook-new');
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByTestId('notebook-path').waitFor();
    await shot(page, 'notebook-confirm');

    // The menu, in a second notebook with a note of its own.
    await api('notebooks', { method: 'POST', body: JSON.stringify({ name: 'Acme Co' }) });
    await api('notebooks/acme-co/notes', { method: 'POST', body: JSON.stringify({ path: 'Kickoff with Robin Vale.md', content: '# Kickoff with Robin Vale\n\n- Launch plan due in May\n- Kit Harlow drafts the brief\n' }) });
    page = await fresh();
    await page.goto(`${demo.base}/?notebook=acme-co&note=${encodeURIComponent('Kickoff with Robin Vale.md')}`);
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await page.getByTestId('preview').waitFor();
    await page.locator('app-notebook-switcher button.current').click();
    await page.getByRole('menuitemradio', { name: 'Garden Journal' }).waitFor();
    // Each notebook's size, measured in the background, is in the menu.
    await page.getByTestId('notebook-size').nth(2).waitFor();
    await shot(page, 'notebooks');

    // The notebook's settings, from the same menu.
    await page.getByTestId('notebook-settings-open').click();
    await page.getByTestId('settings-daily').waitFor();
    await page.getByTestId('settings-exclude').fill('Private/**');
    await shot(page, 'notebook-settings');
    await page.keyboard.press('Escape');

    // The recommended folders, added to a notebook that has notes already: what will be made, first.
    await page.locator('app-notebook-switcher button.current').click();
    await page.getByTestId('notebook-layout-open').click();
    await page.getByTestId('layout-dialog').getByText('Add the recommended folders?').waitFor();
    await shot(page, 'layout-add');
    await page.keyboard.press('Escape');

    // A new, empty notebook is offered the layout once, when it is first opened.
    await api('notebooks', { method: 'POST', body: JSON.stringify({ name: 'Allotment' }) });
    page = await fresh();
    await page.goto(`${demo.base}/?notebook=allotment`);
    await page.getByTestId('layout-use').waitFor();
    await shot(page, 'layout-first-run');
    await page.getByTestId('layout-confirm').click();
    await page.locator('[data-testid=tree-folder][data-path="AIOS"]').waitFor();
    await page.locator('[data-testid=tree-folder][data-path="AIOS"] .label').click({ position: { x: 10, y: 8 } });
    await page.locator('[data-testid=tree-folder][data-path="AIOS/templates"] .label').click({ position: { x: 10, y: 8 } });
    await page.locator('[data-testid=tree-note][data-path="AIOS/templates/Effort.md"]').waitFor();
    await shot(page, 'layout-tree');

    // The demo notebook's AI access: the recommended rules, at the end of its settings.
    page = await openNote(demo.base, 'Welcome.md', 'Preview');
    await page.locator('app-notebook-switcher button.current').click();
    await page.getByTestId('notebook-settings-open').click();
    await page.getByTestId('settings-ai-read').waitFor();
    await page.getByTestId('notebook-settings').evaluate((box) => box.scrollTo(0, box.scrollHeight));
    await shot(page, 'notebook-ai-access');
  } finally {
    await demo.stop();
  }
}

// Peer sync: a laptop that synced a minute ago, and a note it changed in the same lines as the
// server (both invented), with its conflict copy compared side by side.
if (!wanted || wanted.has('sync-conflicts') || wanted.has('sync-devices') || wanted.has('sync-file-away') || wanted.has('notebook-copy')) {
  const demo = await startDemo();
  try {
    const note = 'Atlas/Garden Journal/Spring planting.md';
    const copy = 'Atlas/Garden Journal/Spring planting (conflict 2026-03-14 0930 Robin laptop).md';
    const text = ((await (await fetch(`${demo.base}/api/notes/${note.split('/').map(encodeURIComponent).join('/')}`)).json()) as { content: string }).content;
    const theirs = text
      .replace('| South | Tomatoes | Plant out after the last frost |', '| South | Tomatoes, basil | Plant out after the last frost, basil between |')
      .replace('Kit is bringing.', 'Kit is bringing, and one for beans.');
    const made = await fetch(`${demo.base}/api/notes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: copy, content: theirs }) });
    if (!made.ok) throw new Error(`could not make the conflict copy (${made.status})`);
    for (const device of ['Robin laptop', 'Kit desktop']) {
      await fetch(`${demo.base}/api/sync/state`, { headers: { 'X-Sync-Device': device, 'X-Sync-Protocol': '2' } });
    }
    // A drawing only the laptop keeps (the server only lists that kind): dimmed in the tree.
    await fetch(`${demo.base}/api/sync/listing`, {
      method: 'PUT',
      headers: { 'X-Sync-Device': 'Robin laptop', 'X-Sync-Protocol': '2', 'Content-Type': 'application/octet-stream' },
      body: JSON.stringify({ root: 'C:\\Users\\you\\Notes', files: [{ path: 'Atlas/Garden Journal/Shed plan.dwg', size: 2_400_000, mtimeMs: 1, hash: 'a'.repeat(64) }] }),
    });
    let page = await openNote(demo.base, note, 'Preview');
    await page.getByTestId('conflicts-toggle').click();
    await page.getByTestId('conflict-item').first().click();
    await page.getByTestId('conflict-compare').waitFor();
    await shot(page, 'sync-conflicts');

    page = await openNote(demo.base, note, 'Preview');
    await page.getByTestId('sync-dot').waitFor();
    await page.locator('app-notebook-switcher .current').click();
    await page.getByTestId('notebook-sync').waitFor();
    await shot(page, 'sync-devices');

    // The laptop's drawing, opened from the tree: where it is, and its path there.
    page = await openNote(demo.base, note, 'Preview');
    await page.locator('[data-testid=tree-file][data-path="Atlas/Garden Journal/Shed plan.dwg"]').click();
    await page.getByTestId('file-away').waitFor();
    await shot(page, 'sync-file-away');

    // A copy of a notebook on another server: the address is shown, and confirmed, before anything connects.
    await page.keyboard.press('Escape');
    await page.locator('app-notebook-switcher .current').click();
    await page.getByRole('menuitem', { name: 'New notebook…' }).click();
    await page.locator('dialog input[name=name]').fill('Garden Journal on the server');
    await page.getByText('Copy of a notebook on another server').click();
    await page.locator('dialog input[name=remoteUrl]').fill('http://100.64.0.10:8870');
    await page.locator('dialog input[name=remoteId]').fill('garden-journal');
    // The folder the server would make, shown as on an invented computer: never this one's real path.
    await page.route('**/api/notebooks/check', (route) =>
      route.fulfill({
        json: {
          id: 'garden-journal-on-the-server',
          name: 'Garden Journal on the server',
          root: 'C:\\Users\\you\\AppData\\Local\\Markdown Notebook\\notebooks\\Garden Journal on the server',
          create: true,
          remote: { url: 'http://100.64.0.10:8870', notebook: 'garden-journal' },
        },
      }),
    );
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByTestId('remote-confirm').waitFor();
    await shot(page, 'notebook-copy');
  } finally {
    await demo.stop();
  }
}

if (wanted) {
  await browser.close();
  process.exit(0);
}

// Google Drive, with an invented OAuth client. Google's own pages are never opened: the panel is
// shown as the app draws it, and the connected state from an invented account.
const driveDemo = await startDemo({ drive: true });
try {
  const page = await fresh();
  await page.context().route(/^https:\/\/accounts\.google\.com\//, (route) => route.abort());
  await page.goto(`${driveDemo.base}/?note=${encodeURIComponent('Welcome.md')}`);
  await page.getByTestId('drive-toggle').click();
  const panel = page.getByTestId('drive-panel');
  await panel.getByRole('button', { name: 'Connect…' }).click();
  const paste = panel.getByLabel(/paste it here/);
  await paste.fill('http://127.0.0.1:53682/?state=Xq3v9TfJk2Lm&code=4/0AbCdEfGh-invented-code&scope=https://www.googleapis.com/auth/drive.file');
  await paste.press('Home');
  await shot(page, 'drive-paste');
  await panel.getByRole('button', { name: 'Cancel' }).click();

  // Connected, with a note that changed on both sides. The account and the sync are invented;
  // the conflict copy is a real note in the demo, so its link opens it.
  // As in the original, Drive's version kept the name and this computer's is the copy.
  const copy = 'Atlas/Recipes/Tomato soup (conflict 2026-03-14 09-30).md';
  const made = await fetch(`${driveDemo.base}/api/notes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: copy, content: '# Tomato soup\n\nServes 2. Roast the tomatoes first, with garlic.\n' }),
  });
  if (!made.ok) throw new Error(`could not make the conflict copy (${made.status})`);
  let waitingNow: unknown[] = [];
  const connected = await fresh();
  await connected.clock.setFixedTime(new Date('2026-03-14T09:35:00Z'));
  await connected.route('**/api/drive', (route) =>
    route.fulfill({
      json: {
        state: 'connected',
        detail: null,
        account: 'robin.vale@example.com',
        folderName: 'Markdown Notebook',
        scope: 'file',
        folder: { name: 'Markdown Notebook', location: null, chosen: false },
        sync: {
          state: 'idle',
          lastSync: '2026-03-14T09:30:00Z',
          lastError: null,
          last: { full: false, uploaded: 2, downloaded: 3, deletedLocal: 0, trashedRemote: 0, moved: 1 },
          conflicts: [{ path: 'Atlas/Recipes/Tomato soup.md', copy, at: '2026-03-14T09:30:00Z', kept: 'drive' }],
          skipped: { tooLarge: [], badNames: [], duplicates: [], native: 1, failed: [], clashes: [] },
          waiting: waitingNow,
          removed: [{ id: '2026-03-13T18-02-11-000Z/Garden Journal/Old seed list.md', path: 'Atlas/Garden Journal/Old seed list.md', removedAt: '2026-03-13T18:02:11Z' }],
        },
      },
    }),
  );
  await connected.goto(`${driveDemo.base}/?note=${encodeURIComponent('Atlas/Recipes/Tomato soup.md')}`);
  await connected.getByTestId('drive-toggle').click();
  await connected.getByTestId('drive-conflicts').waitFor();
  await shot(connected, 'drive-panel');

  // Many deletes at once wait for the person (invented: a Drive folder trashed by mistake).
  waitingNow = [{ direction: 'local', count: 24, paths: ['Atlas/Garden Journal/Beans.md', 'Atlas/Garden Journal/Peas.md', 'Atlas/Garden Journal/Seed swap.md'] }];
  await connected.getByTestId('drive-panel').getByRole('button', { name: 'Close', exact: true }).click();
  await connected.getByTestId('drive-toggle').click();
  await connected.getByTestId('drive-waiting').waitFor();
  await shot(connected, 'drive-waiting');

  // Another notebook syncs with its own Drive folder, over the same connection.
  const call = (path: string, body: unknown) =>
    fetch(`${driveDemo.base}/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  await call('notebooks', { name: 'Acme Co' });
  await call('notebooks/acme-co/notes', { path: 'Kickoff with Robin Vale.md', content: '# Kickoff with Robin Vale\n\n- Launch plan due in May\n- Kit Harlow drafts the brief\n' });
  const acme = await fresh();
  await acme.clock.setFixedTime(new Date('2026-03-14T09:35:00Z'));
  await acme.route('**/api/notebooks/acme-co/drive', (route) =>
    route.fulfill({
      json: {
        state: 'connected',
        detail: null,
        account: 'robin.vale@example.com',
        folderName: 'Markdown Notebook - Acme Co',
        scope: 'file',
        folder: { name: 'Markdown Notebook - Acme Co', location: null, chosen: false },
        sync: {
          state: 'idle',
          lastSync: '2026-03-14T09:34:00Z',
          lastError: null,
          last: { full: true, uploaded: 1, downloaded: 0, deletedLocal: 0, trashedRemote: 0, moved: 0 },
          conflicts: [],
          skipped: { tooLarge: [], badNames: [], duplicates: [], native: 0, failed: [], clashes: [] },
          waiting: [],
          removed: [],
        },
      },
    }),
  );
  await acme.goto(`${driveDemo.base}/?notebook=acme-co&note=${encodeURIComponent('Kickoff with Robin Vale.md')}`);
  await acme.getByTestId('drive-toggle').click();
  await acme.getByTestId('drive-last-sync').waitFor();
  await shot(acme, 'drive-notebooks');

  // Full access (opt-in): choosing a folder already in the Drive. The folders are invented.
  let chosen = false;
  const full = await fresh();
  await full.clock.setFixedTime(new Date('2026-03-14T09:35:00Z'));
  await full.route('**/api/drive', (route) =>
    route.fulfill({
      json: {
        state: 'connected',
        detail: null,
        account: 'robin.vale@example.com',
        scope: 'full',
        folderName: chosen ? 'Garden notes' : 'Markdown Notebook',
        folder: chosen ? { name: 'Garden notes', location: 'My Laptop / Documents', chosen: true } : { name: 'Markdown Notebook', location: null, chosen: false },
        sync: {
          state: 'idle',
          lastSync: '2026-03-14T09:34:00Z',
          lastError: null,
          last: { full: true, uploaded: 0, downloaded: 0, deletedLocal: 0, trashedRemote: 0, moved: 0 },
          conflicts: [],
          skipped: { tooLarge: [], badNames: [], duplicates: [], native: 0, failed: [], clashes: [] },
          waiting: [],
          removed: [],
        },
      },
    }),
  );
  await full.route('**/api/drive/folders*', (route) =>
    route.fulfill({
      json: {
        folders: new URL(route.request().url()).searchParams.get('q')
          ? [
              { id: 'demo-garden-laptop', name: 'Garden notes', where: 'My Laptop / Documents' },
              { id: 'demo-garden-projects', name: 'Garden notes', where: 'My Drive / Projects' },
              { id: 'demo-garden-shared', name: 'Garden notes from Kit Harlow', where: 'Shared with me' },
            ]
          : [
              { id: 'demo-projects', name: 'Projects', where: 'My Drive' },
              { id: 'demo-recipes', name: 'Recipes', where: 'My Drive' },
              { id: 'demo-acme', name: 'Acme Co', where: 'Shared with me' },
            ],
      },
    }),
  );
  await full.goto(`${driveDemo.base}/?note=${encodeURIComponent('Welcome.md')}`);
  await full.getByTestId('drive-toggle').click();
  const fullPanel = full.getByTestId('drive-panel');
  await fullPanel.getByTestId('drive-change-folder').click();
  await fullPanel.getByTestId('drive-folder-search').fill('garden');
  await fullPanel.getByRole('button', { name: 'Search', exact: true }).click();
  await fullPanel.getByText('My Laptop / Documents').waitFor();
  await shot(full, 'drive-folder-picker');
  chosen = true;
  await fullPanel.getByRole('button', { name: 'Close', exact: true }).click();
  await full.getByTestId('drive-toggle').click();
  await fullPanel.getByText('You chose this folder.').waitFor();
  await shot(full, 'drive-full-access');

  // Google refusing the saved sign-in (invented), and files someone shared to view only.
  let refused = true;
  const again = await fresh();
  await again.clock.setFixedTime(new Date('2026-03-21T09:35:00Z'));
  await again.route('**/api/drive', (route) =>
    route.fulfill({
      json: {
        state: refused ? 'error' : 'connected',
        refused,
        detail: refused ? 'Google refused the sign-in: it has expired or was withdrawn. Choose Sign in again in the Google Drive panel.' : null,
        account: 'robin.vale@example.com',
        folderName: 'Garden notes',
        scope: 'full',
        folder: { name: 'Garden notes', location: 'Shared with me', chosen: true },
        sync: {
          state: refused ? 'error' : 'idle',
          lastSync: refused ? '2026-03-14T09:30:00Z' : '2026-03-21T09:34:00Z',
          lastError: refused ? 'Google refused the sign-in: it has expired or was withdrawn.' : null,
          last: { full: false, uploaded: 0, downloaded: 2, deletedLocal: 0, trashedRemote: 0, moved: 0 },
          conflicts: [],
          skipped: { tooLarge: [], badNames: [], duplicates: [], native: 0, failed: [], clashes: [], readOnly: refused ? [] : ['Seed swap rules.md', 'Allotment map.md'] },
          waiting: [],
          removed: [],
        },
      },
    }),
  );
  await again.goto(`${driveDemo.base}/?note=${encodeURIComponent('Welcome.md')}`);
  await again.getByTestId('drive-toggle').click();
  const againPanel = again.getByTestId('drive-panel');
  await againPanel.getByTestId('drive-reauth').waitFor();
  await shot(again, 'drive-reauth');
  refused = false;
  await againPanel.getByRole('button', { name: 'Close', exact: true }).click();
  await again.getByTestId('drive-toggle').click();
  await againPanel.getByTestId('drive-readonly').waitFor();
  await shot(again, 'drive-read-only');
} finally {
  await browser.close();
  await driveDemo.stop();
}
