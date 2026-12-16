/**
 * What the hub keeps a copy of, and what it only lists.
 *
 * The hub is where a browser reads the notebook, so it holds what a person can read or look at
 * there: notes, other readable text, and anything a browser can show (pictures, PDFs, audio,
 * video). Everything else (CAD drawings, 3D models, archives, data dumps) stays on the device that
 * has it. The hub only lists it (name, size, which device has it), which is all the app needs to
 * show that it exists.
 *
 * The rule is decided per file from its name and size alone, so every computer reaches the same
 * answer without reading a byte, and the hub sends its policy to each device so they never differ.
 */

export interface StoragePolicy {
  /** Readable text larger than this is listed, not stored. Notes are always stored. */
  textMaxBytes: number;
}

export const DEFAULT_STORAGE_POLICY: StoragePolicy = { textMaxBytes: 1024 * 1024 };

export type FileKind = 'note' | 'text' | 'image' | 'pdf' | 'audio' | 'video' | 'other';

const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif']);
const AUDIO = new Set(['mp3', 'm4a', 'wav', 'ogg', 'oga', 'opus', 'flac', 'aac']);
const VIDEO = new Set(['mp4', 'm4v', 'webm', 'mov', 'ogv']);

/**
 * Text a person reads or edits. Decided by the name, not by looking at the bytes: a data dump and
 * a script are both UTF-8, but only one is something you open.
 */
const TEXT = new Set([
  'md', 'markdown', 'txt', 'text', 'canvas', 'base',
  'json', 'jsonc', 'jsonl', 'ndjson', 'csv', 'tsv',
  'yml', 'yaml', 'toml', 'ini', 'cfg', 'conf', 'properties',
  'xml', 'html', 'htm', 'css', 'scss', 'less',
  'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'vue', 'py', 'ipynb', 'r', 'rb', 'go', 'rs', 'java', 'kt',
  'c', 'h', 'cpp', 'hpp', 'cs', 'swift', 'php', 'lua', 'pl',
  'ps1', 'psm1', 'psd1', 'bat', 'cmd', 'sh', 'bash', 'zsh', 'sql', 'graphql', 'proto',
  'tex', 'bib', 'rst', 'adoc', 'org', 'ics', 'vcf', 'srt', 'vtt', 'diff', 'patch', 'log',
]);

/** A file name's extension, lowercase, without the dot (`''` for none, and for `.gitignore`). */
function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function fileKind(path: string): FileKind {
  const ext = extensionOf(path);
  if (ext === 'md') return 'note';
  // No extension: LICENSE, Makefile, .gitignore. Text far more often than not.
  if (!ext || TEXT.has(ext)) return 'text';
  if (IMAGE.has(ext)) return 'image';
  if (ext === 'pdf') return 'pdf';
  if (AUDIO.has(ext)) return 'audio';
  if (VIDEO.has(ext)) return 'video';
  return 'other';
}

/** Whether the hub keeps this file's bytes, or only lists it. */
export function isStoredOnHub(path: string, size: number, policy: StoragePolicy = DEFAULT_STORAGE_POLICY): boolean {
  switch (fileKind(path)) {
    case 'note':
    case 'image':
    case 'pdf':
    case 'audio':
    case 'video':
      return true;
    case 'text':
      return size <= policy.textMaxBytes;
    default:
      return false;
  }
}
