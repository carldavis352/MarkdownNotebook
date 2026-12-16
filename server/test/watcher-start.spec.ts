import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

// A platform watch that has not started yet: macOS starts its watch a moment after it is asked
// for, on another thread, and a change made in between is never reported by it.
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const watch = () => Object.assign(new EventEmitter(), { close() {}, ref() {}, unref() {} });
  return { ...fs, default: { ...fs, watch }, watch };
});

const { watchFolder } = await import('../src/live/watcher.js');

let root = '';
let close = () => {};

afterEach(() => {
  close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

it('reports a change made while the platform’s watch was still starting', { timeout: 20_000 }, async () => {
  root = join(mkdtempSync(join(tmpdir(), 'notebook-watch-start-')), 'Garden Journal');
  mkdirSync(join(root, 'Plans'), { recursive: true });
  writeFileSync(join(root, 'Welcome.md'), '# Welcome\n');
  writeFileSync(join(root, 'Plans', 'Spring planting.md'), '# Spring\n');
  const bursts: string[][] = [];
  await new Promise<void>((ready) => {
    const watcher = watchFolder(root, { onChange: (p) => bursts.push(p), debounceMs: 50, settleMs: 20, onReady: ready, log: () => {} });
    close = () => watcher.close();
    expect(watcher.mode).toBe('native');
  });
  writeFileSync(join(root, 'Welcome.md'), '# Welcome back\n');
  writeFileSync(join(root, 'Plans', 'Seeds.md'), 'peas');
  rmSync(join(root, 'Plans', 'Spring planting.md'));
  await vi.waitFor(() => expect(bursts.flat().sort()).toEqual(['Plans/Seeds.md', 'Plans/Spring planting.md', 'Welcome.md']), { timeout: 8_000, interval: 50 });
});
