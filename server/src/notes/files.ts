import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { MIGRATION_META_FILE } from './migration-meta.js';
import { nameProblem } from './paths.js';

/**
 * Files in the notebook that are not notes: pictures, recordings, PDFs, and any other file. Notes
 * show them (an image link, `![[photo.png]]`) or link to them, and the app serves them back read-only.
 *
 * What a file is comes from its extension. Any kind of file can be uploaded, but one named as one of
 * the types below must start with the bytes of that type, so a web page renamed `photo.png` is
 * refused. Only these types are shown in the page (text, as plain text only); anything else is
 * offered as a download.
 */

export type FileKind = 'image' | 'audio' | 'video' | 'pdf' | 'text' | 'other';

interface FileType {
  kind: Exclude<FileKind, 'other' | 'text'>;
  mime: string;
}

/** The types shown in the page, by lower-case extension. */
export const FILE_TYPES: Readonly<Record<string, FileType>> = {
  png: { kind: 'image', mime: 'image/png' },
  jpg: { kind: 'image', mime: 'image/jpeg' },
  jpeg: { kind: 'image', mime: 'image/jpeg' },
  gif: { kind: 'image', mime: 'image/gif' },
  webp: { kind: 'image', mime: 'image/webp' },
  avif: { kind: 'image', mime: 'image/avif' },
  svg: { kind: 'image', mime: 'image/svg+xml' },
  mp3: { kind: 'audio', mime: 'audio/mpeg' },
  m4a: { kind: 'audio', mime: 'audio/mp4' },
  ogg: { kind: 'audio', mime: 'audio/ogg' },
  wav: { kind: 'audio', mime: 'audio/wav' },
  mp4: { kind: 'video', mime: 'video/mp4' },
  webm: { kind: 'video', mime: 'video/webm' },
  pdf: { kind: 'pdf', mime: 'application/pdf' },
};

/** The lower-case extension of a name, without the dot; `''` when it has none. */
export function extensionOf(name: string): string {
  const slash = name.lastIndexOf('/');
  const dot = name.lastIndexOf('.');
  return dot > slash + 1 ? name.slice(dot + 1).toLowerCase() : '';
}

export function fileType(name: string): FileType | null {
  return Object.hasOwn(FILE_TYPES, extensionOf(name)) ? FILE_TYPES[extensionOf(name)]! : null;
}

/**
 * Text a person reads: code, data, settings, logs. Known by its name, not by sniffing its bytes. A
 * name without an extension (LICENSE, Makefile) is text far more often than not. The app shows
 * these as plain text; they are never attachments.
 */
export const TEXT_EXTENSIONS: ReadonlySet<string> = new Set([
  'txt', 'text', 'markdown', 'canvas', 'base',
  'json', 'jsonc', 'jsonl', 'ndjson', 'csv', 'tsv',
  'yml', 'yaml', 'toml', 'ini', 'cfg', 'conf', 'properties',
  'xml', 'html', 'htm', 'css', 'scss', 'less',
  'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'vue', 'py', 'ipynb', 'r', 'rb', 'go', 'rs', 'java', 'kt',
  'c', 'h', 'cpp', 'hpp', 'cs', 'swift', 'php', 'lua', 'pl',
  'ps1', 'psm1', 'psd1', 'bat', 'cmd', 'sh', 'bash', 'zsh', 'sql', 'graphql', 'proto',
  'tex', 'bib', 'rst', 'adoc', 'org', 'ics', 'vcf', 'srt', 'vtt', 'diff', 'patch', 'log',
]);

export function kindOf(name: string): FileKind {
  const type = fileType(name);
  if (type) return type.kind;
  const ext = extensionOf(name);
  return !ext || TEXT_EXTENSIONS.has(ext) ? 'text' : 'other';
}

/** How many bytes from the start of a file {@link sniffed} needs. */
export const SNIFF_BYTES = 4096;

const ascii = (head: Buffer, at: number, text: string): boolean => head.toString('latin1', at, at + text.length) === text;

/** Image brands in an ISO media file's `ftyp` box (AVIF, HEIF): pictures, not sound or film. */
const PICTURE_BRANDS = new Set(['avif', 'avis', 'heic', 'heix', 'mif1', 'msf1']);

