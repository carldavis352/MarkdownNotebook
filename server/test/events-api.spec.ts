import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import { ChangeHub, type ChangeEvent } from '../src/live/events.js';

let root: string;
let hub: ChangeHub;
let server: Server;
let base: string;
const streams: AbortController[] = [];

beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notebook-events-'));
  root = join(dir, 'Garden Journal');
  mkdirSync(join(root, 'Plans'), { recursive: true });
  writeFileSync(join(root, 'Welcome.md'), '# Welcome\n');
  hub = new ChangeHub();
  server = createApp(normalizeConfig({ notesRoot: root }, dir), '1.2.3', { hub }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  for (const s of streams.splice(0)) s.abort();
  hub.close();
  await new Promise((r) => server.close(r));
});

/** Open the stream and collect its `changed` events. */
async function listen(headers: Record<string, string> = {}, query = ''): Promise<{ events: ChangeEvent[]; res: Response }> {
  const abort = new AbortController();
  streams.push(abort);
  const res = await fetch(`${base}/api/events${query}`, { headers, signal: abort.signal });
  const events: ChangeEvent[] = [];
  if (res.ok && res.body) {
    void (async () => {
      const decoder = new TextDecoder();
      let text = '';
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          text += decoder.decode(chunk, { stream: true });
          let end;
          while ((end = text.indexOf('\n\n')) >= 0) {
            const frame = text.slice(0, end);
            text = text.slice(end + 2);
            const data = /^data: (.*)$/m.exec(frame);
            if (frame.startsWith('event: changed') && data) events.push(JSON.parse(data[1]!) as ChangeEvent);
          }
        }
      } catch {
        // aborted
      }
    })();
  }
  return { events, res };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (check: () => boolean) => {
  for (let i = 0; i < 50 && !check(); i++) await wait(20);
};

const CLIENT = 'a1b2c3d4-0000-4000-8000-000000000001';

describe('the change stream', () => {
  it('is an event stream that tells every page what a request changed, and which page made it', async () => {
    const { events, res } = await listen();
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.headers.get('cache-control')).toBe('no-store');
    await until(() => hub.size === 1);

    const json = { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT };
    await fetch(`${base}/api/notes`, { method: 'POST', headers: json, body: JSON.stringify({ path: 'Plans/Beans.md', content: 'beans' }) });
    await fetch(`${base}/api/notes/move`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from: 'Plans/Beans.md', to: 'Beans.md' }) });
    await fetch(`${base}/api/notes/Welcome.md`, { method: 'DELETE', headers: { 'X-Client-Id': 'bad id with spaces' } });
    // A refused request changed nothing, and says nothing.
    await fetch(`${base}/api/notes/Nope.md`, { method: 'DELETE' });
    await until(() => events.length === 3);

    expect(events).toEqual([
      { paths: ['Plans/Beans.md'], origin: CLIENT },
      { paths: ['Plans/Beans.md', 'Beans.md'], moves: [{ from: 'Plans/Beans.md', to: 'Beans.md' }], origin: null },
      { paths: ['Welcome.md'], origin: null },
    ]);
  });

  it('carries changes from outside the app, with notebook paths only', async () => {
    const { events } = await listen();
    await until(() => hub.size === 1);
    hub.publish({ paths: ['Plans/Spring planting.md'], origin: null });
    await until(() => events.length === 1);
    expect(events[0]).toEqual({ paths: ['Plans/Spring planting.md'], origin: null });
    expect(JSON.stringify(events)).not.toContain(tmpdir());
  });

  it('says "everything" instead of listing a huge burst', async () => {
    const { events } = await listen();
    await until(() => hub.size === 1);
    hub.publish({ paths: Array.from({ length: 501 }, (_, i) => `Bulk/${i}.md`), origin: null });
    await until(() => events.length === 1);
    expect(events[0]).toEqual({ paths: [], everything: true, origin: null });
  });

  it('is refused to other websites', async () => {
    const { res } = await listen({ Origin: 'https://example.com', 'Sec-Fetch-Site': 'cross-site' });
    expect(res.status).toBe(403);
    expect(hub.size).toBe(0);
  });

  it('keeps one stream per browser: a newer one ends the older', async () => {
    const browser = '0123456789abcdef';
    const first = await fetch(`${base}/api/events?browser=${browser}`);
    const reader = first.body!.getReader();
    await until(() => hub.size === 1);
    const { events } = await listen({}, `?browser=${browser}`);
    await until(() => hub.size === 1);
    // The first stream has ended.
    for (;;) {
      const { done } = await reader.read();
      if (done) break;
    }
    hub.publish({ paths: ['Welcome.md'], origin: null });
    await until(() => events.length === 1);
    expect(events).toHaveLength(1);
    // Another browser, or none named, is not affected; a malformed id is ignored.
    await listen({}, '?browser=fedcba9876543210');
    await listen({}, '?browser=../../x');
    await until(() => hub.size === 3);
    expect(hub.size).toBe(3);
  });

  it('lets a browser reconnect even when the stream limit is reached', async () => {
    const id = (i: number) => i.toString(16).padStart(16, '0');
    for (let i = 0; i < 64; i++) await listen({}, `?browser=${id(i)}`);
    await until(() => hub.size === 64);
    expect((await listen({}, `?browser=${id(64)}`)).res.status).toBe(503);
    // The same browser coming back replaces its own stream rather than being turned away.
    const { res, events } = await listen({}, `?browser=${id(7)}`);
    expect(res.status).toBe(200);
    await until(() => hub.size === 64);
    expect(hub.size).toBe(64);
    hub.publish({ paths: ['Welcome.md'], origin: null });
    await until(() => events.length === 1);
    expect(events).toHaveLength(1);
  });

  it('lets a page go when it closes', async () => {
    await listen();
    await until(() => hub.size === 1);
    streams.pop()!.abort();
    await until(() => hub.size === 0);
    expect(hub.size).toBe(0);
  });
});
