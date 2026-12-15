import { API, perNotebook } from '../api/notebooks';
import { CLIENT_ID } from './client-id';

/**
 * What the server says changed in the notebook (`GET /api/events`, see server/src/live/events.ts):
 * a change made in another tab, or outside the app.
 */
export interface Change {
  paths: string[];
  moves?: { from: string; to: string }[];
  origin: string | null;
  /** Too much changed to list (the server's limit): look at everything again. */
  everything?: boolean;
}

/** `everything` when the stream (re)opens: anything may have changed before it did. */
export type Heard = { kind: 'change'; change: Change } | { kind: 'everything' };

/** Whether a change touches `path` (the path itself, or a folder it is in). */
export function touches(change: Change, path: string): boolean {
  return change.paths.some((p) => p === path || path.startsWith(`${p}/`));
}

/** Where `path` went if the change moved it (or a folder it is in). */
export function movedTo(change: Change, path: string): string | null {
  for (const { from, to } of change.moves ?? []) {
    if (path === from) return to;
    if (path.startsWith(`${from}/`)) return to + path.slice(from.length);
  }
  return null;
}

/** Messages between the tabs of one browser (one origin) over a BroadcastChannel. */
export type TabMessage =
  /** The leader is alive (sent every BEAT_MS, and on each tick from the server). */
  | { t: 'beat'; id: string; away?: boolean }
  /** A tab wants to lead; the best claim wins (see `better`). */
  | { t: 'claim'; id: string; away?: boolean }
  /** The leader is going away (its page is closing, freezing, or giving the lead to a visible tab). */
  | { t: 'bye'; id: string }
  /** An event from the server, as it came, relayed by the leader. */
  | { t: 'changed'; data: string }
  /** The leader's stream (re)opened: anything may have changed meanwhile. */
  | { t: 'open' };

const SHARED = 'markdown-notebook-live';
export const BEAT_MS = 2_000;
/** Followers take over after this long without a beat. */
export const SILENCE_MS = 5_000;
/** How long a claim waits for a better one to object. */
export const CLAIM_MS = 300;
/** A leader hidden this long gives the lead to a visible tab, if there is one. */
export const HANDOVER_MS = 30_000;

export interface LiveDeps {
  channel(): Pick<BroadcastChannel, 'postMessage' | 'close'> & { onmessage: ((ev: MessageEvent<TabMessage>) => void) | null };
  events(url: string): Pick<EventSource, 'addEventListener' | 'close'>;
  now(): number;
  /** A random id for this tab. */
  id(): string;
  /** A random id for this browser, the same in all its tabs (see the server's live/events.ts). */
  browserId(): string;
  /** Whether this tab is on screen. */
  visible(): boolean;
}

const randomId = (): string => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');

function browserId(): string {
  const key = 'markdown-notebook.browser-id';
  try {
    let id = localStorage.getItem(key);
    if (!id || !/^[0-9a-f]{16}$/.test(id)) {
      id = randomId();
      localStorage.setItem(key, id);
    }
    return id;
  } catch {
    return randomId();
  }
}

const browserDeps = (): LiveDeps | null =>
  typeof BroadcastChannel === 'undefined' || typeof EventSource === 'undefined'
    ? null
    : {
        // One leader per notebook: each notebook has its own stream.
        channel: () => new BroadcastChannel(perNotebook(SHARED)) as ReturnType<LiveDeps['channel']>,
        events: (url) => new EventSource(url),
        now: () => Date.now(),
        id: randomId,
        browserId,
        visible: () => typeof document === 'undefined' || document.visibilityState === 'visible',
      };

/** Whether claim or leader `a` should lead rather than `b`: an on-screen tab first, then the lower id. */
export function better(a: { id: string; away?: boolean }, b: { id: string; away?: boolean }): boolean {
  if (!!a.away !== !!b.away) return !a.away;
  return a.id < b.id;
}

/**
 * Listens to the server's change stream. The browser reconnects by itself if the server restarts;
 * each time it opens, listeners hear `everything`, since changes may have been missed. Changes
 * this page made itself are left out: it already knows.
 *
 * One stream per browser, not per tab: a browser opens at most six connections to one server over
 * HTTP/1.1, and a stream holds one open for good, so a seventh tab would never load. The tabs
 * elect a leader over a BroadcastChannel, which works on plain http too (Web Locks and
 * SharedWorker need a secure context, which http://100.64.0.10 over Tailscale is not):
 *
 *   - the leader holds the stream, relays each event to the other tabs, and beats every 2 s (and
 *     on each 2 s tick from the server, which a background tab's throttled timers can't delay);
 *   - a tab that hears no beat for 5 s (or a `bye` from a leader going away) claims the lead;
 *     after 300 ms without a better claim it leads. Two leaders settle it the same way;
 *   - a leader that is frozen (`freeze`), closing (`pagehide`) or hidden for 30 s while another
 *     tab is on screen gives the lead away and closes its stream;
 *   - a leader that was paused (it ran nothing, not even the server's ticks, for over 5 s) steps
 *     down before anything else, rather than reopening its stream;
 *   - and the server keeps one stream per browser (`?browser=`): a new leader's stream ends any
 *     older one, so a tab paused while holding the stream doesn't hold its connection;
 *   - a new leader's stream opens, and every tab re-checks what it shows.
 *
 * Without BroadcastChannel (very old browsers), each tab has its own stream.
 */
