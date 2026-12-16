import type { CompareBlock, SyncDevice, SyncStatus } from '../api/notebook-api';

/** The words and shapes the peer sync parts of the page show. No Angular here, so it is tested on its own. */

/** Unchanged stretches longer than this are folded to their ends. */
const CONTEXT = 3;
/** A device heard from this recently counts as connected. */
export const ONLINE_MS = 2 * 60_000;

/** A stretch of the compare, ready to draw. */
export type Row = { kind: 'same'; head: string[]; folded: number; tail: string[] } | { kind: 'diff'; original: string[]; copy: string[] };

/** Fold long unchanged stretches, so the differences are what you see. */
export function toRows(blocks: CompareBlock[]): Row[] {
  return blocks.map((b, i): Row => {
    if (!('same' in b)) return { kind: 'diff', original: b.original, copy: b.copy };
    const lines = b.same;
    const keepHead = i === 0 ? 0 : CONTEXT;
    const keepTail = i === blocks.length - 1 ? 0 : CONTEXT;
    if (lines.length <= keepHead + keepTail + 1) return { kind: 'same', head: lines, folded: 0, tail: [] };
    return { kind: 'same', head: lines.slice(0, keepHead), folded: lines.length - keepHead - keepTail, tail: lines.slice(lines.length - keepTail) };
  });
}

/** `Plans/Beds (conflict 2026-10-29 1530 Robin laptop).md` → `2026-10-29 1530 Robin laptop`. */
export function conflictLabel(copy: string): string {
  const name = copy.slice(copy.lastIndexOf('/') + 1);
  const start = name.lastIndexOf('(conflict ');
  const end = name.indexOf(')', start);
  return start >= 0 && end > start ? name.slice(start + '(conflict '.length, end) : name;
}

/** "3 min ago", for times a person glances at. */
export function ago(iso: string | null, now = Date.now()): string {
  if (!iso) return 'never';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (!Number.isFinite(s)) return 'never';
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

export const online = (d: SyncDevice, now = Date.now()): boolean => now - Date.parse(d.lastSeen) < ONLINE_MS;

/** One line for a device: "Robin laptop — connected, last change 3 min ago". */
export function deviceLine(d: SyncDevice, now = Date.now()): string {
  const seen = online(d, now) ? 'connected' : `last seen ${ago(d.lastSeen, now)}`;
  return `${d.device} — ${seen}${d.lastChange ? `, last change ${ago(d.lastChange, now)}` : ''}`;
}

export interface Dot {
  state: 'ok' | 'busy' | 'warn' | 'off';
  text: string;
}

/** A copy's sync in a word: "in sync", "syncing", "offline"… */
export function replicaLabel(state: string): string {
  return ({ idle: 'in sync', syncing: 'syncing', starting: 'starting', offline: 'offline', error: 'error' } as Record<string, string>)[state] ?? state;
}

/** One dot for the whole notebook's sync, or none when nothing syncs it. */
export function syncDot(status: SyncStatus | null, now = Date.now()): Dot | null {
  const s = status?.replica;
  if (s) {
    const where = status?.remote?.url ?? s.remote;
    if (s.state === 'offline') return { state: 'warn', text: `Offline — changes will sync when ${where} is reachable` };
    if (s.state === 'error') return { state: 'warn', text: s.lastError ?? 'Sync error' };
    if (s.state === 'syncing' || s.state === 'starting') return { state: 'busy', text: 'Syncing…' };
    return { state: 'ok', text: `Synced ${ago(s.lastSync, now)}` };
  }
  const devices = status?.hub.devices ?? [];
  if (!devices.length) return null;
  const live = devices.filter((d) => online(d, now));
  return live.length
    ? { state: 'ok', text: `Connected: ${live.map((d) => d.device).join(', ')}` }
    : { state: 'off', text: `No device connected (last: ${devices.map((d) => `${d.device} ${ago(d.lastSeen, now)}`).join(', ')})` };
}

export function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
