import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ReplicaSync } from '../src/remote/replica.js';
import { timeLimit } from './timing.js';

let base: string;

afterEach(() => rmSync(base, { recursive: true, force: true }));

/** A hub that answers only its state and its list of files. */
function hubListing(files: unknown[]): typeof fetch {
  const body = JSON.stringify({ epoch: 'e1', generation: 1, files });
  return (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith('/sync/state')) return new Response(JSON.stringify({ epoch: 'e1', generation: 1 }), { headers: { 'Content-Type': 'application/json' } });
    if (url.endsWith('/sync/manifest')) return new Response(body, { headers: { 'Content-Type': 'application/json' } });
    return new Response('not here', { status: 404 });
  }) as typeof fetch;
}

describe('a replica of a very large notebook', () => {
  it('reads the hub’s list in time that grows with its length, not its square', async () => {
    base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sync-scale-')));
    const hash = 'a'.repeat(64);
    // Files larger than this client takes: each is read from the list and left alone, so the pass
    // is nothing but reading the list.
    const files = Array.from({ length: 120_000 }, (_, i) => ({ path: `Garden/Bed ${i}.md`, hash, size: 2 * 1024 * 1024, mtimeMs: 1 }));
    const r = new ReplicaSync({ root: join(base, 'here'), remote: 'http://100.64.0.10:8870/api', stateDir: join(base, 'state'), device: 'Robin laptop', log: () => undefined, fetch: hubListing(files), maxFileMB: 1 });
    try {
      const started = performance.now();
      await r.syncNow();
      const took = performance.now() - started;
      expect(r.status().state).toBe('idle');
      expect(took).toBeLessThan(timeLimit());
    } finally {
      await r.stop();
    }
  }, 60_000);
});
