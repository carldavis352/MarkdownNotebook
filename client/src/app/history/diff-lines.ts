/** A line of a diff as the history panel shows it. */
export interface DiffLine {
  kind: 'add' | 'del' | 'same' | 'gap';
  text: string;
}

/**
 * A unified diff (from git) as lines to show: added, removed, unchanged, and a gap between the
 * parts of the note that changed. git's own header lines are left out. Plain string checks only.
 */
export function diffLines(diff: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let inHeader = true;
  for (const line of diff.split('\n')) {
    if (line.startsWith('@@')) {
      if (lines.length) lines.push({ kind: 'gap', text: '' });
      inHeader = false;
      continue;
    }
    if (inHeader && (line.startsWith('diff ') || line.startsWith('index ') || line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('new file') || line.startsWith('deleted file'))) continue;
    if (line.startsWith('\\')) continue; // "\ No newline at end of file"
    if (line.startsWith('+')) lines.push({ kind: 'add', text: line.slice(1) });
    else if (line.startsWith('-')) lines.push({ kind: 'del', text: line.slice(1) });
    else if (line.startsWith(' ')) lines.push({ kind: 'same', text: line.slice(1) });
  }
  // A note's first version ends with the empty line after its last newline.
  const last = lines[lines.length - 1];
  if (diff.endsWith('\n+') && last?.kind === 'add' && last.text === '') lines.pop();
  return lines;
}

/** How a version is described in the list. */
export function describeVersion(status: string, path: string, current: string): string {
  const label = status === 'A' ? 'Created' : status === 'R' ? 'Renamed or moved' : status === 'D' ? 'Deleted' : 'Changed';
  return path === current ? label : `${label} (as ${path})`;
}