/** The brands an ISO media file (MP4, M4A, AVIF) says it is, or null when it is not one. */
function isoBrands(head: Buffer): string[] | null {
  if (head.length < 16 || !ascii(head, 4, 'ftyp')) return null;
  const size = Math.min(head.readUInt32BE(0), head.length);
  const brands = [head.toString('latin1', 8, 12)];
  for (let at = 16; at + 4 <= size; at += 4) brands.push(head.toString('latin1', at, at + 4));
  return brands;
}

/** Whether a file's first bytes are what its extension says it is. */
export function sniffed(ext: string, head: Buffer): boolean {
  switch (ext) {
    case 'png':
      return head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case 'jpg':
    case 'jpeg':
      return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    case 'gif':
      return ascii(head, 0, 'GIF87a') || ascii(head, 0, 'GIF89a');
    case 'webp':
      return ascii(head, 0, 'RIFF') && ascii(head, 8, 'WEBP');
    case 'wav':
      return ascii(head, 0, 'RIFF') && ascii(head, 8, 'WAVE');
    case 'avif':
      return isoBrands(head)?.some((b) => b === 'avif' || b === 'avis') ?? false;
    case 'mp4':
    case 'm4a': {
      const brands = isoBrands(head);
      return brands !== null && !PICTURE_BRANDS.has(brands[0]!);
    }
    case 'mp3':
      return ascii(head, 0, 'ID3') || (head[0] === 0xff && ((head[1] ?? 0) & 0xe0) === 0xe0);
    case 'ogg':
      return ascii(head, 0, 'OggS');
    case 'webm':
      return head.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
    case 'pdf':
      // At the very start: readers allow junk before the header, which is how a page of HTML can
      // also pass for a PDF. Such a file is not taken as one.
      return ascii(head, 0, '%PDF-');
    case 'svg': {
      if (head.includes(0)) return false;
      const text = head.toString('utf8').replace(/^﻿/, '').trimStart();
      return text.startsWith('<') && text.toLowerCase().includes('<svg');
    }
    default:
      return false;
  }
}

/**
 * Programs, scripts, installers and shortcuts: files that do something when opened. Any of them may
 * be attached, but they are only ever served as a download of plain bytes (never as text to read in
 * a tab, which a browser might be talked into running), so opening one is always the person's own
 * choice, made outside the app.
 */
export const RUNNABLE_EXTENSIONS: ReadonlySet<string> = new Set([
  // Windows programs, libraries, installers and system files
  'exe', 'dll', 'com', 'scr', 'pif', 'cpl', 'msi', 'msp', 'mst', 'msc', 'sys', 'drv', 'ocx', 'appx', 'msix', 'appxbundle', 'msixbundle',
  // Windows scripts and their hosts
  'bat', 'cmd', 'ps1', 'psm1', 'psd1', 'ps1xml', 'psc1', 'vbs', 'vbe', 'js', 'jse', 'mjs', 'cjs', 'wsf', 'wsh', 'wsc', 'sct', 'hta', 'reg', 'inf', 'scf',
  // Shortcuts and links that point somewhere else
  'lnk', 'url', 'website', 'appref-ms', 'application', 'gadget', 'library-ms', 'searchconnector-ms', 'settingcontent-ms', 'desktop', 'webloc', 'inetloc',
  // Java, macOS and Linux programs, scripts and packages
  'jar', 'jnlp', 'class', 'sh', 'bash', 'zsh', 'csh', 'ksh', 'fish', 'command', 'tool', 'app', 'pkg', 'dmg', 'deb', 'rpm', 'apk', 'run', 'bin', 'elf', 'appimage',
  // Other script languages a computer may run on a double click
  'py', 'pyw', 'pyc', 'rb', 'pl', 'php', 'lua', 'tcl', 'applescript', 'scpt', 'workflow',
]);

/** Whether a file is a program, script, installer or shortcut (see {@link RUNNABLE_EXTENSIONS}). */
export const isRunnable = (name: string): boolean => RUNNABLE_EXTENSIONS.has(extensionOf(name));

