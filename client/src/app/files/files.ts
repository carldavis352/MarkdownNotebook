import { API } from '../api/notebooks';
import { encodePath, type NotebookFile } from '../api/notebook-api';

/**
 * Files in the notebook that are not notes (pictures, recordings, PDFs), and how a note refers to
 * them. No Angular here.
 *
 * A note can name a file two ways, and both are found the way Obsidian finds them:
 *
 * - a Markdown link, `![](../attachments/seed-tray.svg)`: from the note's own folder first, then
 *   from the top of the notebook, then by the file's name alone;
 * - an embed, `![[seed-tray.svg]]` or `![[attachments/seed-tray.svg|300]]`: the path from the top
 *   of the notebook, then from the note's folder, then by name, the shortest path winning.
 *
 * Case is ignored, as Windows and macOS ignore it.
 */

export type FileKind = NotebookFile['kind'];

const KINDS: Record<string, Exclude<FileKind, 'other' | 'text'>> = {
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  avif: 'image',
  svg: 'image',
  mp3: 'audio',
  m4a: 'audio',
  ogg: 'audio',
  wav: 'audio',
  mp4: 'video',
  webm: 'video',
  pdf: 'pdf',
};

export function extensionOf(name: string): string {
  const slash = name.lastIndexOf('/');
  const dot = name.lastIndexOf('.');
  return dot > slash + 1 ? name.slice(dot + 1).toLowerCase() : '';
}

/** Text a person reads (code, data, settings, logs), by name, as the server knows it (notes/files.ts). */
const TEXT = new Set(
  (
    'txt text markdown canvas base json jsonc jsonl ndjson csv tsv yml yaml toml ini cfg conf properties xml html htm css scss less ' +
    'js mjs cjs ts tsx jsx vue py ipynb r rb go rs java kt c h cpp hpp cs swift php lua pl ps1 psm1 psd1 bat cmd sh bash zsh sql ' +
    'graphql proto tex bib rst adoc org ics vcf srt vtt diff patch log'
  ).split(' '),
);

export function kindOf(name: string): FileKind {
  const ext = extensionOf(name);
  if (Object.hasOwn(KINDS, ext)) return KINDS[ext]!;
  return !ext || TEXT.has(ext) ? 'text' : 'other';
}

/** The icon a file has in the tree, search and the finder, as in the original. */
export const KIND_ICON: Record<FileKind, string> = { text: '📄', image: '🖼', pdf: '📕', audio: '🎵', video: '🎬', other: '📦' };

export const isNotePath = (path: string): boolean => /\.md$/i.test(path);

/** The address the server serves a file at. */
export const fileUrl = (path: string, download = false): string => `${API}/files/${encodePath(path)}${download ? '?download=1' : ''}`;

export const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

