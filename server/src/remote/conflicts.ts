import { nameProblem } from '../notes/paths.js';
import { diffLines, merge3, splitKeepingEnds } from './diff.js';

/**
 * When both sides changed one file: merge it if the edits don't touch, and keep both versions
 * under a conflict name when they do.
 *
 * **Merging is line by line, three-way**, against the last version both sides agreed on, as git
 * does. An edit at the top of a note in Obsidian and one at the bottom in the app combine into one
 * note with both. Two edits to the same lines can't be combined by a program without guessing, so
 * they aren't.
 *
 * **What a clash leaves.** The hub's version stays at the note's own path, and the device's is
 * saved beside it as `Note (conflict 2026-10-29 1530 Robin laptop).md`, which syncs everywhere like
 * any file. Nobody loses a paragraph, only a file name, and the conflicts screen shows both side
 * by side to keep one. Google Drive sync's copies (`Note (conflict from Drive …).md`) are
 * recognised too.
 */

/** The largest file a merge is tried on. Past this it is not a note. */
export const MERGE_MAX_BYTES = 4 * 1024 * 1024;

/**
 * Whether bytes are text a line merge can handle: valid UTF-8, no NUL in the first 8 KB, and not
 * too large. A PDF or a picture fails.
 */
export function isText(data: Buffer): boolean {
  if (data.byteLength > MERGE_MAX_BYTES) return false;
  if (data.subarray(0, 8192).includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(data);
    return true;
  } catch {
    return false;
  }
}

/**
 * Three-way merge of text. The merged text, or null when the two sides changed the same lines (or
 * lines next to each other) differently.
 */
export function mergeText(base: string, ours: string, theirs: string): string | null {
  if (ours === theirs) return ours;
  if (ours === base) return theirs;
  if (theirs === base) return ours;
  const merged = merge3(splitKeepingEnds(base), splitKeepingEnds(ours), splitKeepingEnds(theirs));
  return merged === null ? null : merged.join('');
}

/** At most this much of a device's name goes into a conflict copy's name. */
const DEVICE_IN_NAME = 40;

/** A device's name as it can appear in a file name: no brackets, nothing Windows refuses. */
function deviceForName(device: string): string {
  let out = '';
  for (const ch of device) {
    // eslint-disable-next-line no-control-regex
    if (!/[<>:"/\\|?*()\u0000-\u001f\u007f~]/.test(ch)) out += ch;
  }
  return out.trim().slice(0, DEVICE_IN_NAME).trim();
}

/** `Note.md` → `Note (conflict 2026-10-29 1530 Robin laptop).md`, in local time. */
export function conflictCopyName(path: string, when: Date, device: string): string {
  const slash = path.lastIndexOf('/');
  const name = path.slice(slash + 1);
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot) : '';
  const stem = name.slice(0, name.length - ext.length);
  const pad = (n: number): string => String(n).padStart(2, '0');
  const stamp = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}${pad(when.getMinutes())}`;
  const who = deviceForName(device);
  const copy = `${stem} (conflict ${stamp}${who ? ` ${who}` : ''})${ext}`;
  // A name that is too long or otherwise unusable falls back to one without the device.
  const usable = nameProblem(copy) === null ? copy : `${stem.slice(0, 120)} (conflict ${stamp})${ext}`;
  return `${path.slice(0, slash + 1)}${usable}`;
}

/**
 * A conflict copy's name, this engine's and Google Drive sync's (`(conflict from Drive 2026-01-31
 * 14-05)`, maybe with a number), capturing the original's stem and extension. Only ever matched
 * against one file name (at most 200 characters), never a note's text.
 */
const CONFLICT_NAME = /^(.+) \(conflict (?:from Drive )?\d{4}-\d{2}-\d{2} (?:\d{4}|\d{2}-\d{2})(?: [^()/]{1,64})?\)(\.[^./]{1,16})?$/;

/** The path a conflict copy was set aside from, or null if it is not one. */
export function originalOf(path: string): string | null {
  const slash = path.lastIndexOf('/');
  const name = path.slice(slash + 1);
  if (name.length > 255) return null;
  const m = CONFLICT_NAME.exec(name);
  if (!m) return null;
  return `${path.slice(0, slash + 1)}${m[1]}${m[2] ?? ''}`;
}

/** One stretch of a side-by-side compare: lines in both, or lines that differ. */
export type CompareBlock = { same: string[] } | { original: string[]; copy: string[] };

/** A line diff of two texts, to show a conflict copy beside its original. */
export function compareText(original: string, copy: string): CompareBlock[] {
  const split = (t: string): string[] => t.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
  const a = split(original);
  const b = split(copy);
  // Too different to line up: the whole of each, side by side.
  const hunks = diffLines(a, b) ?? [{ aStart: 0, aEnd: a.length, bStart: 0, bEnd: b.length }];
  const out: CompareBlock[] = [];
  let ax = 0;
  for (const h of hunks) {
    if (h.aStart > ax) out.push({ same: a.slice(ax, h.aStart) });
    out.push({ original: a.slice(h.aStart, h.aEnd), copy: b.slice(h.bStart, h.bEnd) });
    ax = h.aEnd;
  }
  if (ax < a.length) out.push({ same: a.slice(ax) });
  return out;
}
