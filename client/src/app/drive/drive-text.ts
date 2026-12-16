import type { DriveStatus, DriveSync } from '../api/notebook-api';

/** The words the Google Drive panel shows about the sync. No Angular here, so it is tested on its own. */

/** The short state beside "Google Drive" at the foot of the sidebar. */
export function driveLabel(s: DriveStatus): string {
  switch (s.state) {
    case 'connected': {
      const sync = s.sync;
      if (sync?.state === 'syncing') return 'syncing…';
      if (sync?.state === 'error') return 'sync failed';
      if (sync?.waiting?.length) return 'waiting for you';
      const n = sync?.conflicts.length ?? 0;
      if (n) return `${n} conflict${n === 1 ? '' : 's'}`;
      return 'synced';
    }
    case 'connecting':
      return 'connecting…';
    case 'error':
    case 'no-client':
      return 'needs attention';
    default:
      return 'not connected';
  }
}

/** "just now", "5 minutes ago", "3 hours ago", or the date. */
export function ago(iso: string, now = new Date()): string {
  const then = new Date(iso);
  const s = Math.round((now.getTime() - then.getTime()) / 1000);
  if (!Number.isFinite(s)) return '';
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  return then.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** What the last sync did: "2 uploaded, 1 downloaded", or "nothing to do". */
export function lastSyncSummary(sync: DriveSync): string {
  const last = sync.last;
  if (!last) return '';
  const parts = [
    [last.uploaded, 'uploaded'],
    [last.downloaded, 'downloaded'],
    [last.moved, 'moved'],
    [last.deletedLocal, 'deleted here'],
    [last.trashedRemote, 'moved to the Drive trash'],
  ]
    .filter(([n]) => n)
    .map(([n, what]) => `${n} ${what}`);
  return parts.length ? parts.join(', ') : 'everything was already the same';
}

/** The files a sync leaves out, in words; empty when there are none. */
export function skippedLines(sync: DriveSync): { text: string; paths: string[] }[] {
  const k = sync.skipped;
  const lines: { text: string; paths: string[] }[] = [];
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  if (k.tooLarge.length) lines.push({ text: `${n(k.tooLarge.length, 'file is', 'files are')} larger than the size limit`, paths: k.tooLarge });
  if (k.badNames.length) lines.push({ text: `${n(k.badNames.length, 'file in Drive has a name', 'files in Drive have names')} a notebook can't hold`, paths: k.badNames });
  if (k.duplicates.length) lines.push({ text: `${n(k.duplicates.length, 'name is', 'names are')} used twice in one Drive folder`, paths: k.duplicates });
  if (k.clashes.length) lines.push({ text: `${n(k.clashes.length, 'name is', 'names are')} a file on one side and a folder on the other`, paths: k.clashes });
  if (k.failed.length) lines.push({ text: `Google Drive refused ${n(k.failed.length, 'file', 'files')}`, paths: k.failed });
  if (k.native) lines.push({ text: `${n(k.native, 'Google Doc or Sheet is', 'Google Docs or Sheets are')} left in Drive`, paths: [] });
  return lines;
}

/** The files read-only in Drive, named, and what that means (after "Read-only in Drive:"); null when there are none. */
export function readOnlyLine(sync: DriveSync): string | null {
  const paths = sync.skipped.readOnly ?? [];
  return paths.length ? `${paths.join(', ')} — these download, but local edits to them stay on this machine.` : null;
}

/** What the panel asks before changing what the app may reach in the Drive. */
export function scopeQuestion(scope: 'file' | 'full', connected: boolean): { title: string; message: string; confirm: string; danger?: boolean } {
  const again = connected ? ' The app disconnects now; connect again to allow the new access.' : '';
  return scope === 'full'
    ? {
        title: 'Give the app full access to your Google Drive?',
        message: `It could then see, change and delete every file in your Drive, not only the folders it makes, so a notebook can sync with a folder you already have. Google warns about this on its sign-in page.${again}`,
        confirm: 'Turn on full access',
        danger: true,
      }
    : {
        title: 'Limit the app to the files it makes?',
        message: `Notebooks synced with a folder you chose go back to the app's own folders.${again}`,
        confirm: 'Limit access',
      };
}
