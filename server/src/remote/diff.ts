/**
 * A line diff (Myers' O(ND) algorithm) with a budget, and a three-way merge built on it.
 *
 * Written here rather than taken from a package because peer sync runs it on notes that came from
 * another computer, and it must stay fast whatever they hold: the time is bounded by the lines times
 * `maxEdits`, and memory by `maxEdits` squared. Past the budget there is no diff, and the caller
 * keeps both versions instead of merging (see conflicts.ts). A common start and end are skipped
 * first, so an edit in one place of a long note costs next to nothing.
 */

/** One stretch that differs: lines [aStart, aEnd) of `a` became lines [bStart, bEnd) of `b`. */
export interface Hunk {
  aStart: number;
  aEnd: number;
  bStart: number;
  bEnd: number;
}

/** More single-line insertions plus deletions than this, and two texts are "too different". */
export const MAX_EDITS = 1000;

/** The stretches where `b` differs from `a`, in order; null when they differ by more than `maxEdits` lines. */
export function diffLines(a: readonly string[], b: readonly string[], maxEdits = MAX_EDITS): Hunk[] | null {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - start;
  const m = endB - start;
  if (n === 0 && m === 0) return [];
  if (n === 0 || m === 0) return n + m > maxEdits ? null : [{ aStart: start, aEnd: endA, bStart: start, bEnd: endB }];

  const limit = Math.min(n + m, maxEdits);
  const offset = limit + 1;
  const v = new Int32Array(2 * limit + 3);
  // What v was at the start of each round, for k in [-d-1, d+1]: enough to walk back.
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= limit && found < 0; d++) {
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? v[offset + k + 1]! : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[start + x] === b[start + y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return null;

  // Walk back from the end, noting each run of equal lines; the hunks are the gaps between them.
  const runs: { x: number; y: number; len: number }[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const snap = trace[d]!;
    const at = (k: number): number => snap[k + d + 1]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    // The edit lands on (prevX, prevY + 1) for an insertion, (prevX + 1, prevY) for a deletion.
    const editX = prevK === k + 1 ? prevX : prevX + 1;
    const editY = prevK === k + 1 ? prevY + 1 : prevY;
    if (x > editX) runs.push({ x: editX, y: editY, len: x - editX });
    x = prevX;
    y = prevY;
  }
  if (x > 0) runs.push({ x: 0, y: 0, len: x });
  runs.reverse();

  const hunks: Hunk[] = [];
  let ax = 0;
  let by = 0;
  for (const run of [...runs, { x: n, y: m, len: 0 }]) {
    if (run.x > ax || run.y > by) hunks.push({ aStart: start + ax, aEnd: start + run.x, bStart: start + by, bEnd: start + run.y });
    ax = run.x + run.len;
    by = run.y + run.len;
  }
  return hunks;
}

/**
 * Lines of `text`, each with its own line ending, so joining them gives back the exact text: a
 * CRLF note stays CRLF, and one without a final newline doesn't grow one.
 */
export function splitKeepingEnds(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (;;) {
    const nl = text.indexOf('\n', from);
    if (nl < 0) break;
    out.push(text.slice(from, nl + 1));
    from = nl + 1;
  }
  if (from < text.length) out.push(text.slice(from));
  return out;
}

/**
 * Three-way merge of lines: what `ours` and `theirs` each changed from `base`, combined. Null when
 * they changed the same lines, or lines next to each other, differently (or are too different to
 * tell). The same change made on both sides is not a clash.
 */
export function merge3(base: readonly string[], ours: readonly string[], theirs: readonly string[], maxEdits = MAX_EDITS): string[] | null {
  const o = diffLines(base, ours, maxEdits);
  const t = diffLines(base, theirs, maxEdits);
  if (!o || !t) return null;
  type Tagged = Hunk & { side: 0 | 1 };
  const all: Tagged[] = [...o.map((h) => ({ ...h, side: 0 as const })), ...t.map((h) => ({ ...h, side: 1 as const }))].sort((p, q) => p.aStart - q.aStart || p.aEnd - q.aEnd);
  const sides = [ours, theirs] as const;

  const out: string[] = [];
  let cursor = 0;
  let i = 0;
  while (i < all.length) {
    const s = all[i]!.aStart;
    let e = all[i]!.aEnd;
    const group: Tagged[] = [all[i]!];
    for (i++; i < all.length && all[i]!.aStart <= e; i++) {
      group.push(all[i]!);
      e = Math.max(e, all[i]!.aEnd);
    }
    for (let line = cursor; line < s; line++) out.push(base[line]!);
    // Each side's version of base lines [s, e).
    const regions: (readonly string[] | null)[] = [0, 1].map((side) => {
      const mine = group.filter((h) => h.side === side);
      if (mine.length === 0) return null;
      const first = mine[0]!;
      const last = mine[mine.length - 1]!;
      return sides[side as 0 | 1].slice(first.bStart - (first.aStart - s), last.bEnd + (e - last.aEnd));
    });
    const [mineO, mineT] = regions;
    if (mineO && mineT) {
      if (mineO.length !== mineT.length || mineO.some((l, j) => l !== mineT[j])) return null;
      out.push(...mineO);
    } else {
      out.push(...(mineO ?? mineT)!);
    }
    cursor = e;
  }
  for (let line = cursor; line < base.length; line++) out.push(base[line]!);
  return out;
}
