import { closeSync, existsSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync } from 'node:fs';
import { registerArrival, registerGone } from '../live/writeRegistry.js';
import { join, relative, sep } from 'node:path';
import { normalisedText, referencedPaths } from './file-refs.js';
import { extensionOf, fileType, kindOf, listFiles, sniffed, SNIFF_BYTES, type NotebookFile } from './files.js';
import { checkPath, locate, nameProblem, NotebookError, recheck } from './paths.js';
import { isPrivate } from './private.js';

/**
 * Attachments: files put in the notebook from the app (dropped, pasted or chosen), all in one
 * folder, `attachments` unless the settings say otherwise. A note refers to one with an ordinary
 * Markdown link (`![](../attachments/seed-tray.svg)`) or Obsidian's `![[seed-tray.svg]]`.
 *
 * An upload never replaces a file: a second `photo.png` becomes `photo 2.png`. Nothing is deleted
 * as a side effect of editing a note. Unused attachments are listed on request, and only the ones
 * the person picks are deleted, each checked again at that moment.
 */

/** The folder for attachments, made if it isn't there yet. */
export function attachmentsFolder(root: string, folder: string): string {
  const dir = locate(root, folder, 'folder');
  mkdirSync(dir, { recursive: true });
  // Checked again now that it exists: a part of it may be a link.
  return locate(root, folder, 'folder');
}

/** An extension the app keeps as one: letters and digits, not too long. Anything else is part of the name. */
const PLAIN_EXTENSION = /^[\p{L}\p{N}]{1,16}$/u;

/** Characters that can't be in a name: control and invisible ones, and those Windows or links trip over. */
function cleanPart(text: string): string {
  return (
    text
      // Control characters, and invisible ones that reorder or hide text (bidi controls, zero widths).
      .replace(/[\p{Cc}\p{Cf}\p{Bidi_Control}\u2028\u2029]/gu, '')
      .replace(/[\\/:*?"<>|#^[\]%]/g, '-')
      .replace(/~(?=\d)/g, '-')
      .replace(/\s+/g, ' ')
  );
}

/**
 * A safe name for an upload, from whatever name the browser sent: no folders, no characters
 * Windows or a link would trip over (`#`, `|`, `[`, `]`, `%`, `^` break links), the extension in
 * lower case. Any kind of file may be attached, as in the original; a note (`.md`) may not, since
 * it would turn up as a note in the attachments folder. Null when the name is only an extension.
 */
export function uploadName(original: string): string | null {
  // The whole name is cleaned first, so an invisible character can't hide the real extension
  // (`notes.md` + a zero-width space is `notes.md`). Windows drops dots and spaces at the end of a
  // name: `report.exe.` is `report.exe`.
  const base = cleanPart((original.split(/[\\/]/).pop() ?? '').normalize('NFC'))
    .normalize('NFC')
    .replace(/[\s.]+$/, '');
  if (/^\.[^.]*$/.test(base.trim())) return null;
  const dot = base.lastIndexOf('.');
  const rawExt = dot > 0 ? base.slice(dot + 1) : '';
  const ext = PLAIN_EXTENSION.test(rawExt) ? rawExt.toLowerCase() : '';
  let stem = (ext ? base.slice(0, dot) : base).slice(0, 100);
  stem = stem.replace(/^[\s.]+/, '').replace(/[\s.]+$/, '');
  const named = (s: string): string => (ext ? `${s}.${ext}` : s);
  if (!stem || nameProblem(named(stem))) stem = 'file';
  const name = named(stem);
  // Checked on the name the file will have.
  return /\.md$/i.test(name) ? null : name;
}

/** Why an upload has no name the app can give it. */
export const NOT_ATTACHABLE = 'That file can’t be attached: a note (.md) is added as a note, and a file needs a name.';

function readHead(path: string): Buffer {
  const fd = openSync(path, 'r');
  try {
    const head = Buffer.alloc(SNIFF_BYTES);
    return head.subarray(0, readSync(fd, head, 0, SNIFF_BYTES, 0));
  } finally {
    closeSync(fd);
  }
}

/**
 * Check an upload that has been written to `temp` (in the attachments folder), and give it its
 * name there without replacing anything. Returns its notebook-relative path.
 */
export function keepUpload(root: string, folder: string, temp: string, original: string): NotebookFile {
  const name = uploadName(original);
  if (!name) throw new NotebookError('BAD_TYPE', NOT_ATTACHABLE);
  // A file named as a picture, a recording, a film or a PDF is shown in the page, so it has to be one.
  if (fileType(name) && !sniffed(extensionOf(name), readHead(temp))) {
    throw new NotebookError('BAD_TYPE', `"${name}" is not the kind of file its name says (.${extensionOf(name)}).`);
  }
  const dir = attachmentsFolder(root, folder);
  const dot = extensionOf(name) ? name.lastIndexOf('.') : name.length;
  for (let i = 1; i < 10_000; i++) {
    const candidate = i === 1 ? name : `${name.slice(0, dot)} ${i}${name.slice(dot)}`;
    const path = `${folder}/${candidate}`;
    const full = join(dir, candidate);
    if (existsSync(full)) continue;
    recheck(root, path, full, 'file');
    registerArrival(full);
    try {
      // A link fails if the name was taken a moment ago, where a rename would replace it.
      linkSync(temp, full);
      rmSync(temp, { force: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') continue;
      // Some disks (FAT, some network and cloud folders) have no hard links.
      if (existsSync(full)) continue;
      renameSync(temp, full);
    }
    return { path, size: statSync(full).size, kind: kindOf(candidate) };
  }
  throw new NotebookError('EXISTS', `There are too many files called "${name}" already.`);
}

// ---- unused attachments ---------------------------------------------------------------------------

/** Files that can name an attachment: notes, and Obsidian's canvases. */
const SCANNED = /\.(md|canvas)$/i;

export interface TrieNode {
  next: Map<string, TrieNode>;
  /** The attachments whose name (in some spelling) ends here. */
  ends: number[];
}

/**
 * The names to look for, written backwards into a trie, so that each place in a note is checked
 * against all of them in one walk that stops as soon as no name fits. Each name is looked for as
 * it is and percent-encoded (`seed%20tray.svg`), in lower case.
 */
export function nameTrie(names: readonly string[]): TrieNode {
  const root: TrieNode = { next: new Map(), ends: [] };
  names.forEach((name, i) => {
    let encoded = name;
    try {
      encoded = encodeURIComponent(name);
    } catch {
      // A lone surrogate: looked for as it is.
    }
    // As written, percent-encoded, and in both Unicode forms (macOS stores names decomposed).
    const spellings = [name, encoded, name.normalize('NFC'), name.normalize('NFD')].map((n) => n.toLowerCase());
    for (const spelling of new Set(spellings)) {
      let node = root;
      for (let at = spelling.length - 1; at >= 0; at--) {
        const c = spelling.charAt(at);
        let child = node.next.get(c);
        if (!child) node.next.set(c, (child = { next: new Map(), ends: [] }));
        node = child;
      }
      node.ends.push(i);
    }
  });
  return root;
}

/**
 * Which of `names` appear anywhere in `text` (case aside), as they are or percent-encoded. Any
 * mention counts, in a link or not: keeping a file that is not used is the harmless mistake;
 * deleting one that is would lose it. Each place in the text is looked at no more times than the
 * longest name is long, so the time grows with the text, never faster.
 */
export function mentioned(text: string, trie: TrieNode, found: Set<number>): void {
  const lower = text.toLowerCase();
  for (let end = lower.length - 1; end >= 0; end--) {
    let node: TrieNode | undefined = trie;
    for (let at = end; at >= 0 && node; at--) {
      node = node.next.get(lower.charAt(at));
      if (node) for (const i of node.ends) found.add(i);
    }
  }
}

/** Every note and canvas in the notebook, outside dot folders. */
function scannedFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && SCANNED.test(entry.name)) out.push(full);
    }
  };
  walk(root);
  return out;
}