/** The first `n` bytes of a file (fewer when it is shorter; none when it can't be read). */
export function firstBytes(full: string, n: number): Buffer {
  let fd: number | null = null;
  try {
    fd = openSync(full, 'r');
    const buf = Buffer.alloc(n);
    return buf.subarray(0, readSync(fd, buf, 0, n, 0));
  } catch {
    return Buffer.alloc(0);
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** Response headers for serving a file: its type, and whether it may show in the page. */
export interface Serving {
  contentType: string;
  /** False: sent as a download (`Content-Disposition: attachment`). */
  inline: boolean;
  /** A Content-Security-Policy of its own, in place of the app's. */
  policy: string;
}

/**
 * A PDF's own policy. `sandbox` puts the document in an origin of its own, so nothing in it acts as
 * this app; Chrome and Edge still show it (only a `sandbox` attribute on the frame stops their
 * viewers). `default-src 'none'` with no `script-src` lets no page script run; `object-src 'self'`
 * lets the viewer load this one file and nothing from elsewhere; `frame-ancestors 'self'` lets only
 * this app's pages frame it (the file view shows a PDF in the page), never another site's.
 *
 * What no header changes (checked in Chrome and Edge): the browser's viewer runs inside the
 * browser, not the page, so Chrome's still runs a PDF's own JavaScript (`app.alert` shows a box)
 * and still follows a link in the PDF in the whole tab, to another site too. Edge showed no PDF
 * that holds script at all. The file view asks before the app's tab is taken away (file-view.ts).
 */
export const PDF_POLICY = "default-src 'none'; object-src 'self'; frame-ancestors 'self'; sandbox";

/**
 * Pictures, sound and film show in the page; a PDF in the browser's own viewer, but only when its
 * first bytes (`head`) say it is one: anything else named `.pdf` downloads. An SVG is a document
 * that could hold script, so it gets a policy that runs none and loads nothing, and opened on its
 * own it is sandboxed away from the app. Anything else downloads, sandboxed too, and a program,
 * script or shortcut always downloads as plain bytes, even when it is text.
 */
export function serving(name: string, download = false, head?: Buffer): Serving {
  const type = fileType(name);
  const sandboxed = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
  if (isRunnable(name)) return { contentType: 'application/octet-stream', inline: false, policy: sandboxed };
  // Text is only ever text: a page of HTML in the notebook shows as its source, and runs nothing.
  if (!type && kindOf(name) === 'text') return { contentType: 'text/plain; charset=utf-8', inline: !download, policy: sandboxed };
  if (!type) return { contentType: 'application/octet-stream', inline: false, policy: sandboxed };
  if (type.mime === 'image/svg+xml') return { contentType: type.mime, inline: !download, policy: sandboxed };
  if (type.kind === 'pdf') {
    if (!head || !sniffed('pdf', head)) return { contentType: 'application/octet-stream', inline: false, policy: sandboxed };
    return { contentType: type.mime, inline: !download, policy: PDF_POLICY };
  }
  return { contentType: type.mime, inline: !download, policy: "default-src 'none'; sandbox" };
}

/** A file in the notebook that is not a note. */
export interface NotebookFile {
  /** Notebook-relative, with forward slashes. */
  path: string;
  size: number;
  kind: FileKind;
  /** When it last changed and when it was made (ms), for sorting the tree. */
  modifiedMs?: number;
  createdMs?: number;
}

/**
 * Every file in `dir`, which is the notebook's `folder` (`''` for all of it), that is not a note, skipping
 * dot names (tools, temporary files), names the app can't use, as the tree does, and an older
 * install's `migration-meta.json`.
 */
export function listFiles(dir: string, folder: string): NotebookFile[] {
  const out: NotebookFile[] = [];
  const walk = (at: string, path: string): void => {
    let entries;
    try {
      entries = readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || nameProblem(entry.name)) continue;
      const child = path ? `${path}/${entry.name}` : entry.name;
      // An older install's titles (see migration-meta.ts): its data, not a file of the notes, as it never showed it.
      if (child === MIGRATION_META_FILE) continue;
      // Links are not followed, as in the tree.
      if (entry.isDirectory()) walk(join(at, entry.name), child);
      else if (entry.isFile() && !/\.md$/i.test(entry.name)) {
        const stat = statSync(join(at, entry.name), { throwIfNoEntry: false });
        if (!stat) continue;
        const modifiedMs = Math.round(stat.mtimeMs);
        // Some disks don't record when a file was made; then the older time is the honest one.
        const createdMs = Math.round(Math.min(stat.birthtimeMs || stat.mtimeMs, stat.mtimeMs));
        let kind = kindOf(entry.name);
        // A PDF only when it starts as one: anything else named .pdf is offered as a download.
        if (kind === 'pdf' && !sniffed('pdf', firstBytes(join(at, entry.name), 8))) kind = 'other';
        out.push({ path: child, size: stat.size, kind, modifiedMs, createdMs });
      }
    }
  };
  walk(dir, folder);
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
