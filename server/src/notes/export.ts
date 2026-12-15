import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { readTree } from './folders.js';
import { bodyOf, propertyText, readProperties, tagsOf } from './frontmatter.js';
import { checkPath, NotebookError } from './paths.js';
import { isPrivate } from './private.js';

/**
 * Notes as one document for an AI tool (a local model in LM Studio, say): every note that matches,
 * oldest first, each under its title, with its date and tags. Text only, built on this computer;
 * nothing here sends it anywhere (the export command does, and only when asked: export-cli.ts).
 *
 * Never in it: notes in the private folder (see private.ts), tool folders and files (names that
 * start with a dot), the attachments folder, and notes too big to be notes (over 5 MB). An export
 * stops at MAX_EXPORT_BYTES and says so, so a huge notebook can't fill the memory or the disk of
 * whatever reads it; narrow it with the filter instead.
 */

export interface ExportFilter {
  /** Only notes dated on or after this day (YYYY-MM-DD). Notes without a date are left out then. */
  from?: string;
  /** Only notes dated on or before this day. */
  to?: string;
  /** Only notes with this tag (any letter case, without `#`). */
  tag?: string;
  /** Only notes in this folder (and the folders in it). */
  folder?: string;
}

export type ExportFormat = 'md' | 'json';

export interface ExportNote {
  path: string;
  title: string;
  /** YYYY-MM-DD: its `date` property, else a date its name starts with; null when neither. */
  date: string | null;
  tags: string[];
}

/** A note bigger than this is not a note (a log, a data dump) and is left out. */
export const MAX_EXPORT_NOTE_BYTES = 5 * 1024 * 1024;
/** An export stops after this many bytes of text. */
export const MAX_EXPORT_BYTES = 200 * 1024 * 1024;
/** And after this many notes. */
export const MAX_EXPORT_NOTES = 100_000;

const DAY = /^\d{4}-\d{2}-\d{2}/;

function day(value: string | null | undefined): string | null {
  if (!value) return null;
  const m = DAY.exec(value.trim());
  return m ? m[0] : null;
}

