/**
 * Timing for the tests that feed parsers text built to make them slow (backtracking patterns).
 *
 * Such a pattern on 100 KB takes many seconds or minutes, so a bound of a second or two catches
 * it. But a shared CI machine (Windows runners above all) is sometimes several times slower than
 * a laptop, and a fixed 1.5 s bound then fails tests whose code is fine. So:
 *
 *   - the budget is 1.5 s on a machine as fast as a developer's, scaled by how slow this machine
 *     is right now (a fixed, plainly linear piece of work timed once per run), and never more
 *     than 5 s, which slow, non-linear code on 100 KB still cannot meet;
 *   - a run over budget is tried twice more, and the fastest of the three counts, so one pause
 *     (garbage collection, another job on the runner) does not fail the test.
 *
 * (A copy of client/src/testing/timing.ts: the server and client tests are separate projects.)
 */

export const BUDGET_MS = 1500;
export const CEILING_MS = 5000;
/** How long the reference work takes on a developer's machine. */
const REFERENCE_MS = 60;

function referenceWork(): number {
  const s = 'ab,c d'.repeat(400_000);
  let n = 0;
  for (let i = 0; i < s.length; i++) n += s.charCodeAt(i) & 1;
  return n + s.split(',').join(';').replace(/b/g, 'x').length + JSON.stringify(s.slice(0, 500_000)).length;
}

let limit: number | null = null;

/** The time allowed for one adversarial input on this machine, in milliseconds. */
export function timeLimit(): number {
  if (limit === null) {
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const started = performance.now();
      referenceWork();
      best = Math.min(best, performance.now() - started);
    }
    limit = Math.min(CEILING_MS, BUDGET_MS * Math.max(1, best / REFERENCE_MS));
  }
  return limit;
}

/** How long `run` takes: once if within the limit, else the fastest of three tries. */
export function bestTime(run: () => unknown): number {
  let best = Infinity;
  for (let i = 0; i < 3; i++) {
    const started = performance.now();
    run();
    best = Math.min(best, performance.now() - started);
    if (best < timeLimit()) break;
  }
  return best;
}