export class LiveChanges {
  private readonly deps: LiveDeps | null;
  private channel: ReturnType<LiveDeps['channel']> | null = null;
  private source: ReturnType<LiveDeps['events']> | null = null;
  private role: 'off' | 'follower' | 'claiming' | 'leader' = 'off';
  private id = '';
  private leaderId: string | null = null;
  private lastBeat = 0;
  /** When this tab last ran anything (a timer, a message, a tick): a long gap means it was paused. */
  private lastCheck = 0;
  private hiddenSince: number | null = null;
  private url = `${API}/events`;
  private watch: ReturnType<typeof setInterval> | null = null;
  private beats: ReturnType<typeof setInterval> | null = null;
  private claimTimer: ReturnType<typeof setTimeout> | null = null;
  private hooked = false;

  constructor(
    private readonly heard: (h: Heard) => void,
    deps?: LiveDeps | null,
  ) {
    this.deps = deps === undefined ? browserDeps() : deps;
  }

  /** Whether this tab holds the stream (tests). */
  get leading(): boolean {
    return this.role === 'leader';
  }

  start(url = `${API}/events`): void {
    if (this.role !== 'off') return;
    this.url = url;
    const deps = this.deps;
    if (!deps) {
      if (typeof EventSource !== 'undefined') this.openStream(new EventSource(url));
      this.role = 'leader';
      return;
    }
    this.id = deps.id();
    this.role = 'follower';
    this.channel = deps.channel();
    this.channel.onmessage = (ev) => this.onMessage(ev.data);
    // A leader already there beats within BEAT_MS; until then, wait.
    this.lastBeat = deps.now() - SILENCE_MS + BEAT_MS + 500;
    this.lastCheck = deps.now();
    this.hiddenSince = deps.visible() ? null : deps.now();
    this.watch = setInterval(() => this.check(), 1000);
    this.hook();
  }

  private hook(): void {
    if (this.hooked || typeof window === 'undefined' || typeof document === 'undefined') return;
    this.hooked = true;
    window.addEventListener('pagehide', () => this.stop());
    // Back from the back/forward cache: take part again.
    window.addEventListener('pageshow', (ev) => {
      if (ev.persisted) this.start(this.url);
    });
    // About to be frozen (a background tab, to save power): hand the stream on first.
    document.addEventListener('freeze', () => this.resign());
    // Back from frozen: other tabs have led meanwhile. Don't reopen a stream; take part afresh.
    document.addEventListener('resume', () => {
      if (this.role === 'leader') this.stepDown(null);
    });
    document.addEventListener('visibilitychange', () => {
      const now = this.deps?.now() ?? 0;
      this.hiddenSince = this.deps?.visible() ? null : (this.hiddenSince ?? now);
    });
  }

  /** Hidden for so long that a tab on screen should lead instead. */
  private away(): boolean {
    return this.hiddenSince !== null && this.deps!.now() - this.hiddenSince > HANDOVER_MS;
  }

  private post(m: TabMessage): void {
    try {
      this.channel?.postMessage(m);
    } catch {
      // closed
    }
  }

  private check(): void {
    const now = this.deps!.now();
    const late = now - this.lastCheck > SILENCE_MS;
    this.lastCheck = now;
    // Paused or frozen for a while: another tab has led meanwhile. Step down first, then see.
    if (late && this.role === 'leader') {
      this.stepDown(null);
      return;
    }
    if (this.role === 'follower' && now - this.lastBeat > SILENCE_MS) this.claim();
  }

  private claim(): void {
    this.role = 'claiming';
    this.post({ t: 'claim', id: this.id, away: this.away() });
    if (this.claimTimer) clearTimeout(this.claimTimer);
    this.claimTimer = setTimeout(() => {
      this.claimTimer = null;
      if (this.role === 'claiming') this.lead();
    }, CLAIM_MS);
  }

  private follow(leader: string | null): void {
    this.role = 'follower';
    this.leaderId = leader;
    this.lastBeat = this.deps!.now();
  }

