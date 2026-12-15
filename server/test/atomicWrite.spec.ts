import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { writeFileAtomic } from '../src/notes/atomicWrite.js';

describe('writeFileAtomic', () => {
  it('replaces a file whole and leaves no temporary file behind', () => {
    const dir = mkdtempSync(join(tmpdir(), 'notebook-atomic-'));
    const file = join(dir, 'Tomato soup.md');
    writeFileSync(file, 'old');
    writeFileAtomic(file, '# Tomato soup\r\n\r\nServes 4 — about 40 minutes.\r\n');
    expect(readFileSync(file, 'utf8')).toBe('# Tomato soup\r\n\r\nServes 4 — about 40 minutes.\r\n');
    expect(readdirSync(dir)).toEqual(['Tomato soup.md']);
  });

  it('cleans up when the write fails', () => {
    const dir = mkdtempSync(join(tmpdir(), 'notebook-atomic-'));
    expect(() => writeFileAtomic(join(dir, 'missing-folder', 'x.md'), 'text')).toThrow();
    expect(readdirSync(dir)).toEqual([]);
  });
});