/** A file's size and when it last changed, as the file view shows them: "12 KB · modified 14/03/2026, 09:30:00". */
export function fileMeta(file: { size: number; modifiedMs?: number }): string {
  return file.modifiedMs ? `${formatSize(file.size)} · modified ${new Date(file.modifiedMs).toLocaleString()}` : formatSize(file.size);
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** `a/./b/../c` as `a/c`, from `base` (a folder path); null when it climbs out of the notebook. */
function normalize(base: string, ref: string): string | null {
  const parts = base ? base.split('/') : [];
  for (const part of ref.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.length ? parts.join('/') : null;
}

const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** Shortest path first, then alphabetical, so the answer doesn't depend on the order of a listing. */
const byDepth = (a: string, b: string): number => a.split('/').length - b.split('/').length || a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

/** The notebook's files, looked up by path and by name. */
export class FileIndex {
  private readonly byPath = new Map<string, NotebookFile>();
  private readonly byName = new Map<string, string[]>();

  /** `attachments` (the notebook's attachments folder): a link starting with it means the top one. */
  private readonly attachments: string;

  constructor(
    readonly files: readonly NotebookFile[] = [],
    attachmentsDir = 'attachments',
  ) {
    this.attachments = attachmentsDir.replace(/^\/+|\/+$/g, '').toLowerCase();
    for (const f of files) {
      this.byPath.set(f.path.toLowerCase(), f);
      const name = fileName(f.path).toLowerCase();
      this.byName.set(name, [...(this.byName.get(name) ?? []), f.path]);
    }
    for (const list of this.byName.values()) list.sort(byDepth);
  }

  get(path: string): NotebookFile | undefined {
    return this.byPath.get(path.toLowerCase());
  }

  private found(path: string | null): string | null {
    return path === null ? null : (this.byPath.get(path.toLowerCase())?.path ?? null);
  }

  private named(ref: string): string | null {
    return this.byName.get(fileName(ref).toLowerCase())?.[0] ?? null;
  }

  /**
   * The file a Markdown link in `note` points at (`../attachments/a%20b.png`). When no file is
   * there, the path it names from the note's folder (so a missing picture shows as missing), or
   * null for a link that is not a path in the notebook. A link that starts with the attachments
   * folder (`attachments/a.png`, as the original app wrote them) means the one at the top, as it
   * did there, when the note's folder has no such file: also before the files are listed, so the
   * picture is asked for at the right place the first time.
   */
  link(href: string, note: string): string | null {
    const raw = href.trim().replace(/^<|>$/g, '');
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('#') || /^[\\/]{2}/.test(raw)) return null;
    const ref = decoded(raw.split('#')[0]!.split('?')[0]!);
    if (!ref) return null;
    if (ref.startsWith('/')) return this.found(normalize('', ref)) ?? normalize('', ref);
    const near = normalize(folderOf(note), ref);
    const top = normalize('', ref);
    const fromTop = this.attachments !== '' && top !== null && top.toLowerCase().startsWith(`${this.attachments}/`) && !/^\.\.?\//.test(ref);
    return this.found(near) ?? this.found(top) ?? this.named(ref) ?? (fromTop ? top : near);
  }

  /** The file an embed in `note` names (`seed-tray.svg`, `attachments/seed-tray.svg`), or null. */
  embed(target: string, note: string): string | null {
    const ref = target.trim();
    if (!ref || /^[a-z][a-z0-9+.-]*:/i.test(ref)) return null;
    return this.found(normalize('', ref)) ?? this.found(normalize(folderOf(note), ref)) ?? this.named(ref);
  }
}

/** A relative link from a note to a file: `../attachments/Seed%20tray.png`. */
export function relativeLink(from: string, to: string): string {
  const base = from.split('/').slice(0, -1);
  const target = to.split('/');
  let same = 0;
  while (same < base.length && same < target.length - 1 && base[same] === target[same]) same++;
  const up = base.slice(same).map(() => '..');
  return [...up, ...target.slice(same)].map((part) => (part === '..' ? part : encodeURIComponent(part).replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))).join('/');
}

/**
 * The Markdown that shows an attachment in a note: an embed for a picture, a recording or a film
 * (they show in place); for anything else, a link with a paperclip, the name and the size, as in
 * the original: `[📎 Seed list.pdf (12.0 KB)](../attachments/Seed%20list.pdf)`.
 */
export function attachmentMarkdown(note: string, file: string, size: number): string {
  const name = fileName(file);
  const link = relativeLink(note, file);
  const label = name.replace(/[[\]\\]/g, '');
  const kind = kindOf(name);
  if (kind === 'image' || kind === 'audio' || kind === 'video') return `![${label.replace(/\.[^.]*$/, '')}](${link})`;
  return `[📎 ${label} (${formatSize(size)})](${link})`;
}

/**
 * Programs, scripts, installers and shortcuts, as the server knows them (notes/files.ts): they can be
 * attached, but the server only ever sends them as a download, so the app never opens one in a tab.
 */
const RUNNABLE = new Set(
  (
    'exe dll com scr pif cpl msi msp mst msc sys drv ocx appx msix appxbundle msixbundle ' +
    'bat cmd ps1 psm1 psd1 ps1xml psc1 vbs vbe js jse mjs cjs wsf wsh wsc sct hta reg inf scf ' +
    'lnk url website appref-ms application gadget library-ms searchconnector-ms settingcontent-ms desktop webloc inetloc ' +
    'jar jnlp class sh bash zsh csh ksh fish command tool app pkg dmg deb rpm apk run bin elf appimage ' +
    'py pyw pyc rb pl php lua tcl applescript scpt workflow'
  ).split(' '),
);

export const isRunnable = (name: string): boolean => RUNNABLE.has(extensionOf(name));

/** A name for a picture pasted from the clipboard, which browsers call `image.png`. */
export function pastedName(file: { name: string; type: string }, now: Date): string {
  const generic = !file.name || /^image\.(png|jpe?g|gif|webp)$/i.test(file.name);
  if (!generic) return file.name;
  const ext = extensionOf(file.name) || ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' } as Record<string, string>)[file.type] || 'png';
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `Pasted image ${stamp}.${ext}`;
}
