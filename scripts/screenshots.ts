// Takes the pictures in docs/images (npm run docs:screenshots) from the invented demo notebook.
// Needs a build, and Edge or Chrome (SCREENSHOT_BROWSER=chrome); no browser is downloaded.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { DEMO_NOTEBOOK, startDemo } from './demo.ts';

const out = resolve(fileURLToPath(import.meta.url), '../../docs/images');
mkdirSync(out, { recursive: true });

const demo = await startDemo();
const browser = await chromium.launch({ channel: process.env.SCREENSHOT_BROWSER ?? 'msedge' });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
  const shot = async (name: string) => {
    await page.screenshot({ path: join(out, `${name}.png`) });
    console.log(`docs/images/${name}.png`);
  };

  await page.goto(demo.base);
  await page.getByText(`Notebook: ${DEMO_NOTEBOOK}`).waitFor();
  await shot('app-shell');
} finally {
  await browser.close();
  await demo.stop();
}