  private me(): { id: string; away: boolean } {
    return { id: this.id, away: this.away() };
  }

  private onMessage(m: TabMessage | null | undefined): void {
    if (!m || typeof m !== 'object') return;
    if (this.role === 'leader' && this.deps!.now() - this.lastCheck > SILENCE_MS) {
      this.check(); // woke from a pause: step down before acting on anything
      return;
    }
    this.lastCheck = this.deps!.now();
    switch (m.t) {
      case 'beat':
        if (typeof m.id !== 'string') return;
        if (this.role === 'leader') {
          if (better(m, this.me())) this.stepDown(m.id);
          else this.beat(); // let the other one hear us and step down
        } else if (m.away && !this.away()) {
          // The leader has been in the background a long time and this tab is on screen.
          if (this.role !== 'claiming') this.claim();
        } else this.follow(m.id);
        return;
      case 'claim':
        if (typeof m.id !== 'string') return;
        if (this.role === 'leader') {
          if (better(m, this.me())) this.resign();
          else this.beat();
        } else if (this.role === 'claiming' && better(m, this.me())) this.follow(null);
        else if (this.role === 'follower') this.lastBeat = this.deps!.now();
        return;
      case 'bye':
        if (this.role !== 'leader' && (this.leaderId === null || m.id === this.leaderId)) this.claim();
        return;
      case 'changed':
      case 'open':
        if (this.role !== 'leader') this.receive(m);
        return;
    }
  }

  private beat(): void {
    this.post({ t: 'beat', id: this.id, away: this.away() });
  }

  /** Marks the page that holds the stream (`data-live-leader` on <html>), for tests and debugging. */
  private mark(on: boolean): void {
    if (typeof document !== 'undefined') document.documentElement.toggleAttribute('data-live-leader', on);
  }

  private lead(): void {
    this.role = 'leader';
    this.mark(true);
    this.leaderId = this.id;
    this.beat();
    if (this.beats) clearInterval(this.beats);
    this.beats = setInterval(() => this.beat(), BEAT_MS);
    const sep = this.url.includes('?') ? '&' : '?';
    this.openStream(this.deps!.events(`${this.url}${sep}browser=${this.deps!.browserId()}`));
  }

  /** Give the lead away now (freezing, or a better tab asked): say so, and close the stream. */
  private resign(): void {
    if (this.role !== 'leader') return;
    this.post({ t: 'bye', id: this.id });
    this.stepDown(null);
  }

  private stepDown(leader: string | null): void {
    this.mark(false);
    this.source?.close();
    this.source = null;
    if (this.beats) clearInterval(this.beats);
    this.beats = null;
    this.follow(leader);
  }

  private openStream(source: ReturnType<LiveDeps['events']>): void {
    this.source = source;
    source.addEventListener('changed', (ev) => {
      if (this.source !== source && this.deps) return;
      const data = (ev as MessageEvent<string>).data;
      this.receive({ t: 'changed', data });
      this.post({ t: 'changed', data });
    });
    // The server's tick: beat on it too, as a hidden tab's timers may be slowed right down.
    source.addEventListener('tick', () => {
      if (this.source !== source || this.role !== 'leader') return;
      // A throttled background tab still runs this every 2 s; a paused one doesn't.
      if (this.deps && this.deps.now() - this.lastCheck > SILENCE_MS) return this.check();
      if (this.deps) this.lastCheck = this.deps.now();
      this.beat();
    });
    // Each time the stream opens, the first time included: a change may have landed between
    // reading the note and the stream starting, while the server was away, or while the stream
    // passed from one tab to another.
    source.addEventListener('open', () => {
      this.receive({ t: 'open' });
      this.post({ t: 'open' });
    });
  }

  private receive(m: TabMessage): void {
    if (m.t === 'open') {
      this.heard({ kind: 'everything' });
      return;
    }
    if (m.t !== 'changed' || typeof m.data !== 'string') return;
    let change: Change;
    try {
      change = JSON.parse(m.data) as Change;
    } catch {
      return;
    }
    if (change.everything) {
      this.heard({ kind: 'everything' });
      return;
    }
    if (!Array.isArray(change.paths) || change.origin === CLIENT_ID) return;
    this.heard({ kind: 'change', change });
  }

  stop(): void {
    if (this.role === 'leader') this.post({ t: 'bye', id: this.id });
    this.role = 'off';
    this.mark(false);
    if (this.watch) clearInterval(this.watch);
    if (this.beats) clearInterval(this.beats);
    this.watch = this.beats = null;
    if (this.claimTimer) clearTimeout(this.claimTimer);
    this.source?.close();
    this.source = null;
    this.channel?.close();
    this.channel = null;
  }
}
