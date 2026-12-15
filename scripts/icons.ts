// Draws the PNG icons that installing the app as a web app needs (npm run icons) from the SVGs in
// client/public/icons, which redraw the app's icon (installer/markdown-notebook.ico). Needs Edge
// or Chrome (SCREENSHOT_BROWSER=chrome), as the screenshots do; no browser is downloaded. The
// PNGs are committed, so a build does not need a browser.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const dir = resolve(fileURLToPath(import.meta.url), '../../client/public/icons');

/** Each picture: the SVG it is drawn from, and its size in pixels. */
const ICONS: { file: string; svg: string; size: number }[] = [
  { file: 'icon-192.png', svg: 'icon.svg', size: 192 },
  { file: 'icon-512.png', svg: 'icon.svg', size: 512 },
  // Android crops a maskable icon to its own shape, so it is drawn edge to edge.
  { file: 'icon-maskable-192.png', svg: 'icon-maskable.svg', size: 192 },
  { file: 'icon-maskable-512.png', svg: 'icon-maskable.svg', size: 512 },
  // iOS rounds the corners itself and shows transparency as black.
  { file: 'apple-touch-icon.png', svg: 'icon-maskable.svg', size: 180 },
];

const browser = await chromium.launch({ channel: process.env.SCREENSHOT_BROWSER ?? 'msedge' });
try {
  for (const { file, svg, size } of ICONS) {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    const data = Buffer.from(readFileSync(join(dir, svg))).toString('base64');
    await page.setContent(`<style>html,body{margin:0;background:transparent}img{display:block;width:${size}px;height:${size}px}</style><img src="data:image/svg+xml;base64,${data}">`);
    await page.locator('img').evaluate((img: HTMLImageElement) => img.decode());
    await page.screenshot({ path: join(dir, file), omitBackground: true });
    await page.close();
    console.log(`client/public/icons/${file}`);
  }
} finally {
  await browser.close();
}