export interface Unused {
  /** Attachments no note mentions. */
  files: NotebookFile[];
  /** How many notes were read to find that out. */
  scanned: number;
}

/**
 * The attachments that no note mentions. Every note is read; if one can't be, the answer is an
 * error, never a list built from some of them.
 */
export function unusedAttachments(root: string, folder: string): Unused {
  const dir = locate(root, folder, 'folder');
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return { files: [], scanned: 0 };
  const files = listFiles(dir, folder);
  const names = files.map((f) => f.path.slice(f.path.lastIndexOf('/') + 1));
  const trie = nameTrie(names);
  const used = new Set<number>();
  const notes = scannedFiles(root);
  for (const note of notes) {
    let text: string;
    try {
      text = readFileSync(note, 'utf8');
    } catch {
      throw new NotebookError('CONFLICT', 'A note could not be read, so it can’t be said which attachments are unused. Try again.');
    }
    // Cautious on purpose: a name anywhere in the note, as written or as a reader would see it once
    // escapes and encodings are undone, counts as a use. Every link, found from the note, counts too.
    mentioned(text, trie, used);
    const plain = normalisedText(text);
    mentioned(plain.normalize('NFC'), trie, used);
    mentioned(plain.normalize('NFD'), trie, used);
    const refs = referencedPaths(text, relative(root, note).split(sep).join('/'));
    files.forEach((f, i) => {
      if (refs.paths.has(f.path.toLowerCase()) || refs.names.has(names[i]!.toLowerCase())) used.add(i);
    });
    if (used.size === files.length) break;
  }
  return { files: files.filter((_f, i) => !used.has(i)), scanned: notes.length };
}

/**
 * Delete the attachments asked for that are still unused now. Anything else asked for (used since
 * the list was made, not in the attachments folder, not there) is left alone and listed as kept.
 */
