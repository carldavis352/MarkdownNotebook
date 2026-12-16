import { describe, expect, it } from 'vitest';
import type { NotebookFile } from '../api/notebook-api';
import { fileHits } from './file-hits';

const files: NotebookFile[] = [
  { path: 'attachments/Seed list.pdf', size: 1, kind: 'pdf' },
  { path: 'attachments/seedlings.png', size: 1, kind: 'image' },
  { path: 'Garden Journal/beds.csv', size: 1, kind: 'text' },
];

describe('files in search results', () => {
  it('finds files whose path has every word, in any case', () => {
    expect(fileHits(files, 'seed').map((f) => f.path)).toEqual(['attachments/Seed list.pdf', 'attachments/seedlings.png']);
    expect(fileHits(files, 'SEED list').map((f) => f.path)).toEqual(['attachments/Seed list.pdf']);
    expect(fileHits(files, 'garden csv').map((f) => f.path)).toEqual(['Garden Journal/beds.csv']);
    expect(fileHits(files, 'seed', 1)).toHaveLength(1);
  });

  it('finds no files for an empty search or a tag', () => {
    expect(fileHits(files, '  ')).toEqual([]);
    expect(fileHits(files, 'tag:garden')).toEqual([]);
    expect(fileHits(files, 'seed #garden')).toEqual([]);
    expect(fileHits(files, 'is:starred seed')).toEqual([]);
  });
});