/** A filter from a request or the command line, checked. Anything wrong is refused, never ignored. */
export function checkFilter(raw: Record<string, unknown>): ExportFilter {
  const filter: ExportFilter = {};
  for (const key of ['from', 'to'] as const) {
    const v = raw[key];
    if (v === undefined || v === '') continue;
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new NotebookError('BAD_REQUEST', `"${key}" must be a day, such as 2026-03-14.`);
    filter[key] = v;
  }
  const tag = raw['tag'];
  if (tag !== undefined && tag !== '') {
    if (typeof tag !== 'string' || tag.length > 200) throw new NotebookError('BAD_REQUEST', '"tag" must be a tag, such as garden.');
    filter.tag = tag.replace(/^#/, '');
  }
  const folder = raw['folder'];
  if (folder !== undefined && folder !== '') {
    if (typeof folder !== 'string') throw new NotebookError('BAD_REQUEST', '"folder" must be a folder in the notebook.');
    checkPath(folder, 'folder');
    if (isPrivate(folder)) throw new NotebookError('BAD_REQUEST', 'Notes in the private folder are never exported.');
    let end = folder.length;
    while (end > 0 && folder[end - 1] === '/') end--;
    filter.folder = folder.slice(0, end);
  }
  return filter;
}

export function checkFormat(raw: unknown): ExportFormat {
  if (raw === undefined || raw === '' || raw === 'md') return 'md';
  if (raw === 'json') return 'json';
  throw new NotebookError('BAD_REQUEST', '"format" must be md or json.');
}

interface Found extends ExportNote {
  full: string;
}

/** The notes an export takes, in its order: dated ones oldest first, then the others by path. */
export function selectNotes(root: string, hidden: string[], filter: ExportFilter): Found[] {
  const files: { path: string; full: string; size: number }[] = [];
  readTree(root, basename(root), hidden, (note, size, full) => files.push({ path: note.path, full, size }));
  const prefix = filter.folder ? `${filter.folder.toLowerCase()}/` : '';
  const tag = filter.tag?.toLowerCase();
  const found: Found[] = [];
  for (const file of files) {
    // The one rule every AI-facing reader keeps: the private folder is never read.
    if (isPrivate(file.path)) continue;
    if (prefix && !file.path.toLowerCase().startsWith(prefix)) continue;
    if (file.size > MAX_EXPORT_NOTE_BYTES) continue;
    let text: string;
    try {
      text = readFileSync(file.full, 'utf8');
    } catch {
      continue; // gone since the folder was read
    }
    const props = readProperties(text);
    const tags = tagsOf(props);
    if (tag && !tags.some((t) => t.toLowerCase() === tag)) continue;
    const name = file.path.slice(file.path.lastIndexOf('/') + 1, -3);
    const date = day(propertyText(props, 'date')) ?? day(name);
    if ((filter.from || filter.to) && !date) continue;
    if (filter.from && date! < filter.from) continue;
    if (filter.to && date! > filter.to) continue;
    const title = propertyText(props, 'title')?.trim() || name;
    found.push({ path: file.path, full: file.full, title, date, tags });
  }
  found.sort((a, b) => {
    if (a.date && b.date && a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (!a.date !== !b.date) return a.date ? -1 : 1;
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });
  return found.slice(0, MAX_EXPORT_NOTES);
}

/** One note's part of the document: its title, date, tags and path, then its text without frontmatter. */
export function renderNote(note: ExportNote, text: string): string {
  const head = [`# ${note.title}`];
  if (note.date && note.date !== note.title) head.push(`*${note.date}*`);
  if (note.tags.length) head.push(`**Tags:** ${note.tags.join(', ')}`);
  head.push(`**Note:** ${note.path}`);
  const body = bodyOf(text).trim();
  return body ? `${head.join('\n')}\n\n${body}` : head.join('\n');
}

/** Where an export is written: each piece in turn, waiting when the reader is behind. */
export interface ExportSink {
  write(text: string): void | Promise<void>;
}

export interface ExportSummary {
  notes: number;
  bytes: number;
  /** It stopped at MAX_EXPORT_BYTES. */
  truncated: boolean;
}

const SEPARATOR = '\n\n---\n\n';

/**
 * Write the export, a note at a time, so a big notebook is never held in memory whole.
 *
 *   md:   the notes, separated by `---`
 *   json: { "markdown": the same text, "noteCount": n, "truncated": bool }
 */
export async function writeExport(
  root: string,
  hidden: string[],
  filter: ExportFilter,
  format: ExportFormat,
  sink: ExportSink,
  { maxBytes = MAX_EXPORT_BYTES } = {},
): Promise<ExportSummary> {
  const notes = selectNotes(root, hidden, filter);
  const out = (text: string) => sink.write(format === 'json' ? JSON.stringify(text).slice(1, -1) : text);
  if (format === 'json') await sink.write('{"markdown":"');
  let count = 0;
  let bytes = 0;
  let truncated = false;
  for (const note of notes) {
    let text: string;
    try {
      text = readFileSync(note.full, 'utf8');
    } catch {
      continue;
    }
    const part = (count ? SEPARATOR : '') + renderNote(note, text);
    const size = Buffer.byteLength(part, 'utf8');
    if (bytes + size > maxBytes) {
      truncated = true;
      break;
    }
    await out(part);
    bytes += size;
    count++;
    // Let the app answer other requests while a big export is written.
    if (count % 50 === 0) await new Promise((resolve) => setImmediate(resolve));
  }
  if (truncated) await out(`${count ? SEPARATOR : ''}*The export stopped here, at ${Math.round(maxBytes / 1024 / 1024)} MB. Narrow it by date, tag or folder.*`);
  else if (count) await out('\n');
  if (format === 'json') await sink.write(`","noteCount":${count},"truncated":${truncated}}`);
  return { notes: count, bytes, truncated };
}