export function deleteUnused(root: string, folder: string, paths: unknown): { deleted: string[]; kept: string[] } {
  if (!Array.isArray(paths) || paths.length > 10_000 || paths.some((p) => typeof p !== 'string')) {
    throw new NotebookError('BAD_REQUEST', '"paths" is required, as a list of attachments.');
  }
  const unused = new Set(unusedAttachments(root, folder).files.map((f) => f.path));
  const deleted: string[] = [];
  const kept: string[] = [];
  for (const path of new Set(paths as string[])) {
    if (!unused.has(path) || !path.startsWith(`${folder}/`)) {
      kept.push(path);
      continue;
    }
    checkPath(path, 'file');
    const full = locate(root, path, 'file');
    recheck(root, path, full, 'file');
    registerGone(full);
    rmSync(full);
    deleted.push(path);
  }
  return { deleted, kept };
}

/** A note larger than this is not read for the attachments list (as in the original); it is listed in `skipped`. */
export const USAGE_MAX_NOTE_BYTES = 4 * 1024 * 1024;

export interface AttachmentUsage {
  /** Its name inside the attachments folder (`seed-tray.svg`, or `2026/seed-tray.svg`). */
  file: string;
  /** Notebook-relative, for `GET /api/files/<path>`. */
  path: string;
  size: number;
  /** The notes and canvases that mention it, by path, outside the private folder. */
  referencedBy: string[];
  /** How many notes in the private folder mention it: counted, never named. */
  privateRefs: number;
}

export interface AttachmentUsageList {
  files: AttachmentUsage[];
  scanned: number;
  /** Notes too large to read (outside the private folder), so the list may miss what they mention. */
  skipped: string[];
  /** How many such notes are in the private folder. */
  privateSkipped: number;
}

/**
 * A note's text, or null when it holds more than `buf.length - 1` bytes: never more than
 * `buf.length` bytes are read, however much the note grows meanwhile. `buf` is reused note to note.
 */
function readAtMost(file: string, buf: Buffer): string | null {
  const max = buf.length - 1;
  const fd = openSync(file, 'r');
  try {
    let got = 0;
    for (let n = 1; n > 0 && got < buf.length; got += n) n = readSync(fd, buf, got, buf.length - got, got);
    return got > max ? null : buf.subarray(0, got).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/**
 * Every attachment with the notes that mention it, as the original app's `GET /api/attachments`
 * gave it, for callers outside the app. "Mention" is the same cautious test as for unused
 * attachments: the name anywhere in the note, or a link that finds it. Read-only. Notes in the
 * private folder count, so an attachment only they use never looks unused, but are never named:
 * only how many there are. Notes over USAGE_MAX_NOTE_BYTES are not read and are listed in
 * `skipped` (private ones counted), so a caller knows the list may miss what they mention.
 */
export function attachmentUsage(root: string, folder: string): AttachmentUsageList {
  const dir = locate(root, folder, 'folder');
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return { files: [], scanned: 0, skipped: [], privateSkipped: 0 };
  const files = listFiles(dir, folder);
  const names = files.map((f) => f.path.slice(f.path.lastIndexOf('/') + 1));
  const byPath = new Map(files.map((f, i) => [f.path.toLowerCase(), i]));
  const byName = new Map<string, number[]>();
  names.forEach((n, i) => {
    const list = byName.get(n.toLowerCase());
    if (list) list.push(i);
    else byName.set(n.toLowerCase(), [i]);
  });
  const trie = nameTrie(names);
  const referencedBy = files.map((): string[] => []);
  const privateRefs = files.map(() => 0);
  const buf = Buffer.allocUnsafe(USAGE_MAX_NOTE_BYTES + 1);
  const skipped: string[] = [];
  let privateSkipped = 0;
  const notes = scannedFiles(root);
  for (const note of notes) {
    const notePath = relative(root, note).split(sep).join('/');
    const hidden = isPrivate(notePath);
    let text: string | null;
    try {
      text = readAtMost(note, buf);
    } catch {
      throw new NotebookError('CONFLICT', 'A note could not be read, so it can’t be said which notes use each attachment. Try again.');
    }
    if (text === null) {
      if (hidden) privateSkipped++;
      else skipped.push(notePath);
      continue;
    }
    const used = new Set<number>();
    mentioned(text, trie, used);
    const plain = normalisedText(text);
    mentioned(plain.normalize('NFC'), trie, used);
    mentioned(plain.normalize('NFD'), trie, used);
    const refs = referencedPaths(text, notePath);
    for (const p of refs.paths) {
      const i = byPath.get(p);
      if (i !== undefined) used.add(i);
    }
    for (const n of refs.names) for (const i of byName.get(n) ?? []) used.add(i);
    for (const i of used) {
      if (hidden) privateRefs[i]!++;
      else referencedBy[i]!.push(notePath);
    }
  }
  return {
    files: files.map((f, i) => ({ file: f.path.slice(folder.length + 1), path: f.path, size: f.size, referencedBy: referencedBy[i]!.sort(), privateRefs: privateRefs[i]! })),
    scanned: notes.length - skipped.length - privateSkipped,
    skipped: skipped.sort(),
    privateSkipped,
  };
}
